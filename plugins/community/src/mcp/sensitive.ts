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
import { assignTier, revokeTier, upsertOffer } from "../tiers";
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
import { auditMcp, rateGate } from "./write";

export const SENSITIVE_ACTIONS = [
  "grant_tier", "revoke_tier", "ban_member", "mute_member",
  "broadcast_announcement", "upsert_plan_offer",
  "export_members", "set_member_role", "refund_order",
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
    "duration_days is required for a paid tier (days, or null for lifetime)"),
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
    status: z.string().trim().max(40).optional(),
    tier: z.enum(["standard", "premium", "vip"]).optional(),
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
      summary: `Export members${p.tier ? ` on ${p.tier}` : ""}${p.status ? ` with status ${p.status}` : ""} including email addresses. Reason: ${p.reason}`,
    };
  }
  if (action === "refund_order") {
    return {
      target: `order:${p.order_id}`,
      summary: `Refund order ${p.order_id}${p.amount_idr ? ` partially (${formatIdr(p.amount_idr)}, access stays)` : " in full (access revoked)"}. Manual refund: send the money back to the buyer manually. Reason: ${p.reason}`,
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
      summary: `Grant ${name} the ${p.tier} plan (${durationLabel(p.duration_days)}, mode ${p.mode ?? "scheduled"}). Current tier: ${member!.tier}. This is free paid access, no payment taken.`,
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
      summary: `Revoke ${name}'s paid access and reset them to Standard immediately. Current tier: ${member!.tier}.`,
    };
  }
  // ban / mute: never the owner, never yourself (domain enforces too).
  if (p.user_id === c.userId)
    fail("FORBIDDEN", "You cannot do this to yourself.");
  if (p.user_id === (await currentOwnerId()))
    fail("FORBIDDEN", "The community owner cannot be banned or muted.");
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
      await assignTier(p.user_id, p.tier, p.duration_days ?? null,
        c.userId, p.mode ?? "scheduled", reason);
      return { user_id: p.user_id, tier: p.tier,
        duration_days: p.duration_days ?? null, mode: p.mode ?? "scheduled" };
    }
    case "revoke_tier": {
      await revokeTier(p.user_id, c.userId, { reason });
      return { user_id: p.user_id, tier: "standard" };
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
        { action: "export", status: p.status, tier: p.tier, reason },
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
  if (action === "ban_member" || action === "mute_member") {
    const actor = await actorContext(c.userId, c.role);
    const capability = action === "ban_member" ? "member.ban" : "member.mute";
    if (!can(capabilityActorFromLegacy(actor), capability))
      fail("FORBIDDEN", "Only staff or assigned moderators can do this.");
    if (owner) return;
    const target = await memberDetail(p.user_id);
    if (!target) fail("NOT_FOUND", "Member not found.");
    // Owner target is never bannable/mutable (Kontrak D §9.3),
    // including a Better-Auth-only owner with no staff mirror.
    if (p.user_id === (await currentOwnerId()))
      fail("FORBIDDEN", "The community owner cannot be banned or muted.");
    // Team target (LIVE staff role or moderator assignment) is
    // owner-only; no mirror decides (Kontrak D).
    const liveRole = await membershipRoleNumber(p.user_id).catch(() => null);
    if (canRoleNumber(liveRole, "gate.view")
      || (target!.moderator_categories?.length ?? 0) > 0)
      fail("FORBIDDEN",
        "Team members can only be banned or muted by the owner.");
    const moderatorOnly = !callerCan(c, "gate.view");
    if (moderatorOnly && action === "ban_member"
      && (p.ban_days == null || p.ban_days > MODERATOR_BAN_MAX_DAYS))
      fail("FORBIDDEN",
        `Moderators can ban for at most ${MODERATOR_BAN_MAX_DAYS} days; ask staff or the owner for longer.`);
    // Mute duration is schema-capped at 168h (7 days) for everyone.
    return;
  }
  // grant/revoke tier + plan offer: owner-only (tier.grant /
  // business.decide rows). Staff agent = rejected, not queued.
  if (!owner)
    fail("FORBIDDEN",
      "Only the community owner can do this (tiers, plan prices, member export, team roles, refunds). Your agent acts in your role and this is outside it, so it is rejected, not queued. Ask the owner to run it with their own MCP connection.");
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
      `${action}:${payload.user_id ?? payload.post_id ?? payload.tier ?? ""}`,
      String(payload.reason ?? ""));
    return { ok: true, action, summary: row!.summary, result };
  },
};

export type SensitiveTool = keyof typeof sensitiveHandlers;
