// Simple referral: one owner setting (reward days per paying referral)
// + on/off. A member shares their link; when a genuinely new member
// who joined through it first pays for Premium/VIP, the sharer gets
// that many days of the same tier (or their current higher tier, so a
// reward never downgrades anyone), stacking from expiry. No payout,
// no milestones. One referred person counts once, ever; self-referral
// and owner/staff referrers are rejected by the system, not settings.
import { COMMUNITY_ID, COMMUNITY_PATH, isStaffRole } from "./constants";
import { TIER_LABELS, tierRank, type TierSlot } from "./rules";
import { getDb } from "./store";

export const REFERRAL_COOKIE = "sdq_ref";
export function normalizeReferralCode(raw: string | null | undefined): string {
  const code = (raw ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{6,16}$/.test(code) ? code : "";
}
/** Reward tier: purchased tier, lifted to the sharer's current tier. */
export function referralRewardTier(current: TierSlot, purchased: TierSlot): TierSlot {
  return tierRank(current) > tierRank(purchased) ? current : purchased;
}
export function clampRewardDays(days: number): number {
  return Math.max(1, Math.min(365, Math.floor(days) || 30));
}

async function settings(db: Awaited<ReturnType<typeof getDb>>) {
  const row = await db.prepare(
    "SELECT referral_enabled, referral_reward_days, owner_user_id FROM community WHERE id = ?",
  ).bind(COMMUNITY_ID).first<{ referral_enabled: number; referral_reward_days: number; owner_user_id: string | null }>()
    .catch(() => null);
  return { enabled: (row?.referral_enabled ?? 1) !== 0,
    days: clampRewardDays(row?.referral_reward_days ?? 30), ownerId: row?.owner_user_id ?? null };
}

/** The member's unique share code, created lazily on first view. */
export async function referralCodeFor(userId: string): Promise<string> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT referral_code FROM community_memberships WHERE community_id = ? AND user_id = ? AND status = 'active'",
  ).bind(COMMUNITY_ID, userId).first<{ referral_code: string | null }>().catch(() => null);
  if (row?.referral_code) return row.referral_code;
  if (!row) return "";
  for (let i = 0; i < 5; i++) {
    const code = crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
    const done = await db.prepare(
      "UPDATE community_memberships SET referral_code = ? WHERE community_id = ? AND user_id = ? AND referral_code IS NULL",
    ).bind(code, COMMUNITY_ID, userId).run().catch(() => null) as { meta?: { changes?: number } } | null;
    if (done?.meta?.changes) return code;
    const again = await db.prepare(
      "SELECT referral_code FROM community_memberships WHERE community_id = ? AND user_id = ?",
    ).bind(COMMUNITY_ID, userId).first<{ referral_code: string | null }>().catch(() => null);
    if (again?.referral_code) return again.referral_code;
  }
  return "";
}

export interface ReferralStats { enabled: boolean; rewardDays: number; code: string;
  joined: number; paying: number; daysEarned: number }
export async function referralStats(userId: string): Promise<ReferralStats> {
  const db = await getDb();
  const [s, code, counts] = await Promise.all([settings(db), referralCodeFor(userId),
    db.prepare(`SELECT COUNT(*) AS joined,
        SUM(CASE WHEN status = 'rewarded' THEN 1 ELSE 0 END) AS paying,
        COALESCE(SUM(CASE WHEN status = 'rewarded' THEN reward_days ELSE 0 END), 0) AS days
      FROM community_referrals WHERE community_id = ? AND referrer_id = ?`)
      .bind(COMMUNITY_ID, userId).first<{ joined: number; paying: number | null; days: number }>()
      .catch(() => null)]);
  return { enabled: s.enabled, rewardDays: s.days, code,
    joined: counts?.joined ?? 0, paying: counts?.paying ?? 0, daysEarned: counts?.days ?? 0 };
}

/** Attribute a brand-new member to a share code. Called only on the
 *  explicit join of someone who was not already a member. */
export async function recordReferral(codeRaw: string, referredId: string): Promise<boolean> {
  const code = normalizeReferralCode(codeRaw);
  if (!code) return false;
  const db = await getDb();
  const s = await settings(db);
  if (!s.enabled) return false;
  const referrer = await db.prepare(
    `SELECT user_id, staff_role FROM community_memberships
     WHERE community_id = ? AND referral_code = ? AND status = 'active'`,
  ).bind(COMMUNITY_ID, code).first<{ user_id: string; staff_role: number }>().catch(() => null);
  if (!referrer || referrer.user_id === referredId) return false; // anti self-referral
  if (referrer.user_id === s.ownerId || isStaffRole(referrer.staff_role)) return false;
  const inserted = await db.prepare(
    `INSERT OR IGNORE INTO community_referrals
       (id, community_id, referrer_id, referred_id, status, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?)`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, referrer.user_id, referredId,
    new Date().toISOString()).run().catch(() => null) as { meta?: { changes?: number } } | null;
  if (!inserted?.meta?.changes) return false; // one count per person, ever
  const { notify } = await import("./notifications");
  await notify(referrer.user_id, "system", "plan",
    `A friend joined through your link — you get ${s.days} days when they first pay for Premium or VIP`,
    `${COMMUNITY_PATH}/profile`, { dedupeKey: `referral-joined:${referredId}` }).catch(() => {});
  return true;
}

/** Pay the reward when the referred member's first paid order confirms.
 *  Atomic claim (pending -> rewarded) makes fulfillment retries safe;
 *  a failed grant reverts to pending so the next retry can pay it. */
export async function rewardReferral(buyerId: string, purchased: TierSlot, orderId: string): Promise<boolean> {
  if (purchased === "standard") return false;
  const db = await getDb();
  const s = await settings(db);
  if (!s.enabled) return false;
  const row = await db.prepare(
    "SELECT id, referrer_id FROM community_referrals WHERE community_id = ? AND referred_id = ? AND status = 'pending'",
  ).bind(COMMUNITY_ID, buyerId).first<{ id: string; referrer_id: string }>().catch(() => null);
  if (!row || row.referrer_id === buyerId) return false;
  const claimed = await db.prepare(
    `UPDATE community_referrals SET status = 'rewarded', order_id = ?, tier = ?,
       reward_days = ?, rewarded_at = ? WHERE id = ? AND status = 'pending'`,
  ).bind(orderId, purchased, s.days, new Date().toISOString(), row.id).run()
    .catch(() => null) as { meta?: { changes?: number } } | null;
  if (!claimed?.meta?.changes) return false;
  try {
    const { grantEntitlement, memberEntitlement } = await import("./tiers");
    const current = await memberEntitlement(row.referrer_id);
    const tier = referralRewardTier(current.tier, purchased);
    await grantEntitlement(row.referrer_id, tier, s.days, "system", "referral",
      { sourceRef: row.id, reason: `referral reward for order ${orderId}` });
    const { notify } = await import("./notifications");
    await notify(row.referrer_id, "system", "plan",
      `Referral reward: ${s.days} days of ${TIER_LABELS[tier]} added — a friend you invited just paid`,
      `${COMMUNITY_PATH}/plans`, { dedupeKey: `referral-reward:${row.id}` }).catch(() => {});
    void import("./email").then((m) => m.notifyMemberMandatory({ userId: row.referrer_id,
      kind: "referral_reward", subject: `You earned ${s.days} days of ${TIER_LABELS[tier]}`,
      body: `A friend who joined through your link just paid for ${TIER_LABELS[purchased]}. ${s.days} days of ${TIER_LABELS[tier]} were added to your plan. Thank you for growing the community.`,
      ctaLabel: "See your plan", ctaPath: `${COMMUNITY_PATH}/plans`,
      dedupeKey: `referral-reward:${row.id}` })).catch(() => {});
    return true;
  } catch {
    await db.prepare(
      "UPDATE community_referrals SET status = 'pending', order_id = NULL, rewarded_at = NULL WHERE id = ?",
    ).bind(row.id).run().catch(() => {});
    return false;
  }
}

/** Refunded first payment must not leave a farmed reward behind. */
export async function revokeReferralForOrder(orderId: string): Promise<void> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT id, referrer_id FROM community_referrals WHERE order_id = ? AND status = 'rewarded'",
  ).bind(orderId).first<{ id: string; referrer_id: string }>().catch(() => null);
  if (!row) return;
  await db.prepare("UPDATE community_referrals SET status = 'revoked' WHERE id = ?").bind(row.id).run().catch(() => {});
  const latest = await db.prepare(
    `SELECT source_ref FROM community_entitlement_grants WHERE community_id = ? AND user_id = ?
     AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
  ).bind(COMMUNITY_ID, row.referrer_id).first<{ source_ref: string | null }>().catch(() => null);
  if (latest?.source_ref === row.id) {
    const { revokeTier } = await import("./tiers");
    await revokeTier(row.referrer_id, "system", { reason: `referral refund order ${orderId}` }).catch(() => {});
  } else {
    await db.prepare(
      "UPDATE community_entitlement_grants SET revoked_at = ? WHERE source = 'referral' AND source_ref = ?",
    ).bind(new Date().toISOString(), row.id).run().catch(() => {});
  }
}
