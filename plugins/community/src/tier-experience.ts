// Stage 4 tier experience (pure, no I/O): daily post quota per tier,
// moderation-queue priority per tier, event participant capacity.
// Henry's calls: quota + priority are real tier benefits; a points
// multiplier is deliberately NOT built (fair, not pay-to-win).
// 0 / null everywhere means unlimited, so existing communities and
// events behave exactly as before until the owner sets a limit.

import { TIER_SLOTS, tierRank, type TierSlot } from "./constants";

export type TierSlotLike = TierSlot;

export interface TierQuotas {
  quota_standard?: number | null;
  quota_premium?: number | null;
  quota_vip?: number | null;
}

const clean = (v: number | null | undefined): number =>
  Number.isFinite(v) && (v as number) > 0 ? Math.floor(v as number) : 0;

/** Daily post quota for a tier. 0 = unlimited. Unknown tier = standard. */
export function quotaForTier(tier: string, quotas: TierQuotas): number {
  if (tier === "vip") return clean(quotas.quota_vip);
  if (tier === "premium") return clean(quotas.quota_premium);
  return clean(quotas.quota_standard);
}

export function anyQuotaSet(quotas: TierQuotas): boolean {
  return clean(quotas.quota_standard) > 0
    || clean(quotas.quota_premium) > 0
    || clean(quotas.quota_vip) > 0;
}

/** Moderation review priority: VIP first, then Premium, then Standard.
 *  Higher sorts earlier; ties fall back to waiting-since (oldest first). */
export function priorityRank(tier: string): number {
  return tierRank(tier);
}

/** SQL twin of priorityRank over an effective-tier expression, so the
 *  queue ORDER BY and this module can never disagree. */
export function priorityRankSql(tierExpr: string): string {
  const whens = [...TIER_SLOTS].reverse()
    .filter((slot) => tierRank(slot) > 0)
    .map((slot) => `WHEN '${slot}' THEN ${tierRank(slot)}`).join(" ");
  return `CASE ${tierExpr} ${whens} ELSE 0 END`;
}

/** Event capacity: null/0 = unlimited seats. Full when going >= capacity. */
export function eventFull(capacity: number | null | undefined, going: number): boolean {
  const cap = clean(capacity);
  return cap > 0 && going >= cap;
}

/** Seats left, or null when unlimited. Never negative. */
export function spotsLeft(capacity: number | null | undefined, going: number): number | null {
  const cap = clean(capacity);
  return cap > 0 ? Math.max(0, cap - going) : null;
}

/** [start, end) UTC ISO bounds of the Asia/Makassar calendar day that
 *  contains `now`. Makassar is UTC+8 year-round (no DST), so the day
 *  boundary is a fixed offset — no tz database needed. */
export function makassarDayBounds(now: Date = new Date()): { start: string; end: string } {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Makassar", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
  const startMs = Date.parse(`${day}T00:00:00+08:00`);
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + 86400000).toISOString(),
  };
}

/** Honest Plans lines derived from the real quota/priority config —
 *  never hand-written. Quota lines appear only once the owner sets a
 *  limit on some tier (an unlimited tier then says so, because that is
 *  a real difference); priority lines are always true for paid tiers. */
export function tierExperienceBenefits(
  quotas: TierQuotas,
): Record<TierSlotLike, string[]> {
  const quotaLine = (tier: TierSlotLike): string[] => {
    if (!anyQuotaSet(quotas)) return [];
    const q = quotaForTier(tier, quotas);
    return [q > 0 ? `Up to ${q} post${q === 1 ? "" : "s"} per day` : "Unlimited posts per day"];
  };
  return {
    standard: quotaLine("standard"),
    premium: [
      ...quotaLine("premium"),
      "Priority review — your held posts and comments are reviewed ahead of Standard",
    ],
    vip: [
      ...quotaLine("vip"),
      "Top priority review — your held posts and comments are reviewed first",
    ],
  };
}
