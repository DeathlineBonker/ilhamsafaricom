// MCP Stage 3: sensitive actions, agent in the person's role
// (Kontrak H §3d; the approval-request system is deleted).
// preview_sensitive_action validates the payload and returns a
// human summary. Owner-class actions (grant/revoke tier, plan
// offer price) are owner-only: staff are REJECTED, never queued.
// Ban/mute/broadcast inside the caller's capability (staff ban
// permanent + broadcast, moderator ban <=7 days / mute, never team
// or owner targets) execute directly in that role. For the owner,
// every sensitive action stays behind preview -> single-use
// confirm_token (stored hashed in community_mcp_confirmations,
// schema v30, 10-min expiry, bound to actor + action + payload
// hash): these are money / member-access / email-all actions, the
// destructive-owner brake Henry kept. confirm_sensitive_action
// re-checks owner authority and atomically claims the token. A
// failed execution still consumes the token: preview again.
// createSettingConfirmation does not fit here (emailed
// visibility/join-mode changes only, string-valued changes).
import { z } from "astro/zod";
import { actorContext, issueSanction, MODERATOR_BAN_MAX_DAYS } from "../admin-team";
import { can, canRoleNumber, capabilityActorFromLegacy } from "../capability";
import { formatIdr } from "../../../../src/lib/format";
import { membershipRoleNumber } from "../identity";
import { broadcastAnnouncement, broadcastBrakeWaitMs } from "../email";
import { createPost, getPost } from "../feed";
import { memberDetail, setStatus } from "../members";
import { postGate, postImageUrlSchema } from "../rules";
import { currentOwnerId } from "../store";
import { assignTier, upsertOffer } from "../tiers";
import {
  assertOwnerCaller, assertWriteScope, callerCan,
  claimConfirmation, fail, findConfirmation, isOwnerCaller,
  issueConfirmation, payloadHash, publicMember,
  type Caller,
} from "./guard";

// One confirmation store for sensitive + classroom confirm tools
// (guard.ts); re-exported so existing imports/tests keep working.
export { canonicalJson, CONFIRM_TTL_MS } from "./guard";
export { payloadHash };
import { auditMcp, createInviteThroughManageDoor, rateGate } from "./write";
import { manageDoor } from "./guard";

export const SENSITIVE_ACTIONS = [
  "grant_tier", "revoke_tier", "ban_member", "mute_member",
  "broadcast_announcement", "upsert_plan_offer",
  "export_members", "set_member_role", "refund_order",
  // Fase 6 members: remove/bulk/transfer/moderator/sanction/lift
  // ride the same preview/confirm classification as ban/mute.
  "remove_member", "bulk_members", "transfer_owner",
  "set_category_moderator", "sanction_member", "lift_sanction",
  // Fase 7 plans/invites/access: money/access decisions ride the
  // owner confirm brake; bulk invite revoke is team work in-role.
  "update_plan_tier", "delete_plan_offer", "set_member_override",
  "create_paid_invite", "bulk_revoke_invites",
  "bulk_set_resource_gate",
] as const;
export type SensitiveAction = (typeof SENSITIVE_ACTIONS)[number];

const id = z.string().trim().min(1).max(80);
const reason = z.string().trim().max(500).optional();
const requiredReason = z.string().trim().min(1).max(500);

export const sensitivePayloadSchemas: Record<SensitiveAction, z.ZodTypeAny> = {
  grant_tier: z.object({
    user_id: id,
    tier: z.enum(["standard", "premium", "vip"]),
    // Explicit duration for paid tiers: days, or null = lifetime.
    // Omitting it is rejected below (no silent lifetime grants).
    duration_days: z.number().int().min(1).max(3650).nullable().optional(),
    mode: z.enum(["scheduled", "immediate"]).optional(),
    reason,
  }).strict().refine(
    (v) => v.tier === "standard" || v.duration_days !== undefined,
    "duration_days is required for a paid tier (days, or null for lifetime)").refine(
    // Fase 2: Standard timing is an explicit choice, same as
    // Manage — no default that promises "now" and schedules.
    (v) => v.tier !== "standard" || v.mode !== undefined,
    "mode is required for standard: \"scheduled\" (at expiry) or \"immediate\" (end paid access now)"),
  revoke_tier: z.object({ user_id: id, reason }).strict(),
  ban_member: z.object({
    user_id: id,
    ban_days: z.number().int().min(1).max(3650).nullable().optional(),
    hide_content: z.boolean().optional(),
    reason: requiredReason,
  }).strict(),
  mute_member: z.object({
    user_id: id,
    duration_hours: z.union([z.literal(1), z.literal(24), z.literal(168)]),
    reason: requiredReason,
  }).strict(),
  broadcast_announcement: z.union([
    // Broadcast an existing published post (e.g. an announcement
    // draft prepared with create_announcement_draft).
    z.object({ post_id: id, reason }).strict(),
    // Or create the announcement post and email members in one step.
    z.object({
      title: z.string().trim().min(1).max(200),
      body: z.string().trim().max(10000).default(""),
      body_pt: z.string().max(120000).optional(),
      category_slug: z.string().trim().min(1).max(60).optional(),
      image_url: postImageUrlSchema,
      reason,
    }).strict(),
  ]),
  upsert_plan_offer: z.object({
    tier: z.enum(["premium", "vip"]),
    duration_days: z.union([z.literal(30), z.literal(365), z.null()]),
    price_idr: z.number().int().min(1).max(100_000_000),
    active: z.boolean().optional(),
    offer_id: z.string().trim().min(1).max(120).optional(),
    reason,
  }).strict(),
  export_members: z.object({
    status: z.enum(["active", "banned", "removed"]).optional(),
    tier: z.enum(["standard", "premium", "vip"]).optional(),
    search: z.string().trim().max(120).optional(),
    trusted: z.boolean().optional(),
    reason: requiredReason,
  }).strict(),
  set_member_role: z.object({
    user_id: id,
    role: z.enum(["member", "moderator", "editor"]),
    reason: requiredReason,
  }).strict(),
  refund_order: z.object({
    order_id: id,
    amount_idr: z.number().int().min(1).max(100_000_000).optional(),
    reason: requiredReason,
  }).strict(),
  remove_member: z.object({
    user_id: id,
    hide_content: z.boolean().optional(),
    reason: requiredReason,
  }).strict(),
  // Bulk targets are explicit ids only (contract decision 3):
  // no all-filtered, the confirm summary names the exact count.
  bulk_members: z.object({
    ids: z.array(id).min(1).max(500),
    bulk_action: z.enum(["tier", "trust", "untrust", "ban", "remove"]),
    slot: z.enum(["standard", "premium", "vip"]).optional(),
    mode: z.enum(["scheduled", "immediate"]).optional(),
    duration_days: z.number().int().min(1).max(3650).nullable().optional(),
    hide_content: z.boolean().optional(),
    ban_days: z.number().int().min(1).max(3650).nullable().optional(),
    reason: requiredReason,
  }).strict().refine(
    (v) => v.bulk_action !== "tier" || v.slot !== undefined,
    "slot is required for bulk tier").refine(
    (v) => v.bulk_action !== "tier" || v.slot === "standard"
      || v.duration_days !== undefined,
    "duration_days is required for a paid bulk tier (days, or null for lifetime)").refine(
    (v) => v.bulk_action !== "tier" || v.slot !== "standard" || v.mode !== undefined,
    "mode is required for bulk standard: \"scheduled\" (at expiry) or \"immediate\" (end paid access now)"),
  transfer_owner: z.object({
    user_id: id,
    reason: requiredReason,
  }).strict(),
  set_category_moderator: z.object({
    user_id: id,
    // Omitted/null category = global moderator assignment.
    category_id: id.nullable().optional(),
    assign: z.boolean(),
    reason: requiredReason,
  }).strict(),
  sanction_member: z.object({
    user_id: id,
    kind: z.enum(["warn", "mute", "timeout"]),
    duration_hours: z.union([z.literal(1), z.literal(24),
      z.literal(168)]).nullable().optional(),
    reason: requiredReason,
  }).strict().refine(
    (v) => v.kind === "warn"
      ? v.duration_hours == null
      : v.duration_hours != null,
    "warn takes no duration_hours; mute/timeout need 1, 24, or 168"),
  lift_sanction: z.object({
    sanction_id: id,
    reason,
  }).strict(),
  update_plan_tier: z.object({
    slot: z.enum(["standard", "premium", "vip"]),
    // Same limits as the Manage tiers door (rules.ts).
    benefits: z.string().trim().max(2000).refine(
      (v) => v.split("\n").filter(Boolean).length <= 8
        && v.split("\n").every((l) => l.trim().length <= 120),
      "max 8 benefit lines, 120 characters each").optional(),
    active: z.boolean().optional(),
    benefit_hidden: z.array(z.enum(["courses", "categories",
      "quests", "events", "feed", "quota_priority", "recap"])).max(7).optional(),
    recap_cadence: z.enum(["none", "weekly", "daily"]).optional(),
    reason: requiredReason,
  }).strict().refine(
    (v) => v.benefits !== undefined || v.active !== undefined
      || v.benefit_hidden !== undefined || v.recap_cadence !== undefined,
    "at least one of benefits, active, benefit_hidden, recap_cadence is required"),
  delete_plan_offer: z.object({
    offer_id: id,
    reason: requiredReason,
  }).strict(),
  set_member_override: z.object({
    user_id: id,
    resource_type: z.enum(["course", "lesson", "post",
      "event", "quest"]),
    resource_id: id,
    grant: z.boolean(),
    reason: requiredReason,
  }).strict(),
  create_paid_invite: z.object({
    tier: z.enum(["premium", "vip"]),
    email: z.string().trim().email().max(254).optional(),
    max_uses: z.number().int().min(1).max(1000).optional(),
    expires_days: z.number().int().min(0).max(365).optional(),
    // Explicit access duration, never silent lifetime.
    duration_days: z.number().int().min(1).max(3650).nullable(),
    reason: requiredReason,
  }).strict().refine(
    (v) => !v.email || v.max_uses === undefined || v.max_uses === 1,
    "an email-bound invite is always single-use; omit max_uses"),
  bulk_revoke_invites: z.object({
    ids: z.array(id).min(1).max(500),
    reason: requiredReason,
  }).strict(),
  bulk_set_resource_gate: z.object({
    // Course/module/lesson gates belong to the classroom gate
    // tools; the matrix bulk door must not duplicate them.
    items: z.array(z.object({
      kind: z.enum(["quest", "event", "category", "post"]),
      id,
    }).strict()).min(1).max(500),
    gate_tier: z.enum(["free", "member", "premium", "vip"])
      .nullable().optional(),
    gate_level: z.number().int().min(0).max(9).optional(),
    gate_read_only: z.boolean().optional(),
    reason: requiredReason,
  }).strict().refine((v) => {
    const allPost = v.items.every((i) => i.kind === "post");
    const allCategory = v.items.every((i) => i.kind === "category");
    if (v.gate_read_only && !allCategory) return false;
    if (allPost && v.gate_tier === null)
      return v.gate_level === undefined && !v.gate_read_only;
    return v.gate_tier != null && v.gate_level !== undefined;
  }, "gate_tier + gate_level together (gate_read_only only when "
    + "every item is a category); gate_tier null = post inherit, "
    + "only when every item is a post"),
};

const durationLabel = (days: number | null | undefined) =>
  days === null ? "lifetime" : days === undefined ? "no duration" : `${days} days`;

/** Validate the payload against live state and build the summary the
 *  owner confirms. Never includes member email. Throws McpToolError
 *  (or a domain Error) when the action cannot run. */
async function validateAndSummarize(
  c: Caller, action: SensitiveAction, p: any,
): Promise<{ summary: string; target: string }> {
  if (action === "broadcast_announcement") {
    const waitMs = await broadcastBrakeWaitMs();
    if (waitMs > 0)
      fail("RATE_LIMITED",
        `Broadcast brake: next announcement email allowed in about ${Math.ceil(waitMs / 3600000)} hour(s).`);
    if (p.post_id) {
      const post = await getPost(p.post_id);
      if (!post || post!.status !== "published")
        fail("NOT_FOUND", "Published post not found.");
      return {
        target: `post:${post!.id}`,
        summary: `Email all eligible members the announcement "${post!.title}" (post ${post!.slug ?? post!.id}). Subject to the broadcast frequency brake.`,
      };
    }
    return {
      target: `category:${p.category_slug ?? "announcements"}`,
      summary: `Publish "${p.title}" in ${p.category_slug ?? "announcements"} and email all eligible members. Subject to the broadcast frequency brake.`,
    };
  }
  if (action === "upsert_plan_offer") {
    return {
      target: `offer:${p.tier}:${p.duration_days ?? "lifetime"}`,
      summary: `Set the ${p.tier} ${durationLabel(p.duration_days)} plan offer to ${formatIdr(p.price_idr)}${p.active === false ? " (inactive)" : ""}. This changes what members pay at checkout.`,
    };
  }
  if (action === "export_members") {
    return {
      target: "members:export",
      summary: `Export members${p.tier ? ` on ${p.tier}` : ""}${p.status ? ` with status ${p.status}` : ""}${p.search ? ` matching "${p.search}"` : ""}${p.trusted !== undefined ? ` trusted=${p.trusted}` : ""} including email addresses. Reason: ${p.reason}`,
    };
  }
  if (action === "refund_order") {
    return {
      target: `order:${p.order_id}`,
      summary: `Refund order ${p.order_id}${p.amount_idr ? ` partially (${formatIdr(p.amount_idr)}, access stays)` : " in full (access revoked)"}. Manual refund: send the money back to the buyer manually. Reason: ${p.reason}`,
    };
  }
  if (action === "bulk_members") {
    const ids = [...new Set(p.ids as string[])];
    const what = p.bulk_action === "tier"
      ? p.slot === "standard"
        ? p.mode === "immediate"
          ? "end paid access now (Standard immediately, remaining paid time forfeited, refund manual) for"
          : "schedule Standard at each member's current plan expiry for"
        : `set tier ${p.slot} (${durationLabel(p.duration_days)}) for`
      : `${p.bulk_action} (bulk)`;
    return {
      target: `members:bulk:${ids.length}`,
      summary: `Bulk ${what} ${ids.length} member(s) by explicit id${p.bulk_action === "ban" ? `, ban ${p.ban_days ? `${p.ban_days} day(s)` : "permanent"}` : ""}${p.hide_content ? ", hiding their content" : ""}. Every id answers per-id in the result; refused ids (owner/protected/missing/inactive) are reported, never silently skipped. Reason: ${p.reason}`,
    };
  }
  if (action === "lift_sanction") {
    return {
      target: `sanction:${p.sanction_id}`,
      summary: `Lift sanction ${p.sanction_id} so the member can participate normally again.${p.reason ? ` Reason: ${p.reason}` : ""}`,
    };
  }
  if (action === "update_plan_tier") {
    if (p.slot === "standard" && p.active === false)
      fail("INVALID_INPUT",
        "Standard is the free plan — it cannot be turned off.");
    const changes: string[] = [];
    if (p.benefits !== undefined)
      changes.push(`benefits (${p.benefits.split("\n").filter(Boolean).length} line(s))`);
    if (p.active !== undefined)
      changes.push(p.active ? "plan active (sold again)"
        : "plan inactive (no new sales; existing members keep access)");
    if (p.benefit_hidden !== undefined)
      changes.push(`hidden benefit categories: ${p.benefit_hidden.length ? p.benefit_hidden.join(", ") : "none"}`);
    if (p.recap_cadence !== undefined)
      changes.push(`email recap cadence: ${p.recap_cadence}`);
    return {
      target: `tier:${p.slot}`,
      summary: `Update the ${p.slot} plan: ${changes.join("; ")}. Prices live on offers and do not change here. Reason: ${p.reason}`,
    };
  }
  if (action === "delete_plan_offer") {
    const out = await manageDoor(c, "tiers", { action: "list" });
    const offer = (out.offers ?? [])
      .find((o: any) => o.id === p.offer_id);
    if (!offer) fail("NOT_FOUND", "Plan offer not found.");
    return {
      target: `offer:${p.offer_id}`,
      summary: `Deactivate the ${offer.tier} ${durationLabel(offer.duration_days)} offer (${formatIdr(offer.price_idr)}${offer.active ? "" : ", already inactive"}). This is a deactivation, not a hard delete: the offer stops being sold, existing members keep their access. Reason: ${p.reason}`,
    };
  }
  if (action === "create_paid_invite") {
    return {
      target: `invite:${p.tier}`,
      summary: `Create a ${p.tier} invite granting ${durationLabel(p.duration_days)} access${p.email ? `, email-bound to ${p.email} (single-use, invite email sent on confirm)` : ` as a link (max ${p.max_uses ?? 1} use(s))`}, expiring ${p.expires_days === 0 ? "never" : `in ${p.expires_days ?? 30} day(s)`}. Whoever redeems it gets paid access without paying. Reason: ${p.reason}`,
    };
  }
  if (action === "bulk_revoke_invites") {
    const ids = [...new Set(p.ids as string[])];
    return {
      target: `invites:bulk:${ids.length}`,
      summary: `Revoke ${ids.length} invite(s) by explicit id; their codes stop working at once. Already-revoked invites are counted honestly in the result. Reason: ${p.reason}`,
    };
  }
  if (action === "bulk_set_resource_gate") {
    const kinds = [...new Set(p.items.map((i: any) => i.kind))];
    return {
      target: `resources:bulk:${p.items.length}`,
      summary: `Set the access gate of ${p.items.length} resource(s) (${kinds.join(", ")}) to ${p.gate_tier === null ? "inherit category (posts)" : `${p.gate_tier} level ${p.gate_level}`}${p.gate_read_only ? ", read-only" : ""}. This changes who may access them at once. Reason: ${p.reason}`,
    };
  }
  // Member-targeted actions.
  const member = await memberDetail(p.user_id);
  if (!member) fail("NOT_FOUND", "Member not found.");
  const name = member!.display_name || p.user_id;
  if (action === "grant_tier") {
    if (member!.status !== "active")
      fail("FORBIDDEN", "That member is not active.");
    return {
      target: `member:${p.user_id}`,
      summary: p.tier === "standard"
        ? p.mode === "immediate"
          ? `End ${name}'s paid access now and move them to Standard immediately. Current tier: ${member!.tier}. Remaining paid time and any scheduled paid plan are forfeited; refund is manual.`
          : `Schedule Standard for ${name} at their current plan expiry; paid access continues until then. Current tier: ${member!.tier}.`
        : `Grant ${name} the ${p.tier} plan (${durationLabel(p.duration_days)}, mode ${p.mode ?? "scheduled"}). Current tier: ${member!.tier}. This is free paid access, no payment taken.`,
    };
  }
  if (action === "set_member_role") {
    return {
      target: `member:${p.user_id}`,
      summary: `Set ${name}'s team role to ${p.role}. Reason: ${p.reason}`,
    };
  }
  if (action === "revoke_tier") {
    return {
      target: `member:${p.user_id}`,
      summary: `Revoke ${name}'s paid access and reset them to Standard immediately (same as grant_tier standard mode immediate). Current tier: ${member!.tier}. Remaining paid time and any scheduled paid plan are forfeited; refund is manual.`,
    };
  }
  if (action === "transfer_owner") {
    if (p.user_id === c.userId)
      fail("FORBIDDEN", "You are already the owner.");
    return {
      target: `member:${p.user_id}`,
      summary: `Transfer community ownership to ${name}. You become a regular team member and lose owner-only powers (tiers, prices, roles, refunds, export). This cannot be undone by you afterwards. Reason: ${p.reason}`,
    };
  }
  if (action === "set_category_moderator") {
    return {
      target: `member:${p.user_id}`,
      summary: `${p.assign ? "Assign" : "Remove"} ${name} as moderator ${p.category_id ? `for category ${p.category_id}` : "for all categories"}. Reason: ${p.reason}`,
    };
  }
  if (action === "set_member_override") {
    // Override may target anyone incl. the owner/self: it only
    // opens one gated resource for that member.
    return {
      target: `member:${p.user_id}`,
      summary: `${p.grant ? "Grant" : "Revoke"} ${name}'s override access to ${p.resource_type} ${p.resource_id}${p.grant ? " (they can open it without the plan/level gate)" : " (the normal gate applies again)"}. The member is notified. Reason: ${p.reason}`,
    };
  }
  // ban / mute / remove / sanction: never the owner, never
  // yourself (domain enforces too).
  if (p.user_id === c.userId)
    fail("FORBIDDEN", "You cannot do this to yourself.");
  if (p.user_id === (await currentOwnerId()))
    fail("FORBIDDEN", "The community owner cannot be banned, muted, removed, or sanctioned.");
  if (action === "remove_member") {
    return {
      target: `member:${p.user_id}`,
      summary: `Remove ${name} from the community${p.hide_content ? " and hide their content" : ""}. Their sessions end at once; they may join again later as a new Standard member. Reason: ${p.reason}`,
    };
  }
  if (action === "sanction_member") {
    return {
      target: `member:${p.user_id}`,
      summary: `${p.kind === "warn" ? "Warn" : p.kind === "mute" ? "Mute" : "Timeout"} ${name}${p.duration_hours ? ` for ${p.duration_hours} hour(s)` : " (record only)"}. Reason: ${p.reason}`,
    };
  }
  if (action === "ban_member") {
    return {
      target: `member:${p.user_id}`,
      summary: `Ban ${name} ${p.ban_days ? `for ${p.ban_days} day(s)` : "permanently"}${p.hide_content ? " and hide their content" : ""}. Reason: ${p.reason}`,
    };
  }
  return {
    target: `member:${p.user_id}`,
    summary: `Mute ${name} for ${p.duration_hours} hour(s) (cannot post or comment). Reason: ${p.reason}`,
  };
}

function originOf(ctx: any): string | undefined {
  try {
    return typeof ctx?.url === "function"
      ? new URL(ctx.url("/")).origin : undefined;
  } catch { return undefined; }
}

/** Run the domain function for a confirmed payload. Returns a
 *  sanitized result (member email never leaves through MCP). */
async function executeSensitive(
  c: Caller, action: SensitiveAction, p: any, ctx: any,
): Promise<Record<string, unknown>> {
  const reason = String(p.reason ?? "");
  switch (action) {
    case "grant_tier": {
      const out = await assignTier(p.user_id, p.tier, p.duration_days ?? null,
        c.userId, p.mode ?? "scheduled", reason);
      return { user_id: p.user_id, tier: out.after.tier,
        duration_days: p.duration_days ?? null, mode: p.mode ?? "scheduled",
        before: out.before, after: out.after,
        action: out.action, explanation: out.explanation };
    }
    case "revoke_tier": {
      // Disatukan (Fase 2): one semantics — assign Standard
      // immediate through the same door as grant_tier/Manage.
      const out = await assignTier(p.user_id, "standard", null,
        c.userId, "immediate", reason);
      return { user_id: p.user_id, tier: out.after.tier,
        before: out.before, after: out.after,
        action: out.action, explanation: out.explanation };
    }
    case "ban_member": {
      const actor = await actorContext(c.userId, c.role);
      const detail = await setStatus(c.userId, p.user_id, "banned", {
        hideContent: p.hide_content === true, reason,
        banDays: p.ban_days ?? null, actorContext: actor,
      });
      return { user_id: p.user_id, status: "banned",
        member: detail ? publicMember({ ...detail }) : null };
    }
    case "mute_member": {
      const actor = await actorContext(c.userId, c.role);
      const out = await issueSanction(actor, p.user_id, "mute",
        p.duration_hours, p.reason);
      return { user_id: p.user_id, ...out };
    }
    case "broadcast_announcement": {
      if (p.post_id) {
        const post = await getPost(p.post_id);
        if (!post || post!.status !== "published")
          fail("NOT_FOUND", "Published post not found.");
        const gate = postGate(post!);
        const queued = await broadcastAnnouncement({
          postId: post!.id, slug: post!.slug ?? post!.id,
          title: post!.title, body: post!.body,
          bodyPt: post!.body_pt, authorId: c.userId,
          origin: originOf(ctx),
          gateTier: gate.tier, gateLevel: gate.level,
        });
        if (queued < 0)
          fail("RATE_LIMITED",
            "Broadcast brake blocked the email. Preview again after the interval.");
        return { post_id: post!.id, slug: post!.slug ?? null,
          broadcast_queued: queued };
      }
      const out = await createPost(
        { id: c.userId, role: c.role },
        { title: p.title, body: p.body ?? "", body_pt: p.body_pt,
          category_slug: p.category_slug ?? "announcements",
          image_url: p.image_url ?? "", email_members: true,
          origin: originOf(ctx) },
      );
      return { post_id: out.id, slug: out.slug, status: out.status,
        broadcast_queued: out.broadcast ?? null,
        ...(out.broadcast === -1
          ? { warning: "Post published, but the broadcast brake blocked the email." }
          : {}) };
    }
    case "export_members": {
      const { handleManageRoute } = await import("../manage-routes");
      const out = await handleManageRoute("members",
        { action: "export", status: p.status, tier: p.tier,
          search: p.search, trusted: p.trusted, reason },
        { id: c.userId, role: c.role }) as any;
      return { count: out.count, csv: out.csv };
    }
    case "set_member_role": {
      const { handleManageRoute } = await import("../manage-routes");
      const out = await handleManageRoute("members",
        { action: "set-role", user_id: p.user_id, role: p.role, reason },
        { id: c.userId, role: c.role });
      return { user_id: p.user_id, role: p.role, result: out };
    }
    case "refund_order": {
      const { handleManageRoute } = await import("../manage-routes");
      const out = await handleManageRoute("payment-desk",
        { action: "refund", id: p.order_id,
          refund_amount: p.amount_idr, refund_reason: reason },
        { id: c.userId, role: c.role });
      return { order_id: p.order_id, ...(out as object) };
    }
    // Fase 6: every member-admin mutation rides the SAME Manage
    // members door as the human panel (one owner, one door).
    case "remove_member": {
      const { handleManageRoute } = await import("../manage-routes");
      const out = await handleManageRoute("members",
        { action: "status", user_id: p.user_id, status: "removed",
          hide_content: p.hide_content === true, reason },
        { id: c.userId, role: c.role }) as any;
      return { user_id: p.user_id, status: "removed",
        member: out ? publicMember({ ...out }) : null };
    }
    case "bulk_members": {
      const { handleManageRoute } = await import("../manage-routes");
      const out = await handleManageRoute("members",
        { action: "bulk", ids: [...new Set(p.ids as string[])],
          bulk_action: p.bulk_action, slot: p.slot, mode: p.mode,
          duration_days: p.duration_days,
          hide_content: p.hide_content, ban_days: p.ban_days, reason },
        { id: c.userId, role: c.role }) as any;
      return { bulk_action: p.bulk_action, count: out.count,
        failed: out.failed, results: out.results };
    }
    case "transfer_owner": {
      const { handleManageRoute } = await import("../manage-routes");
      const out = await handleManageRoute("members",
        { action: "transfer-owner", user_id: p.user_id, reason },
        { id: c.userId, role: c.role }) as any;
      return { user_id: p.user_id, transferred: true, result: out };
    }
    case "set_category_moderator": {
      const { handleManageRoute } = await import("../manage-routes");
      const out = await handleManageRoute("members",
        { action: "moderator", user_id: p.user_id,
          category_id: p.category_id ?? undefined,
          assign: p.assign, reason },
        { id: c.userId, role: c.role }) as any;
      return { user_id: p.user_id, assign: p.assign,
        category_id: p.category_id ?? null,
        moderators: (out.moderators ?? []).map((m: any) =>
          publicMember({ ...m })) };
    }
    case "sanction_member": {
      const { handleManageRoute } = await import("../manage-routes");
      const out = await handleManageRoute("members",
        { action: "sanction", user_id: p.user_id,
          sanction_kind: p.kind,
          duration_hours: p.duration_hours ?? null, reason },
        { id: c.userId, role: c.role }) as any;
      return { user_id: p.user_id, kind: p.kind, ...out };
    }
    case "lift_sanction": {
      const { handleManageRoute } = await import("../manage-routes");
      const out = await handleManageRoute("members",
        { action: "sanction-lift", sanction_id: p.sanction_id, reason },
        { id: c.userId, role: c.role }) as any;
      return { sanction_id: p.sanction_id, lifted: true, result: out };
    }
    // Fase 7: plans/invites/access mutations ride the SAME
    // Manage tiers/invites/resources doors as the human panel.
    case "update_plan_tier": {
      const tiers = await manageDoor(c, "tiers", {
        action: "update", slot: p.slot, benefits: p.benefits,
        active: p.active, benefit_hidden: p.benefit_hidden,
        recap_cadence: p.recap_cadence, reason,
      });
      return { slot: p.slot, tiers };
    }
    case "delete_plan_offer": {
      const out = await manageDoor(c, "tiers", {
        action: "offer-delete", offer_id: p.offer_id, reason,
      });
      return { offer_id: p.offer_id, deactivated: true,
        tiers: out.tiers, offers: out.offers };
    }
    case "set_member_override": {
      await manageDoor(c, "tiers", {
        action: p.grant ? "override" : "revoke",
        user_id: p.user_id, resource_type: p.resource_type,
        resource_id: p.resource_id, reason,
      });
      return { user_id: p.user_id, resource_type: p.resource_type,
        resource_id: p.resource_id, grant: p.grant };
    }
    case "create_paid_invite": {
      const out = await createInviteThroughManageDoor(c, {
        tier: p.tier, email: p.email, max_uses: p.max_uses,
        expires_days: p.expires_days,
        duration_days: p.duration_days, reason,
      });
      return { tier: p.tier, ...out };
    }
    case "bulk_revoke_invites": {
      const ids = [...new Set(p.ids as string[])];
      const out = await manageDoor(c, "invites", {
        action: "bulk-revoke", ids, reason,
      });
      return { requested: ids.length, count: out.count };
    }
    case "bulk_set_resource_gate": {
      const out = await manageDoor(c, "resources", {
        action: "bulk-set", items: p.items,
        gate_tier: p.gate_tier, gate_level: p.gate_level,
        gate_read_only: p.gate_read_only, reason,
      });
      return { gate_tier: p.gate_tier ?? null,
        gate_level: p.gate_level ?? null, ...out };
    }
    case "upsert_plan_offer": {
      const offers = await upsertOffer(
        { id: p.offer_id, tier: p.tier, duration_days: p.duration_days,
          price_idr: p.price_idr, active: p.active },
        c.userId, reason);
      return { tier: p.tier, duration_days: p.duration_days,
        price_idr: p.price_idr, offers };
    }
  }
}

/** Per-action capability answer (ONE table) at preview time: the
 *  agent acts in the connected person's role, so §9.3 limits
 *  (moderator ban cap, staff never ban/mute team, owner never
 *  target) are enforced here, not only in the domain. Broadcast =
 *  staff+ row, moderators denied (Henry 2026-12-18 §9.2).
 *  Grant/revoke/offer are owner-only business decisions: non-owner
 *  is rejected outright, not queued (Kontrak H §3d). */
async function assertSensitiveCapability(
  c: Caller, action: SensitiveAction, p: any, owner: boolean,
): Promise<void> {
  if (action === "broadcast_announcement") {
    if (!callerCan(c, "broadcast"))
      fail("FORBIDDEN",
        "Broadcast is staff-only; moderators cannot email all members.");
    return;
  }
  // Fase 6: handing out moderator power is editor/owner work
  // (classroom.manage row, same as the domain); moderators are
  // rejected, the owner still confirms at preview.
  if (action === "set_category_moderator") {
    if (!callerCan(c, "classroom.manage"))
      fail("FORBIDDEN",
        "Only an editor or the owner can assign moderators.");
    return;
  }
  // Fase 7: bulk invite revoke is team work (gate.view, same as
  // the Manage invites door); staff execute in-role, the owner
  // confirms. Plans/paid invites/access gates fall through to
  // the owner-only branch below.
  if (action === "bulk_revoke_invites") {
    if (!callerCan(c, "gate.view"))
      fail("FORBIDDEN", "Team only.");
    return;
  }
  if (action === "lift_sanction") {
    if (!callerCan(c, "member.mute"))
      fail("FORBIDDEN", "Only moderators can lift sanctions.");
    return;
  }
  if (action === "bulk_members") {
    // Bulk tier is a tier grant: owner-only like grant_tier.
    if (p.bulk_action === "tier") {
      if (!owner)
        fail("FORBIDDEN",
          "Only the community owner can grant or revoke tiers. Your agent acts in your role and this is outside it, so it is rejected, not queued.");
      return;
    }
    if (!callerCan(c, "member.manage"))
      fail("FORBIDDEN", "Team and moderators only.");
    // Moderator bulk limits (no remove, ban <=7d, <=50) and
    // protected-target exclusion live in the domain door.
    return;
  }
  if (action === "ban_member" || action === "mute_member"
    || action === "remove_member" || action === "sanction_member") {
    const actor = await actorContext(c.userId, c.role);
    const capability = action === "ban_member" || action === "remove_member"
      ? "member.ban" : "member.mute";
    if (!can(capabilityActorFromLegacy(actor), capability))
      fail("FORBIDDEN", "Only staff or assigned moderators can do this.");
    if (owner) return;
    // Scoped-moderator limits answer before target lookup, so a
    // missing target never masks the honest refusal.
    if (!callerCan(c, "gate.view") && action === "remove_member")
      fail("FORBIDDEN",
        "Moderators cannot remove members; ask an editor or the owner.");
    const target = await memberDetail(p.user_id);
    if (!target) fail("NOT_FOUND", "Member not found.");
    // Owner target is never bannable/mutable (Kontrak D §9.3),
    // including a Better-Auth-only owner with no staff mirror.
    if (p.user_id === (await currentOwnerId()))
      fail("FORBIDDEN", "The community owner cannot be banned, muted, removed, or sanctioned.");
    // Team target (LIVE staff role or moderator assignment) is
    // owner-only; no mirror decides (Kontrak D).
    const liveRole = await membershipRoleNumber(p.user_id).catch(() => null);
    if (canRoleNumber(liveRole, "gate.view")
      || (target!.moderator_categories?.length ?? 0) > 0)
      fail("FORBIDDEN",
        "Team members can only be banned, muted, removed, or sanctioned by the owner.");
    const moderatorOnly = !callerCan(c, "gate.view");
    if (moderatorOnly && action === "ban_member"
      && (p.ban_days == null || p.ban_days > MODERATOR_BAN_MAX_DAYS))
      fail("FORBIDDEN",
        `Moderators can ban for at most ${MODERATOR_BAN_MAX_DAYS} days; ask staff or the owner for longer.`);
    // Mute/sanction duration is schema-capped at 168h for everyone.
    return;
  }
  // grant/revoke tier + plan offer: owner-only (tier.grant /
  // business.decide rows). Staff agent = rejected, not queued.
  if (!owner)
    fail("FORBIDDEN",
      "Only the community owner can do this (tiers, plan prices and benefits, paid invites, member overrides, access gates, member export, team roles, refunds, ownership transfer). Your agent acts in your role and this is outside it, so it is rejected, not queued. Ask the owner to run it with their own MCP connection.");
}

export const sensitiveHandlers = {
  async preview_sensitive_action(c: Caller, input: any, ctx: any) {
    const owner = await isOwnerCaller(c);
    const action = input.action as SensitiveAction;
    if (!SENSITIVE_ACTIONS.includes(action))
      fail("INVALID_INPUT", "Unknown sensitive action.");
    const payload = sensitivePayloadSchemas[action].parse(input.payload ?? {}) as any;
    await assertSensitiveCapability(c, action, payload, owner);
    assertWriteScope(ctx, owner ? "owner"
      : callerCan(c, "gate.view") ? "staff" : "member");
    await rateGate(c);
    const { summary, target } = await validateAndSummarize(c, action, payload);
    if (!owner) {
      // Ban/mute/broadcast inside the caller's capability execute
      // directly in their role (capability + §9.3 limits checked
      // above). Owner-class actions never reach here.
      const result = await executeSensitive(c, action, payload, ctx);
      await auditMcp(c, "preview_sensitive_action",
        `${action}:${target}`, String(payload.reason ?? ""));
      return {
        ok: true, action, summary, target, executed: true, result,
        next: "Executed in your role. Nothing is queued for approval.",
      };
    }
    const { confirm_token: token, expires_at: expiresAt } =
      await issueConfirmation(c.userId, action, payload, summary);
    await auditMcp(c, "preview_sensitive_action",
      `${action}:${target}`, String(payload.reason ?? ""));
    return {
      ok: true, action, summary, target,
      confirm_token: token, expires_at: expiresAt,
      next: "Call confirm_sensitive_action with this confirm_token within 10 minutes to execute. Nothing has run yet.",
    };
  },

  async confirm_sensitive_action(c: Caller, input: any, ctx: any) {
    assertWriteScope(ctx, "owner");
    await assertOwnerCaller(c);
    await rateGate(c);
    const row = await findConfirmation(String(input.confirm_token));
    if (!row) fail("NOT_FOUND", "Confirmation token not found.");
    if (row!.actor_id !== c.userId)
      fail("FORBIDDEN", "This confirmation belongs to another actor.");
    if (row!.used_at)
      fail("CONFLICT", "This confirmation was already used. Preview again.");
    if (row!.expires_at <= new Date().toISOString())
      fail("CONFLICT", "This confirmation expired. Preview again.");
    const action = row!.action as SensitiveAction;
    if (!SENSITIVE_ACTIONS.includes(action))
      fail("INVALID_INPUT", "Unknown sensitive action.");
    const payload = sensitivePayloadSchemas[action].parse(
      JSON.parse(row!.payload_json)) as any;
    // Payload binding: the stored payload must still hash to the value
    // bound at preview time (tamper / corruption check).
    if ((await payloadHash(action, payload)) !== row!.payload_hash)
      fail("CONFLICT", "Confirmation payload mismatch. Preview again.");
    // Atomic single-use claim (guard.ts): only the request that
    // flips used_at executes, even under concurrent confirms.
    if (!(await claimConfirmation(row!.id, c.userId)))
      fail("CONFLICT", "This confirmation was already used or expired. Preview again.");
    const result = await executeSensitive(c, action, payload, ctx);
    await auditMcp(c, "confirm_sensitive_action",
      `${action}:${payload.user_id ?? payload.post_id ?? payload.offer_id ?? payload.slot ?? payload.tier ?? ""}`,
      String(payload.reason ?? ""));
    return { ok: true, action, summary: row!.summary, result };
  },
};

export type SensitiveTool = keyof typeof sensitiveHandlers;
