// Invite data door (Slice 4). Link invites and email-bound invites grant a tier.
import { COMMUNITY_ID } from "./constants";
import { inviteRedeemAllowed, inviteUsable, tierRank, type InviteRow, type TierSlot } from "./rules";
import { getDb } from "./store";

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

export async function listInvites(q: InviteQuery = {}): Promise<{ invites: InviteRow[]; total: number; page: number }> {
  const db = await getDb();
  const clauses = ["community_id = ?"];
  const binds: unknown[] = [COMMUNITY_ID];
  if (q.status) { clauses.push("status = ?"); binds.push(q.status); }
  if (q.tier) { clauses.push("tier = ?"); binds.push(q.tier); }
  if (q.search) {
    clauses.push("(LOWER(COALESCE(email, '')) LIKE ? OR code LIKE ?)");
    binds.push(`%${q.search.toLowerCase()}%`, `%${q.search.toLowerCase()}%`);
  }
  const where = clauses.join(" AND ");
  const page = Math.max(1, q.page ?? 1);
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM community_invites WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const rows = await db
    .prepare(
      `SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at
       FROM community_invites WHERE ${where} ORDER BY created_at DESC LIMIT 25 OFFSET ?`,
    )
    .bind(...binds, (page - 1) * 25)
    .all<InviteRow>();
  return { invites: rows.results ?? [], total: totalRow?.n ?? 0, page };
}

export async function createInvite(input: {
  tier: TierSlot;
  email?: string;
  max_uses?: number;
  expires_days?: number;
}): Promise<InviteRow> {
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
    expires_at: input.expires_days
      ? new Date(Date.now() + input.expires_days * 24 * 3600 * 1000).toISOString()
      : null,
  };
  await db
    .prepare(
      `INSERT INTO community_invites (id, community_id, code, tier, email, max_uses, uses, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'active', ?, ?)`,
    )
    .bind(invite.id, COMMUNITY_ID, invite.code, invite.tier, invite.email, invite.max_uses, invite.created_at, invite.expires_at)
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
  return db.prepare("SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at FROM community_invites WHERE id = ? AND community_id = ?")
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
      "SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at FROM community_invites WHERE code = ?",
    )
    .bind(inviteCode)
    .first<InviteRow>();
  return !!invite && inviteUsable(invite, userEmail);
}

// Redeem for a signed-in member: grants the invite tier, counts the use.
export async function redeemInvite(
  inviteCode: string,
  user: { id: string; email: string },
): Promise<TierSlot | null> {
  const db = await getDb();
  const invite = await db
    .prepare(
      "SELECT id, code, tier, email, max_uses, uses, status, created_at, expires_at FROM community_invites WHERE code = ?",
    )
    .bind(inviteCode)
    .first<InviteRow>();
  if (!invite || !inviteUsable(invite, user.email)) return null;
  const member = await db
    .prepare("SELECT tier, status FROM community_memberships WHERE community_id = ? AND user_id = ?")
    .bind(COMMUNITY_ID, user.id)
    .first<{ tier: TierSlot; status: string }>();
  // Banned/left/non-member cannot redeem (invite is not a ban bypass).
  if (!member || !inviteRedeemAllowed(member.status)) return null;
  if (member && tierRank(member.tier) >= tierRank(invite.tier)) return member.tier;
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
  await db
    .prepare("UPDATE community_memberships SET tier = ? WHERE community_id = ? AND user_id = ?")
    .bind(invite.tier, COMMUNITY_ID, user.id)
    .run();
  return invite.tier;
}
