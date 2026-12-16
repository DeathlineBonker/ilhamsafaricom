// MCP Stage 3: owner-only sensitive actions behind a two-step
// preview -> confirm flow. preview_sensitive_action validates the
// payload, returns a human summary plus a single-use confirm_token
// (stored hashed in community_mcp_confirmations, schema v30, 10-min
// expiry, bound to actor + action + payload hash). Nothing executes
// at preview. confirm_sensitive_action re-checks owner authority,
// atomically claims the token, and only then runs the domain
// function. A failed execution still consumes the token: preview
// again for a fresh one. createSettingConfirmation does not fit here
// (emailed visibility/join-mode changes only, string-valued changes).
import { z } from "astro/zod";
import { actorContext, issueSanction } from "../admin-team";
import { COMMUNITY_ID, formatIdr } from "../constants";
import { broadcastAnnouncement, broadcastBrakeWaitMs } from "../email";
import { createPost, getPost } from "../feed";
import { memberDetail, setStatus } from "../members";
import { postGate, postImageUrlSchema } from "../rules";
import { currentOwnerId, getDb } from "../store";
import { assignTier, revokeTier, upsertOffer } from "../tiers";
import {
  assertOwnerCaller, assertWriteScope, fail, publicMember, type Caller,
} from "./guard";
import { auditMcp, rateGate } from "./write";

export const SENSITIVE_ACTIONS = [
  "grant_tier", "revoke_tier", "ban_member", "mute_member",
  "broadcast_announcement", "upsert_plan_offer",
] as const;
export type SensitiveAction = (typeof SENSITIVE_ACTIONS)[number];

export const CONFIRM_TTL_MS = 10 * 60 * 1000;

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
};

/** Stable JSON (sorted keys) so the payload hash is order-proof. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

const sha256 = async (text: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

export const payloadHash = (action: string, payload: unknown) =>
  sha256(canonicalJson({ action, payload }));

const randomToken = () =>
  [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");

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

export const sensitiveHandlers = {
  async preview_sensitive_action(c: Caller, input: any, ctx: any) {
    assertWriteScope(ctx, "owner");
    await assertOwnerCaller(c);
    await rateGate(c);
    const action = input.action as SensitiveAction;
    const payload = sensitivePayloadSchemas[action].parse(input.payload ?? {}) as any;
    const { summary, target } = await validateAndSummarize(c, action, payload);
    const token = randomToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CONFIRM_TTL_MS).toISOString();
    const db = await getDb();
    await db.prepare(
      `INSERT INTO community_mcp_confirmations
         (id, community_id, actor_id, action, payload_json, payload_hash,
          summary, token_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).bind(crypto.randomUUID(), COMMUNITY_ID, c.userId, action,
      JSON.stringify(payload), await payloadHash(action, payload), summary,
      await sha256(token), expiresAt, now.toISOString()).run();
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
    const db = await getDb();
    const tokenHash = await sha256(String(input.confirm_token));
    const row = await db.prepare(
      `SELECT id, actor_id, action, payload_json, payload_hash, summary,
              expires_at, used_at
         FROM community_mcp_confirmations
        WHERE community_id = ? AND token_hash = ?`,
    ).bind(COMMUNITY_ID, tokenHash).first<{
      id: string; actor_id: string; action: string; payload_json: string;
      payload_hash: string; summary: string; expires_at: string;
      used_at: string | null;
    }>();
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
    // Atomic single-use claim: only the request that flips used_at
    // executes, even under concurrent confirms.
    const claim = await db.prepare(
      `UPDATE community_mcp_confirmations SET used_at = ?
        WHERE id = ? AND community_id = ? AND actor_id = ?
          AND used_at IS NULL AND expires_at > ?`,
    ).bind(new Date().toISOString(), row!.id, COMMUNITY_ID, c.userId,
      new Date().toISOString()).run() as { meta?: { changes?: number } };
    if (!claim.meta?.changes)
      fail("CONFLICT", "This confirmation was already used or expired. Preview again.");
    const result = await executeSensitive(c, action, payload, ctx);
    await auditMcp(c, "confirm_sensitive_action",
      `${action}:${payload.user_id ?? payload.post_id ?? payload.tier ?? ""}`,
      String(payload.reason ?? ""));
    return { ok: true, action, summary: row!.summary, result };
  },
};

export type SensitiveTool = keyof typeof sensitiveHandlers;
