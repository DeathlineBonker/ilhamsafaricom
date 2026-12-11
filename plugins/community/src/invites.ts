// Invite data door (Slice 4). Link invites and email-bound invites grant a tier.
import { COMMUNITY_ID } from "./constants";
import { inviteUsable, tierRank, type InviteRow, type TierSlot } from "./rules";
import { getDb } from "./store";

const code = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) =>
    "abcdefghjkmnpqrstuvwxyz23456789"[b % 31],
  ).join("");

export async function listInvites(): Promise<InviteRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT id, code, tier, email, max_uses, uses, status, created_at
       FROM community_invites WHERE community_id = ? ORDER BY created_at DESC LIMIT 50`,
    )
    .bind(COMMUNITY_ID)
    .all<InviteRow>();
  return rows.results ?? [];
}

export async function createInvite(input: {
  tier: TierSlot;
  email?: string;
  max_uses?: number;
}): Promise<InviteRow> {
  const db = await getDb();
  const invite: InviteRow = {
    id: crypto.randomUUID(),
    code: code(),
    tier: input.tier,
    email: input.email?.toLowerCase() ?? null,
    max_uses: input.email ? 1 : (input.max_uses ?? 1),
    uses: 0,
    status: "active",
    created_at: new Date().toISOString(),
  };
  await db
    .prepare(
      `INSERT INTO community_invites (id, community_id, code, tier, email, max_uses, uses, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'active', ?)`,
    )
    .bind(invite.id, COMMUNITY_ID, invite.code, invite.tier, invite.email, invite.max_uses, invite.created_at)
    .run();
  return invite;
}

export async function revokeInvite(id: string): Promise<InviteRow[]> {
  const db = await getDb();
  await db.prepare("UPDATE community_invites SET status = 'revoked' WHERE id = ?").bind(id).run();
  return listInvites();
}

// Redeem for a signed-in member: grants the invite tier, counts the use.
export async function redeemInvite(
  inviteCode: string,
  user: { id: string; email: string },
): Promise<TierSlot | null> {
  const db = await getDb();
  const invite = await db
    .prepare(
      "SELECT id, code, tier, email, max_uses, uses, status, created_at FROM community_invites WHERE code = ?",
    )
    .bind(inviteCode)
    .first<InviteRow>();
  if (!invite || !inviteUsable(invite, user.email)) return null;
  const member = await db
    .prepare("SELECT tier FROM community_memberships WHERE community_id = ? AND user_id = ?")
    .bind(COMMUNITY_ID, user.id)
    .first<{ tier: TierSlot }>();
  if (member && tierRank(member.tier) >= tierRank(invite.tier)) return member.tier;
  await db
    .prepare("UPDATE community_invites SET uses = uses + 1 WHERE id = ?")
    .bind(invite.id)
    .run();
  await db
    .prepare("UPDATE community_memberships SET tier = ? WHERE community_id = ? AND user_id = ?")
    .bind(invite.tier, COMMUNITY_ID, user.id)
    .run();
  return invite.tier;
}
