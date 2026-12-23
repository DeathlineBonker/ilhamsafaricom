// Invite data door (Slice 4). Link invites and email-bound invites grant a tier.
import { COMMUNITY_ID } from "./constants";
import {
  inviteExpiresAt, inviteGrantNeeded, inviteRedeemAllowed,
  inviteUsable, requireExplicitDuration, tierRank,
  type InviteRow, type TierSlot,
} from "./rules";
import { getDb } from "./store";
import { pageMeta } from "../../../src/lib/pagination";
import { grantEntitlement, listTiers, memberEntitlement } from "./tiers";

// P1-8: 12 chars over a 31-symbol alphabet (~59 bits), up from 9 (~45).
// Existing shorter codes keep working — lookup is by exact code.
export const inviteCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    "abcdefghjkmnpqrstuvwxyz23456789"[b % 31],
  ).join("");

export interface InviteQuery {
  status?: string;
  tier?: string;
  search?: string;
  page?: number;
}

export async function listInvites(q: InviteQuery = {}): Promise<{
  invites: InviteRow[]; total: number; page: number; pages: number; page_size: number;
}> {
  const db = await getDb();
  const clauses = ["community_id = ?"];
  const binds: unknown[] = [COMMUNITY_ID];
  if (q.status) { clauses.push("status = ?"); binds.push(q.status); }
  if (q.tier) { clauses.push("tier = ?"); binds.push(q.tier); }
  if (q.search) {
    const term = `%${q.search.toLowerCase().replace(/[%_]/g, "")}%`;
    clauses.push("(LOWER(COALESCE(email, '')) LIKE ? OR code LIKE ?)");
    binds.push(term, term);
  }
  const where = clauses.join(" AND ");
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM community_invites WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  // Clamped by the shared helper: revoking the last row of the last
  // page lands on the new last page, never an empty list. Order ends
  // in the unique id so equal timestamps cannot swap between pages.
  const meta = pageMeta(total, q.page ?? 1, 25);
  const rows = await db
    .prepare(
      `SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at, duration_days
       FROM community_invites WHERE ${where}
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, meta.perPage, meta.offset)
    .all<InviteRow>();
  return {
    invites: rows.results ?? [], total,
    page: meta.page, pages: meta.pages, page_size: meta.perPage,
  };
}

export async function createInvite(input: {
  tier: TierSlot;
  email?: string;
  max_uses?: number;
  expires_days?: number;
  /** Explicit access duration for a paid tier (null = lifetime). */
  duration_days?: number | null;
}): Promise<InviteRow> {
  // No silent lifetime: a paid-tier invite must choose its duration.
  const durationDays = tierRank(input.tier) > 0
    ? requireExplicitDuration(input.duration_days) : null;
  // Retired paid slot: no new invites into it. Invites already issued
  // still redeem (grandfathered) — only creation is closed.
  if (tierRank(input.tier) > 0) {
    const tier = (await listTiers()).find((t) => t.slot === input.tier);
    if (!tier || tier.active !== 1) throw new Error("That plan is not available.");
  }
  const db = await getDb();
  const invite: InviteRow = {
    id: crypto.randomUUID(),
    code: inviteCode(),
    tier: input.tier,
    email: input.email?.toLowerCase() ?? null,
    max_uses: input.email ? 1 : (input.max_uses ?? 1),
    uses: 0,
    status: "active",
    created_at: new Date().toISOString(),
    expires_at: inviteExpiresAt(input.expires_days),
    duration_days: durationDays,
  };
  await db
    .prepare(
      `INSERT INTO community_invites (id, community_id, code, tier, email, max_uses, uses, status, created_at, expires_at, duration_days)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'active', ?, ?, ?)`,
    )
    .bind(invite.id, COMMUNITY_ID, invite.code, invite.tier, invite.email, invite.max_uses, invite.created_at, invite.expires_at, invite.duration_days)
    .run();
  return invite;
}

export async function revokeInvite(id: string) {
  const db = await getDb();
  await db.prepare("UPDATE community_invites SET status = 'revoked' WHERE id = ?").bind(id).run();
  return listInvites();
}

export async function getInvite(id: string): Promise<InviteRow | null> {
  const db = await getDb();
  return db.prepare("SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at, duration_days FROM community_invites WHERE id = ? AND community_id = ?")
    .bind(id, COMMUNITY_ID).first<InviteRow>();
}

export async function bulkRevokeInvites(ids: string[]): Promise<{ count: number }> {
  const db = await getDb();
  let count = 0;
  for (const id of ids.slice(0, 500)) {
    const r = await db.prepare("UPDATE community_invites SET status = 'revoked' WHERE id = ? AND community_id = ? AND status = 'active'")
      .bind(id, COMMUNITY_ID).run() as { meta?: { changes?: number } };
    count += r.meta?.changes ?? 0;
  }
  return { count };
}

// Validate an invite WITHOUT consuming it (join gate: a bogus code must
// not create membership in a private/invite-only community).
export async function peekInvite(inviteCode: string, userEmail: string): Promise<boolean> {
  const db = await getDb();
  const invite = await db
    .prepare(
      "SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at, duration_days FROM community_invites WHERE code = ?",
    )
    .bind(inviteCode)
    .first<InviteRow>();
  return !!invite && inviteUsable(invite, userEmail);
}

// Batch P: why an invite fails for THIS signed-in person, so the
// join door can say so instead of failing silently. An email-bound
// invite opened with the wrong account is "email-mismatch" (the
// bound email itself is never revealed); dead/expired/exhausted/
// unknown codes are "unusable". Pure over the row for testing.
export type InviteVerdict = "ok" | "email-mismatch" | "unusable";
export function inviteVerdictFor(
  invite: InviteRow | null, userEmail: string,
): InviteVerdict {
  if (!invite) return "unusable";
  if (inviteUsable(invite, userEmail)) return "ok";
  return invite.email && inviteUsable({ ...invite, email: null }, "")
    ? "email-mismatch" : "unusable";
}
export async function peekInviteVerdict(
  inviteCode: string, userEmail: string,
): Promise<InviteVerdict> {
  const db = await getDb();
  const invite = await db
    .prepare(
      "SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at, duration_days FROM community_invites WHERE code = ?",
    )
    .bind(inviteCode)
    .first<InviteRow>();
  return inviteVerdictFor(invite, userEmail);
}

// Anonymous peek (S1): is this code real and still usable, ignoring
// any email binding (the visitor has not signed in yet, so we cannot
// know their email)? Lets the sign-in door reject a bogus invite
// before showing the auth form, without leaking the bound email.
export async function peekInviteCode(inviteCode: string): Promise<boolean> {
  const db = await getDb();
  const invite = await db
    .prepare(
      "SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at, duration_days FROM community_invites WHERE code = ?",
    )
    .bind(inviteCode)
    .first<InviteRow>();
  return !!invite && inviteUsable({ ...invite, email: null }, "");
}

// Redeem for a signed-in member: grants the invite tier, counts the use.
export async function redeemInvite(
  inviteCode: string,
  user: { id: string; email: string },
): Promise<TierSlot | null> {
  const db = await getDb();
  const invite = await db
    .prepare(
      "SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at, duration_days FROM community_invites WHERE code = ?",
    )
    .bind(inviteCode)
    .first<InviteRow>();
  if (!invite || !inviteUsable(invite, user.email)) return null;
  const member = await db
    .prepare("SELECT status FROM community_memberships WHERE community_id = ? AND user_id = ?")
    .bind(COMMUNITY_ID, user.id)
    .first<{ status: string }>();
  // Banned/left/non-member cannot redeem (invite is not a ban bypass).
  if (!member || !inviteRedeemAllowed(member.status)) return null;
  // Legacy invites carry duration_days NULL = the lifetime promise they
  // were issued with; new invites stored their explicit choice.
  const durationDays = invite.duration_days ?? null;
  const plan = await memberEntitlement(user.id);
  // Already covered (e.g. lifetime at/above the invite tier, or the
  // same downgrade already scheduled): do not consume a use.
  if (!inviteGrantNeeded(plan, invite.tier, durationDays))
    return plan.tier;
  // Atomic claim (P0): the uses<max_uses guard lives in the UPDATE itself,
  // so two concurrent redeems of a max_uses=1 invite cannot both succeed
  // (the SELECT above is only for tier/email checks).
  const claim = await db
    .prepare(
      `UPDATE community_invites SET uses = uses + 1
       WHERE id = ? AND status = 'active' AND uses < max_uses
         AND (expires_at IS NULL OR expires_at > ?)`,
    )
    .bind(invite.id, new Date().toISOString())
    .run() as { meta?: { changes?: number } };
  if (!claim.meta?.changes) return null;
  try {
    // No sourceRef: the atomic uses-claim above is the idempotency
    // guard, and a multi-use invite redeemed again must extend again.
    // One-plan transition inside grantEntitlement: upgrade converts
    // remaining value to credit, a lower invite schedules after the
    // current plan instead of becoming fallback cover.
    const grant = await grantEntitlement(user.id, invite.tier, durationDays, "invite", "invite");
    return grant.tier;
  } catch (e) {
    // Grant failed after claiming a use: give the use back.
    await db.prepare("UPDATE community_invites SET uses = MAX(0, uses - 1) WHERE id = ?")
      .bind(invite.id).run();
    throw e;
  }
}
