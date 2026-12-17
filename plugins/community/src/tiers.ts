// Tier data door. Fixed Skool slots: standard, premium, vip.
// One active plan per member (v17): the membership row holds the plan
// (tier + expiry + optional pending downgrade + price basis); the
// grants table is the ledger/history of purchases and grants.
import { COMMUNITY_ID, formatIdr } from "./constants";
import { canRoleNumber } from "./capability";
import {
  TIER_SLOTS, assertPendingPaidPlanKept, dailyPrice, levelForPoints, offerDailyPrice,
  pendingPaidPlanWarning,
  planTransition, replayPlanGrants, requireExplicitDuration, requireOfferDuration, resolvePlan,
  trialConfigFrom,
  tierRank,
  type OfferRow, type PlanState, type PlanTransition, type ResolvedPlan,
  type TierRow, type TierSlot,
} from "./rules";
import { effectiveTierSql } from "./schema";
import { getDb, logAdmin, type ViewerBundle } from "./store";
import { purgeShared, sharedCached } from "./shared-cache";

/** Owner-change purge for every shared part derived from tiers /
 *  offers (Kontrak B: purge on change + TTL 300s backstop). */
async function purgeTierShared(): Promise<void> {
  await purgeShared(["tiers", "offers", "offers-active", "join-price"])
    .catch(() => {});
}

export async function listTiers(): Promise<TierRow[]> {
  // Viewer-independent (incl. per-tier member_count): shared cache
  // TTL 300s, purged by updateTier/upsertOffer/deleteOffer below.
  return sharedCached("tiers", loadTiers);
}
async function loadTiers(): Promise<TierRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT t.slot, t.benefits, t.benefit_hidden, t.active,
            (SELECT COUNT(*) FROM community_memberships m
              WHERE m.community_id = t.community_id AND m.status='active'
                AND ${effectiveTierSql("m.community_id", "m.user_id")} = t.slot) AS member_count
     FROM community_tiers t WHERE t.community_id = ?`,
    )
    .bind(COMMUNITY_ID)
    .all<TierRow>();
  const bySlot = new Map((rows.results ?? []).map((r) => [r.slot, r]));
  return TIER_SLOTS.map(
    (slot) => bySlot.get(slot) ?? { slot, benefits: "", benefit_hidden: "[]", active: 1, member_count: 0 },
  );
}

export async function updateTier(
  slot: TierSlot,
  // Prices live on community_tier_offers only (D6 dropped the dead
  // per-tier price columns, price_label deleted v35); benefits/active only.
  fields: { benefits?: string; active?: boolean; benefit_hidden?: string[] },
  actor = "admin", reason = "",
): Promise<TierRow[]> {
  if (slot === "standard" && fields.active === false)
    throw new Error("Standard is the free plan — it cannot be turned off.");
  const db = await getDb();
  await listTiers();
  await db
    .prepare(
      `UPDATE community_tiers SET
         benefits = COALESCE(?, benefits),
         benefit_hidden = COALESCE(?, benefit_hidden),
         active = COALESCE(?, active)
       WHERE community_id = ? AND slot = ?`,
    )
    .bind(
      fields.benefits ?? null,
      fields.benefit_hidden === undefined ? null : JSON.stringify(fields.benefit_hidden),
      fields.active === undefined ? null : fields.active ? 1 : 0,
      COMMUNITY_ID,
      slot,
    )
    .run();
  await logAdmin(actor, "tier.update", slot, JSON.stringify({
    benefits: fields.benefits,
    active: fields.active, benefit_hidden: fields.benefit_hidden,
  }).slice(0, 500), reason);
  await purgeTierShared();
  return listTiers();
}

export async function listOffers(activeOnly = false): Promise<OfferRow[]> {
  return sharedCached(activeOnly ? "offers-active" : "offers",
    () => loadOffers(activeOnly));
}
async function loadOffers(activeOnly = false): Promise<OfferRow[]> {
  const db = await getDb();
  const r = await db.prepare(
    `SELECT id,tier,duration_days,price_idr,active,sort_order FROM community_tier_offers
     WHERE community_id=? ${activeOnly ? "AND active=1" : ""}
     ORDER BY tier,sort_order,duration_days`,
  ).bind(COMMUNITY_ID).all<OfferRow>();
  // Non-standard durations were deactivated by the v17 migration and
  // can never be (re)created; hide any stragglers from sale lists.
  return (r.results ?? []).filter((o) => !activeOnly
    || o.duration_days === 30 || o.duration_days === 365 || o.duration_days === null);
}

/** Owner pricing: one price per tier per period (30/365/lifetime).
 *  Upserting a period replaces that period's offer for the tier. */
export async function upsertOffer(
  o: { id?: string; tier: TierSlot; duration_days: number | null; price_idr: number; active?: boolean },
  actor = "admin", reason = "",
) {
  if (o.tier === "standard") throw new Error("Standard is free — no offer needed.");
  if (!Number.isInteger(o.price_idr) || o.price_idr <= 0) throw new Error("Offer price must be above Rp0 — deactivate the offer instead.");
  const duration = requireOfferDuration(o.duration_days);
  const db = await getDb();
  const id = o.id || `${COMMUNITY_ID}:${o.tier}:${duration ?? "lifetime"}`;
  // One active offer per tier+period: retire duplicates of the period.
  await db.prepare(
    `UPDATE community_tier_offers SET active = 0
     WHERE community_id = ? AND tier = ? AND id <> ?
       AND ((duration_days IS NULL AND ? IS NULL) OR duration_days = ?)`,
  ).bind(COMMUNITY_ID, o.tier, id, duration, duration).run();
  await db.prepare(
    `INSERT INTO community_tier_offers (id,community_id,tier,duration_days,price_idr,active)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET tier=excluded.tier,duration_days=excluded.duration_days,
       price_idr=excluded.price_idr,active=excluded.active`,
  ).bind(id, COMMUNITY_ID, o.tier, duration, o.price_idr, o.active === false ? 0 : 1).run();
  await logAdmin(actor, "offer.upsert", id, `${o.tier} ${o.duration_days ?? "lifetime"} ${formatIdr(o.price_idr)}`, reason);
  await purgeTierShared();
  return listOffers();
}
export async function deleteOffer(id: string, actor = "admin", reason = "") {
  const db = await getDb();
  await db.prepare("UPDATE community_tier_offers SET active=0 WHERE community_id=? AND id=?")
    .bind(COMMUNITY_ID, id).run();
  await logAdmin(actor, "offer.deactivate", id, "", reason);
  await purgeTierShared();
  return listOffers();
}

// ---------- One active plan ----------
interface PlanRow extends PlanState {
  status: string;
  points_total?: number;
}
const PLAN_SELECT = `SELECT status, tier, tier_expires_at AS expires_at,
  pending_tier, pending_duration_days, pending_starts_at, pending_price_idr,
  plan_price_idr AS price_idr, plan_duration_days AS duration_days, points_total
  FROM community_memberships WHERE community_id = ? AND user_id = ?`;

async function loadPlanRow(userId: string): Promise<PlanRow | null> {
  const db = await getDb();
  return db.prepare(PLAN_SELECT).bind(COMMUNITY_ID, userId).first<PlanRow>();
}

async function writePlan(userId: string, plan: ResolvedPlan | PlanTransition): Promise<void> {
  const db = await getDb();
  await db.prepare(
    `UPDATE community_memberships SET tier = ?, tier_expires_at = ?,
       pending_tier = ?, pending_duration_days = ?, pending_starts_at = ?,
       pending_price_idr = ?, plan_price_idr = ?, plan_duration_days = ?
     WHERE community_id = ? AND user_id = ?`,
  ).bind(plan.tier, plan.expires_at, plan.pending_tier, plan.pending_duration_days,
    plan.pending_starts_at, plan.pending_price_idr, plan.price_idr, plan.duration_days,
    COMMUNITY_ID, userId).run();
}

/** Resolve + materialize lazy transitions (pending due, grace end).
 *  `preloaded` is the viewer-bundle plan row (Kontrak B): same
 *  resolve + materialize-write semantics, no duplicate load. */
export async function materializePlan(
  userId: string, now = new Date(),
  preloaded?: ViewerBundle["plan"] | null,
): Promise<{ plan: ResolvedPlan; active: boolean; points: number }> {
  const row: PlanRow | null = preloaded
    ? { ...preloaded, status: preloaded.status ?? "",
        tier: preloaded.tier ?? "standard" }
    : await loadPlanRow(userId);
  if (!row || row.status !== "active")
    return { plan: resolvePlan({ tier: "standard", expires_at: null }, now), active: false, points: 0 };
  const plan = resolvePlan(row, now);
  const changed = plan.tier !== row.tier || plan.expires_at !== (row.tier === "standard" ? null : row.expires_at)
    || plan.pending_tier !== (row.pending_tier ?? null)
    || plan.pending_starts_at !== (row.pending_starts_at ?? null);
  if (changed && !plan.read_only) {
    await writePlan(userId, plan);
    if (plan.tier !== row.tier)
      void import("./email").then((m) => m.notifyMemberMandatory({ userId, kind: "plan_transition",
        subject: `Your plan is now ${plan.tier}`,
        body: plan.tier === "standard"
          ? "Your paid plan and grace period ended. You are back on Standard — renew anytime from Plans."
          : `Your scheduled ${plan.tier} plan has started.` })).catch(() => {});
  }
  // During grace the stored row keeps the expired plan (that is how
  // grace is derived); it flips to Standard/pending when grace ends
  // or a pending plan comes due.
  return { plan, active: true, points: row.points_total ?? 0 };
}

/** Cron sweep: materialize due pending plans + ended grace periods. */
export async function sweepPlanTransitions(now = new Date()): Promise<number> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT user_id FROM community_memberships
     WHERE community_id = ? AND status = 'active'
       AND ((pending_tier IS NOT NULL AND pending_starts_at IS NOT NULL AND pending_starts_at <= ?)
         OR (tier IN ('premium','vip') AND tier_expires_at IS NOT NULL
             AND tier_expires_at <= ?))
     LIMIT 500`,
  ).bind(COMMUNITY_ID, now.toISOString(),
    new Date(now.getTime() - 3 * 86400000).toISOString()).all<{ user_id: string }>();
  let n = 0;
  for (const r of rows.results ?? []) { await materializePlan(r.user_id, now); n++; }
  return n;
}

export interface GrantResult extends ResolvedPlan {
  /** Expiry of the ledger grant just recorded (null = lifetime). */
  grant_expires_at: string | null;
  /** True when sourceRef already had a grant (idempotent retry). */
  duplicate: boolean;
  action: PlanTransition["action"];
  credit_days: number;
  explanation: string;
}

/**
 * THE one grant door. Every path that gives paid access — payment
 * fulfillment, invite redeem, admin assign, bulk tier, trial — goes
 * through here and applies the one-plan transition (extend / upgrade
 * with credit / scheduled downgrade) plus a ledger row. sourceRef
 * (e.g. payment order id) makes retries idempotent.
 */
export async function grantEntitlement(
  userId: string, slot: TierSlot, durationDays: number | null,
  actor = "admin", source = "admin",
  opts: {
    sourceRef?: string | null; log?: boolean; now?: Date;
    price_idr?: number | null; mode?: "scheduled" | "immediate"; reason?: string;
    /** Explicit confirmation to discard a scheduled paid plan
     *  (P0-A). Default: such a grant is rejected, never silent. */
    replace_pending?: boolean;
    /** Checkout-promised transition, applied verbatim when the plan
     *  it was quoted against is still current (adapter checks). */
    snapshot?: PlanTransition;
  } = {},
): Promise<GrantResult> {
  const duration = requireExplicitDuration(durationDays);
  if (tierRank(slot) === 0) throw new Error("Standard is free — no grant needed.");
  const db = await getDb();
  const now = opts.now ?? new Date();
  const { plan: current, active } = await materializePlan(userId, now);
  if (!active) throw new Error("That member is not active.");
  if (opts.sourceRef) {
    const existing = await db.prepare(
      `SELECT expires_at FROM community_entitlement_grants
        WHERE community_id = ? AND user_id = ? AND source = ? AND source_ref = ?`,
    ).bind(COMMUNITY_ID, userId, source, opts.sourceRef).first<{ expires_at: string | null }>();
    if (existing)
      return { ...current, grant_expires_at: existing.expires_at, duplicate: true,
        action: "noop", credit_days: 0, explanation: "Already applied." };
  }
  const offers = await listOffers(true).catch(() => [] as OfferRow[]);
  // A checkout snapshot bypasses planTransition, so guard it against
  // the live plan explicitly: a scheduled paid plan added since
  // checkout is preserved (shifted on extend) or fulfillment is
  // rejected for admin handling — never silently overwritten.
  const transition = opts.snapshot
    ? assertPendingPaidPlanKept(current, opts.snapshot,
        { replace_pending: opts.replace_pending, now })
    : planTransition(current, {
        tier: slot, duration_days: duration, price_idr: opts.price_idr ?? null,
        mode: opts.mode, replace_pending: opts.replace_pending,
        old_daily_price: dailyPrice(current.price_idr, current.duration_days)
          ?? offerDailyPrice(offers, current.tier),
        new_daily_price: dailyPrice(opts.price_idr, duration)
          ?? offerDailyPrice(offers, slot),
      }, now);
  const grantExpiry = transition.action === "downgrade-scheduled"
    ? (transition.pending_duration_days === null || !transition.pending_starts_at ? null
      : new Date(new Date(transition.pending_starts_at).getTime()
        + transition.pending_duration_days * 86400000).toISOString())
    : transition.expires_at;
  let duplicate = false;
  if (transition.action !== "noop") {
    const inserted = await db.prepare(
      `INSERT OR IGNORE INTO community_entitlement_grants
         (id, community_id, user_id, tier, duration_days, expires_at, source, source_ref, actor, created_at, amount_idr, credit_days)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), COMMUNITY_ID, userId, slot, duration, grantExpiry,
      source, opts.sourceRef ?? null, actor, now.toISOString(),
      opts.price_idr ?? null, transition.credit_days).run() as { meta?: { changes?: number } };
    duplicate = !(inserted.meta?.changes ?? 0);
    if (!duplicate) await writePlan(userId, transition);
  }
  const plan = duplicate ? current : resolvePlan(transition, now);
  if (!duplicate && source !== "payment")
    void import("./email").then((m) => m.notifyMemberMandatory({ userId, kind: "access_granted",
      subject: `Your ${slot} access was updated`,
      body: `${transition.explanation}${grantExpiry ? ` Until ${grantExpiry.slice(0, 10)}.` : ""}` })).catch(() => {});
  if (!duplicate && opts.log !== false)
    await logAdmin(actor, `member.plan.${transition.action}`,
      `${userId} ${slot} ${duration === null ? "lifetime" : `${duration}d`} via ${source}: ${transition.explanation}`,
      opts.reason ?? "");
  return { ...plan, grant_expires_at: grantExpiry, duplicate,
    action: transition.action, credit_days: transition.credit_days,
    explanation: transition.explanation };
}

/** Admin assign — one honest semantics (P0-B). Paid slot needs an
 *  explicit duration; a lower slot is a scheduled downgrade by
 *  default (mode immediate = forfeit now, still rejected if it
 *  would drop a scheduled paid plan). Standard is scheduled at the
 *  current plan's expiry by default, keeping paid access until
 *  then; only an explicit mode "immediate" ends paid access now
 *  (including any scheduled paid plan). UI labels must say exactly
 *  this. */
export async function assignTier(
  userId: string, slot: TierSlot, durationDays: number | null, actor = "admin",
  mode: "scheduled" | "immediate" = "scheduled", reason = "",
  opts: { replace_pending?: boolean } = {},
): Promise<TierRow[]> {
  if (slot === "standard") {
    if (mode === "scheduled") await scheduleDowngrade(userId, "standard", actor, "scheduled", reason);
    else await revokeTier(userId, actor, { reason, replace_pending: true });
    return listTiers();
  }
  await grantEntitlement(userId, slot, requireExplicitDuration(durationDays), actor, "assign",
    { mode, reason, replace_pending: opts.replace_pending });
  return listTiers();
}

/** Free downgrade to Standard: scheduled at expiry by default, or
 *  immediate with explicit forfeit. Paid downgrades go through
 *  checkout/grantEntitlement so the pending plan is paid for. */
export async function scheduleDowngrade(
  userId: string, slot: TierSlot = "standard", actor = "member",
  mode: "scheduled" | "immediate" = "scheduled", reason = "",
): Promise<ResolvedPlan> {
  if (slot !== "standard") throw new Error("Paid downgrades go through checkout.");
  const { plan: current, active } = await materializePlan(userId);
  if (!active) throw new Error("That member is not active.");
  const transition = planTransition(current, { tier: "standard", duration_days: null, mode });
  await writePlan(userId, transition);
  await logAdmin(actor, `member.plan.${transition.action}`, `${userId}: ${transition.explanation}`, reason);
  void import("./email").then((m) => m.notifyMemberMandatory({ userId, kind: "downgrade_scheduled",
    subject: "Your plan change is scheduled", body: transition.explanation })).catch(() => {});
  return resolvePlan(transition);
}

export async function cancelPendingPlan(userId: string, actor = "member"): Promise<ResolvedPlan> {
  const { plan, active } = await materializePlan(userId);
  if (!active) throw new Error("That member is not active.");
  const cleared = { ...plan, pending_tier: null, pending_duration_days: null,
    pending_starts_at: null, pending_price_idr: null };
  await writePlan(userId, cleared);
  await logAdmin(actor, "member.plan.pending-cancelled", userId);
  void import("./email").then((m) => m.notifyMemberMandatory({ userId, kind: "pending_cancelled",
    subject: "Scheduled plan change cancelled", body: "Your scheduled plan change was cancelled. Your current plan continues." })).catch(() => {});
  return cleared;
}

/** Explicit reset to Standard: revoke ledger grants + clear the plan
 *  (refund/admin path). History rows stay, marked revoked. A
 *  scheduled paid plan blocks the reset unless the caller explicitly
 *  confirms discarding it (replace_pending; assign-Standard-
 *  immediate passes it, bulk/revoke buttons do not) — P0-A. */
export async function revokeTier(userId: string, actor = "admin",
  opts: { log?: boolean; reason?: string; replace_pending?: boolean } = {}) {
  if (!opts.replace_pending) {
    const { plan } = await materializePlan(userId);
    const warning = pendingPaidPlanWarning(plan);
    if (warning)
      throw new Error(`${warning} Revoking would remove it, so nothing was changed. `
        + "Cancel the scheduled plan first, or assign Standard immediately to end all paid access now.");
  }
  const db = await getDb();
  await db.prepare(
    "UPDATE community_entitlement_grants SET revoked_at = ? WHERE community_id = ? AND user_id = ? AND revoked_at IS NULL",
  ).bind(new Date().toISOString(), COMMUNITY_ID, userId).run();
  await db.prepare(
    `UPDATE community_memberships SET tier = 'standard', tier_expires_at = NULL,
       pending_tier = NULL, pending_duration_days = NULL, pending_starts_at = NULL,
       pending_price_idr = NULL, plan_price_idr = NULL, plan_duration_days = NULL
     WHERE community_id = ? AND user_id = ?`,
  ).bind(COMMUNITY_ID, userId).run();
  if (opts.log !== false) await logAdmin(actor, "member.plan.revoke", userId, "", opts.reason ?? "");
  if (!String(opts.reason ?? "").startsWith("refund"))
    void import("./email").then((m) => m.notifyMemberMandatory({ userId, kind: "access_revoked",
      subject: "Your paid access was removed",
      body: `Your plan was reset to Standard.${opts.reason ? ` Reason: ${opts.reason}` : ""}` })).catch(() => {});
  return listTiers();
}

/** Refund one grant (payment order): mark only that ledger row
 *  revoked, then rebuild the plan by replaying the surviving grants.
 *  Earlier paid time / trial / referral / later purchases survive;
 *  the refunded order's time does not. Idempotent: refunding an
 *  already-revoked grant replays the same surviving set. */
export async function refundGrant(
  userId: string, source: string, sourceRef: string, actor = "admin",
): Promise<ResolvedPlan> {
  const db = await getDb();
  await db.prepare(
    `UPDATE community_entitlement_grants SET revoked_at = ?
      WHERE community_id = ? AND user_id = ? AND source = ? AND source_ref = ?
        AND revoked_at IS NULL`,
  ).bind(new Date().toISOString(), COMMUNITY_ID, userId, source, sourceRef).run();
  const rows = await db.prepare(
    `SELECT tier, duration_days, amount_idr, created_at, revoked_at
       FROM community_entitlement_grants
      WHERE community_id = ? AND user_id = ? ORDER BY created_at ASC`,
  ).bind(COMMUNITY_ID, userId).all<any>();
  const offers = await listOffers(true).catch(() => [] as OfferRow[]);
  const plan = replayPlanGrants(rows.results ?? [], offers);
  await writePlan(userId, plan);
  await logAdmin(actor, "member.plan.refund-replay",
    `${userId} refund ${source}:${sourceRef} -> ${plan.tier}`
    + `${plan.expires_at ? ` until ${plan.expires_at.slice(0, 10)}` : ""}`
    + `${plan.pending_tier ? ` then ${plan.pending_tier}` : ""}`);
  return plan;
}

export async function trialClaimed(userId: string) {
  const db = await getDb();
  return !!(await db.prepare("SELECT 1 AS x FROM community_trial_claims WHERE user_id = ?").bind(userId).first());
}

export async function trialSettings(): Promise<{enabled:boolean;tier:TierSlot;days:number}> {
  const db = await getDb();
  const row = await db.prepare("SELECT trial_enabled, trial_tier, trial_days FROM community WHERE id = ?")
    .bind(COMMUNITY_ID).first<{trial_enabled:number;trial_tier:string;trial_days:number}>().catch(()=>null);
  return trialConfigFrom(row ?? {}, await listTiers());
}
/** Trial: owner-configured tier/days (default Premium 7), once. */
export async function claimTrial(userId: string) {
  const cfg = await trialSettings();
  if (!cfg.enabled) throw new Error("Trial is not available");
  const slot = cfg.tier, days = cfg.days;
  const { plan, active } = await materializePlan(userId);
  if (!active || plan.tier !== "standard" || plan.pending_tier)
    throw new Error("Trial is for Standard members");
  const db = await getDb();
  const r: any = await db.prepare(
    "INSERT OR IGNORE INTO community_trial_claims (user_id, tier, claimed_at) VALUES (?, ?, ?)",
  ).bind(userId, slot, new Date().toISOString()).run();
  if (!(r?.meta?.changes ?? r?.changes)) throw new Error("Trial already used");
  try {
    const grant = await grantEntitlement(userId, slot, days, "trial", "trial", { sourceRef: `trial:${userId}` });
    return grant.grant_expires_at;
  } catch (e) {
    await db.prepare("DELETE FROM community_trial_claims WHERE user_id = ?").bind(userId).run();
    throw e;
  }
}

/** The member's one active plan (pending + grace included). */
export async function memberEntitlement(
  userId: string,
  preloaded?: ViewerBundle["plan"] | null,
): Promise<ResolvedPlan & { active: boolean }> {
  const { plan, active } = await materializePlan(userId, new Date(), preloaded);
  return { ...plan, active };
}

export async function memberTier(userId: string): Promise<TierSlot> {
  return (await memberEntitlement(userId)).tier;
}

/** Grace read-only write guard: post/comment/submit/RSVP/progress.
 *  Stage D: callers that already loaded a GateContext pass it in —
 *  gateContext materializes the same plan, so re-loading it here was
 *  a duplicate round-trip per mutation. Only valid alongside an
 *  active-membership assert (gateContext reports read_only=false
 *  for non-members, whom assertActiveMember already rejected). */
export async function assertPlanCanWrite(
  userId: string, role = 0, ctx?: Pick<GateContext, "read_only"> | null,
): Promise<void> {
  if (canRoleNumber(role, "gate.view")) return;
  if (ctx) {
    if (ctx.read_only)
      throw new Error("Your plan is in its 3-day grace period (read-only). Renew to post, comment, or submit again.");
    return;
  }
  const { plan } = await materializePlan(userId);
  if (plan.read_only)
    throw new Error("Your plan is in its 3-day grace period (read-only). Renew to post, comment, or submit again.");
}

export async function setOverride(
  userId: string,
  resourceType: string,
  resourceId: string,
  grant: boolean,
  actor = "admin",
  reason = "",
): Promise<TierRow[]> {
  const db = await getDb();
  if (grant) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO community_overrides
           (community_id, user_id, resource_type, resource_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(COMMUNITY_ID, userId, resourceType, resourceId, new Date().toISOString())
      .run();
  } else {
    await db
      .prepare(
        "DELETE FROM community_overrides WHERE user_id = ? AND resource_type = ? AND resource_id = ?",
      )
      .bind(userId, resourceType, resourceId)
      .run();
  }
  await logAdmin(actor, grant ? "member.override-grant" : "member.override-revoke", `${userId} ${resourceType}:${resourceId}`, "", reason);
  void import("./email").then((m) => m.notifyMemberMandatory({ userId, kind: grant ? "override_granted" : "override_revoked",
    subject: grant ? "Extra access granted" : "Extra access removed",
    body: grant ? "An admin granted you access to a specific resource." : "An admin removed your access to a specific resource." })).catch(() => {});
  return listTiers();
}

// Batch: all override resource ids of one type for a user.
export async function overrideIds(userId: string, resourceType: string): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db
    .prepare("SELECT resource_id FROM community_overrides WHERE user_id = ? AND resource_type = ?")
    .bind(userId, resourceType)
    .all<{ resource_id: string }>();
  return new Set((rows.results ?? []).map((r) => r.resource_id));
}

// Gate actor context: one-plan state (materialized) + points + overrides.
export interface GateContext {
  activeMember: boolean; tier: TierSlot; tier_expires_at: string | null;
  points: number; level: number;
  overrides: Set<string>; // "type:id"
  read_only: boolean;
  pending_tier: TierSlot | null;
  pending_starts_at: string | null;
}
export async function gateContext(
  userId: string | null,
  opts: { overrides?: boolean; bundle?: ViewerBundle | null } = {},
): Promise<GateContext> {
  const empty: GateContext = { activeMember: false, tier: "standard", tier_expires_at: null,
    points: 0, level: 1, overrides: new Set(), read_only: false,
    pending_tier: null, pending_starts_at: null };
  if (!userId) return empty;
  const db = await getDb();
  const [{ plan, active, points }, ov] = await Promise.all([
    materializePlan(userId, new Date(), opts.bundle?.plan),
    // Feed/search/layout never consume overrides; skip that query there.
    opts.overrides === false
      ? Promise.resolve({ results: [] as { resource_type: string; resource_id: string }[] })
      : db.prepare("SELECT resource_type, resource_id FROM community_overrides WHERE user_id = ?")
          .bind(userId).all<{ resource_type: string; resource_id: string }>(),
  ]);
  if (!active) return empty;
  return {
    activeMember: true,
    tier: plan.tier,
    tier_expires_at: plan.expires_at,
    points, level: levelForPoints(points),
    overrides: new Set((ov.results ?? []).map((r) => `${r.resource_type}:${r.resource_id}`)),
    read_only: plan.read_only,
    pending_tier: plan.pending_tier,
    pending_starts_at: plan.pending_starts_at,
  };
}
