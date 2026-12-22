// Simple referral: one owner setting (reward days per paying referral)
// + on/off. A member shares their link; when a genuinely new member
// who joined through it first pays for Premium/VIP, the sharer gets
// that many days of the same tier (or their current higher tier, so a
// reward never downgrades anyone), stacking from expiry. No payout,
// no milestones. One referred person counts once, ever; self-referral
// and owner/staff referrers are rejected by the system, not settings.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { canRoleNumber } from "./capability";
import { membershipRoleNumber } from "./identity";
import { TIER_LABELS, tierRank, type TierSlot } from "./rules";
import { getDb } from "./store";
import { normalizeRefCode, REFERRAL_COOKIE_NAME } from "./intent";
import { emailForUser, notifyEvent } from "./email";
import { longDate } from "../../../src/lib/format";

export const REFERRAL_COOKIE = REFERRAL_COOKIE_NAME;
export const normalizeReferralCode = normalizeRefCode;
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
    `SELECT user_id FROM community_memberships
     WHERE community_id = ? AND referral_code = ? AND status = 'active'`,
  ).bind(COMMUNITY_ID, code).first<{ user_id: string }>().catch(() => null);
  if (!referrer || referrer.user_id === referredId) return false; // anti self-referral
  // Staff exclusion by LIVE role (Kontrak D), never the mirror —
  // on BOTH sides: a staff/owner sharer earns nothing, and a
  // staff/owner account arriving through a member's link is team
  // onboarding, not a referred friend who might pay.
  if (referrer.user_id === s.ownerId || referredId === s.ownerId) return false;
  const [referrerRole, referredRole] = await Promise.all([
    membershipRoleNumber(referrer.user_id, db),
    membershipRoleNumber(referredId, db),
  ]);
  if (canRoleNumber(referrerRole, "gate.view")
    || canRoleNumber(referredRole, "gate.view")) return false;
  const inserted = await db.prepare(
    `INSERT OR IGNORE INTO community_referrals
       (id, community_id, referrer_id, referred_id, status, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?)`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, referrer.user_id, referredId,
    new Date().toISOString()).run().catch(() => null) as { meta?: { changes?: number } } | null;
  if (!inserted?.meta?.changes) return false; // one count per person, ever
  const friend = await db.prepare(
    "SELECT display_name FROM community_profiles WHERE user_id = ?",
  ).bind(referredId).first<{ display_name: string }>().catch(() => null);
  const friendName = friend?.display_name?.trim();
  await notifyEvent({
    // The friend is the actor: the bell UI prefixes their name, so
    // the text is a fragment ("A friend" only when unnamed).
    kind: "plan", actorId: referredId,
    recipients: [{ user_id: referrer.user_id, email: "" }],
    text: `${friendName ? "" : "A friend "}joined through your link — you get ${s.days} ${s.days === 1 ? "day" : "days"} of reward access when they first pay for Premium or VIP`,
    href: `${COMMUNITY_PATH}/profile`,
    dedupeKey: `referral-joined:${referredId}`,
  }).catch(() => {});
  return true;
}

/** Attribution is due only for a genuinely new member: no
 *  membership row existed before this auto-join (preStatus null —
 *  active/left/banned/removed rows are people who were already
 *  here) and the join actually landed active. Pure so every
 *  auto-join door applies the identical rule. */
export function referralAttributionDue(input: {
  code?: string | null;
  preStatus: string | null;
  postStatus: string | null;
}): boolean {
  return !!normalizeReferralCode(input.code)
    && input.preStatus === null
    && input.postStatus === "active";
}

/** The auto-join doors' attribution (Stage 5): sign-in IS joining,
 *  so a signed-in friend may become a member on ANY surface
 *  (snapshot, feed/plan API) without ever passing /join. Those
 *  doors hand the 30-day sdq_ref cookie code here with the
 *  pre/post membership status; only a brand-new active member is
 *  recorded, as 'pending' — joining alone never pays a reward.
 *  Best-effort by contract of the callers (catch -> false): a
 *  referral failure must never break joining. */
export async function recordReferralOnAutoJoin(input: {
  code?: string | null;
  userId: string;
  preStatus: string | null;
  postStatus: string | null;
}): Promise<boolean> {
  if (!referralAttributionDue(input)) return false;
  return recordReferral(input.code!, input.userId);
}

/** Pay the reward when the referred member's first paid order confirms.
 *  This is the ONLY reward trigger: attribution/joining grant
 *  nothing; fulfillment of a paid Premium/VIP order (payment-
 *  adapter onPaid) is the single caller.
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
    const grant = await grantEntitlement(row.referrer_id, tier, s.days, "system", "referral",
      { sourceRef: row.id, reason: `referral reward for order ${orderId}` });
    // Exactly ONE email for this event: reward + the access it
    // granted (grantEntitlement stays silent for source "referral").
    const until = grant.grant_expires_at ?? grant.expires_at;
    const accessLine = grant.explanation && grant.explanation !== "Already applied."
      ? ` ${grant.explanation}` : "";
    const untilLine = !accessLine && until
      ? ` This reward access runs until ${longDate(until)}.` : "";
    await notifyEvent({
      kind: "plan", actorId: "system",
      recipients: [{ user_id: row.referrer_id, email: await emailForUser(row.referrer_id).catch(() => "") }],
      text: `Referral reward: ${s.days} ${s.days === 1 ? "day" : "days"} of ${TIER_LABELS[tier]} added${until ? ` until ${longDate(until)}` : ""} — a friend you invited just paid for ${TIER_LABELS[purchased]}`,
      href: `${COMMUNITY_PATH}/plans`,
      email: {
        subject: `You earned ${s.days} ${s.days === 1 ? "day" : "days"} of ${TIER_LABELS[tier]}`,
        body: `A friend who joined through your link just paid for ${TIER_LABELS[purchased]}. You earned ${s.days} ${s.days === 1 ? "day" : "days"} of ${TIER_LABELS[tier]}, and that access has been added to your plan.${accessLine}${untilLine} Thank you for growing the community.`,
        ctaLabel: "See your plan", ctaPath: `${COMMUNITY_PATH}/plans`,
      },
      emailKind: "referral_reward",
      dedupeKey: `referral-reward:${row.id}`,
    }).catch(() => {});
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
  // Remove only the reward grant; replay keeps the referrer's own
  // paid time (revokeTier would reset their whole plan).
  const { refundGrant } = await import("./tiers");
  await refundGrant(row.referrer_id, "referral", row.id, "system").catch(() => {});
}
