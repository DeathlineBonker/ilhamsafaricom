// Tier data door. Fixed Skool slots: standard, premium, vip.
// One active plan per member (v17): the membership row holds the plan
// (tier + expiry + optional pending downgrade + price basis); the
// grants table is the ledger/history of purchases and grants.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { formatIdr, longDate } from "../../../src/lib/format";
import { canRoleNumber } from "./capability";
import {
  TIER_LABELS, TIER_SLOTS, assertPendingPaidPlanKept, dailyPrice, levelForPoints, offerDailyPrice,
  parseRecapCadence, pendingPaidPlanWarning,
  planTransition, replayPlanGrants, requireExplicitDuration, requireOfferDuration, resolvePlan,
  tierRank,
  type OfferRow, type PlanAction, type PlanState, type PlanTransition, type ResolvedPlan,
  type TierRow, type TierSlot,
} from "./rules";
import { effectiveTierSql } from "./schema";
import { getDb, getLevelConfig, logAdmin, type ViewerBundle } from "./store";
import { purgeShared, sharedCached } from "./shared-cache";
import { emailForUser, notifyEvent } from "./email";

/** Owner-change purge for every shared part derived from tiers /
 *  offers (Kontrak B: purge on change + TTL 300s backstop). */
async function purgeTierShared(): Promise<void> {
  await purgeShared(["tiers", "offers", "offers-active", "join-price", "plan-benefits"])
    .catch(() => {});
}

/** Bell + mandatory email for a plan change (one door). Caller
 *  supplies the stable dedupeKey for the event. */
async function notifyPlan(
  actor: string, userId: string, emailKind: string,
  subject: string, body: string, dedupeKey: string,
): Promise<void> {
  await notifyEvent({
    kind: "plan", actorId: actor === userId ? "system" : actor,
    recipients: [{ user_id: userId, email: await emailForUser(userId).catch(() => "") }],
    text: subject, href: `${COMMUNITY_PATH}/plans`,
    email: { subject, body, ctaLabel: "See plans", ctaPath: `${COMMUNITY_PATH}/plans` },
    emailKind, dedupeKey,
  }).catch(() => {});
}
const dayKey = () => new Date().toISOString().slice(0, 10);

export async function listTiers(): Promise<TierRow[]> {
  // Viewer-independent (incl. per-tier member_count): shared cache
  // TTL 300s, purged by updateTier/upsertOffer/deleteOffer below.
  return sharedCached("tiers", loadTiers);
}
async function loadTiers(): Promise<TierRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT t.slot, t.benefits, t.benefit_hidden, t.active, t.recap_cadence,
            (SELECT COUNT(*) FROM community_memberships m
              WHERE m.community_id = t.community_id AND m.status='active'
                AND ${effectiveTierSql("m.community_id", "m.user_id")} = t.slot) AS member_count
     FROM community_tiers t WHERE t.community_id = ?`,
    )
    .bind(COMMUNITY_ID)
    .all<TierRow>();
  const bySlot = new Map((rows.results ?? []).map((r) => [r.slot, r]));
  return TIER_SLOTS.map(
    (slot) => bySlot.get(slot) ?? { slot, benefits: "", benefit_hidden: "[]", active: 1, member_count: 0, recap_cadence: "none" as const },
  );
}

export async function updateTier(
  slot: TierSlot,
  // Prices live on community_tier_offers only (D6 dropped the dead
  // per-tier price columns, price_label deleted v35); benefits/active only.
  fields: { benefits?: string; active?: boolean; benefit_hidden?: string[]; recap_cadence?: string },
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
         recap_cadence = COALESCE(?, recap_cadence),
         active = COALESCE(?, active)
       WHERE community_id = ? AND slot = ?`,
    )
    .bind(
      fields.benefits ?? null,
      fields.benefit_hidden === undefined ? null : JSON.stringify(fields.benefit_hidden),
      fields.recap_cadence === undefined ? null : parseRecapCadence(fields.recap_cadence),
      fields.active === undefined ? null : fields.active ? 1 : 0,
      COMMUNITY_ID,
      slot,
    )
    .run();
  await logAdmin(actor, "tier.update", slot, JSON.stringify({
    benefits: fields.benefits,
    active: fields.active, benefit_hidden: fields.benefit_hidden,
    recap_cadence: fields.recap_cadence,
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

function planStatement(
  db: Awaited<ReturnType<typeof getDb>>, userId: string,
  plan: ResolvedPlan | PlanTransition, guardGrantId?: string,
) {
  return db.prepare(
    `UPDATE community_memberships SET tier = ?, tier_expires_at = ?,
       pending_tier = ?, pending_duration_days = ?, pending_starts_at = ?,
       pending_price_idr = ?, plan_price_idr = ?, plan_duration_days = ?
     WHERE community_id = ? AND user_id = ?`
    // Grant guard: the plan moves only when THIS grant row landed
    // in the same batch — a duplicate/race loser writes nothing.
    + (guardGrantId
      ? " AND EXISTS (SELECT 1 FROM community_entitlement_grants WHERE id = ?)"
      : ""),
  ).bind(plan.tier, plan.expires_at, plan.pending_tier, plan.pending_duration_days,
    plan.pending_starts_at, plan.pending_price_idr, plan.price_idr, plan.duration_days,
    COMMUNITY_ID, userId, ...(guardGrantId ? [guardGrantId] : []));
}
async function writePlan(userId: string, plan: ResolvedPlan | PlanTransition): Promise<void> {
  const db = await getDb();
  await planStatement(db, userId, plan).run();
}

/** Fase 3: one append-only entitlement event ledger (v58). Every
 *  plan mutation — grant, schedule, cancel, refund, revoke — lands
 *  one event with actor + reason in the SAME D1 batch as the plan
 *  write, so ledger and plan can never split (crash = both or
 *  neither; retry is honest, never a false "already applied"). */
type LedgerKind = "grant" | "schedule" | "cancel" | "refund" | "revoke";
function eventStatement(
  db: Awaited<ReturnType<typeof getDb>>, userId: string, kind: LedgerKind,
  fields: {
    tier?: string | null; duration_days?: number | null;
    amount_idr?: number | null; credit_days?: number | null;
    action?: string | null; source?: string; source_ref?: string | null;
    grant_id?: string | null; actor: string; reason?: string;
    detail?: string; created_at?: string; guardGrantId?: string;
  },
) {
  const cols = `(id, community_id, user_id, kind, tier, duration_days,
    amount_idr, credit_days, action, source, source_ref, grant_id,
    actor, reason, detail, created_at)`;
  const values = [crypto.randomUUID(), COMMUNITY_ID, userId, kind,
    fields.tier ?? null, fields.duration_days ?? null,
    fields.amount_idr ?? null, fields.credit_days ?? null,
    fields.action ?? null, fields.source ?? "", fields.source_ref ?? null,
    fields.grant_id ?? null, fields.actor, (fields.reason ?? "").slice(0, 500),
    (fields.detail ?? "").slice(0, 500),
    fields.created_at ?? new Date().toISOString()];
  return fields.guardGrantId
    ? db.prepare(
        `INSERT OR IGNORE INTO community_entitlement_events ${cols}
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM community_entitlement_grants WHERE id = ?)`,
      ).bind(...values, fields.guardGrantId)
    : db.prepare(
        `INSERT OR IGNORE INTO community_entitlement_events ${cols}
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(...values);
}
/** D1 batch = one transaction. Sequential fallback only for test
 *  shims without batch(); guarded statements keep it crash-safe. */
async function runAtomic(
  db: Awaited<ReturnType<typeof getDb>>, statements: ReturnType<typeof planStatement>[],
): Promise<{ meta?: { changes?: number } }[]> {
  if (typeof db.batch === "function")
    return db.batch(statements) as Promise<{ meta?: { changes?: number } }[]>;
  const out = [];
  for (const st of statements) out.push(await st.run() as { meta?: { changes?: number } });
  return out;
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
      await notifyPlan("system", userId, "plan_transition",
        `Your plan is now ${TIER_LABELS[plan.tier]}`,
        plan.tier === "standard"
          ? `Your ${TIER_LABELS[row.tier as TierSlot]} plan and its grace period ended. You are back on Standard — renew anytime from Plans.`
          : `Your scheduled ${TIER_LABELS[plan.tier]} plan has started${plan.expires_at ? ` and runs until ${longDate(plan.expires_at)}` : " with lifetime access"}.`,
        `plan-transition:${userId}:${plan.tier}:${plan.expires_at ?? row.expires_at ?? ""}`);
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
 * fulfillment, invite redeem, admin assign, bulk tier — goes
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
    // Atomic: grant row + ledger event + plan move in one batch.
    // Event/plan are guarded on this grant id, so a duplicate
    // source_ref (race/retry) changes nothing at all.
    const grantId = crypto.randomUUID();
    const [inserted] = await runAtomic(db, [
      db.prepare(
        `INSERT OR IGNORE INTO community_entitlement_grants
           (id, community_id, user_id, tier, duration_days, expires_at, source, source_ref, actor, created_at, amount_idr, credit_days)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(grantId, COMMUNITY_ID, userId, slot, duration, grantExpiry,
        source, opts.sourceRef ?? null, actor, now.toISOString(),
        opts.price_idr ?? null, transition.credit_days),
      eventStatement(db, userId, "grant", {
        tier: slot, duration_days: duration, amount_idr: opts.price_idr ?? null,
        credit_days: transition.credit_days, action: transition.action,
        source, source_ref: opts.sourceRef ?? null, grant_id: grantId,
        actor, reason: opts.reason ?? "", detail: transition.explanation,
        created_at: now.toISOString(), guardGrantId: grantId,
      }),
      planStatement(db, userId, transition, grantId),
    ]);
    duplicate = !(inserted.meta?.changes ?? 0);
  }
  const plan = duplicate ? current : resolvePlan(transition, now);
  // Payment sends its own money email; referral sends ONE combined
  // reward + access email from referral.ts. Every other grant
  // (invite, admin assign, bulk) notifies here.
  if (!duplicate && source !== "payment" && source !== "referral")
    await notifyPlan(actor, userId, "access_granted",
      `Your ${TIER_LABELS[slot]} access was updated`,
      `${transition.explanation}${grantExpiry && !transition.explanation.includes(longDate(grantExpiry)) ? ` This access runs until ${longDate(grantExpiry)}.` : ""}${opts.reason ? ` Reason: ${opts.reason}` : ""}`,
      opts.sourceRef
        ? `access-granted:${source}:${opts.sourceRef}`
        : `access-granted:${userId}:${slot}:${grantExpiry ?? "lifetime"}:${dayKey()}`);
  if (!duplicate && opts.log !== false)
    await logAdmin(actor, `member.plan.${transition.action}`, userId,
      `${slot} ${duration === null ? "lifetime" : `${duration}d`} via ${source}: ${transition.explanation}`,
      opts.reason ?? "");
  return { ...plan, grant_expires_at: grantExpiry, duplicate,
    action: transition.action, credit_days: transition.credit_days,
    explanation: transition.explanation };
}

/** Result of one admin assign: the plan before, the plan the
 *  server actually left behind, what happened, and the honest
 *  sentence for it. Callers toast `explanation` (server state),
 *  never their own guess of the outcome. */
export interface AssignTierResult {
  before: ResolvedPlan;
  after: ResolvedPlan;
  action: PlanAction;
  explanation: string;
}

/** Admin assign — one honest semantics (P0-B). Paid slot needs an
 *  explicit duration; a lower slot is a scheduled downgrade by
 *  default (mode immediate = forfeit now, still rejected if it
 *  would drop a scheduled paid plan). Standard is scheduled at the
 *  current plan's expiry by default, keeping paid access until
 *  then; only an explicit mode "immediate" ends paid access now
 *  (including any scheduled paid plan). UI labels must say exactly
 *  this, and the Manage route requires the mode explicitly for
 *  Standard so no surface can promise "now" and schedule. */
export async function assignTier(
  userId: string, slot: TierSlot, durationDays: number | null, actor = "admin",
  mode: "scheduled" | "immediate" = "scheduled", reason = "",
  opts: { replace_pending?: boolean } = {},
): Promise<AssignTierResult> {
  const { plan: before } = await materializePlan(userId);
  if (slot === "standard") {
    if (mode === "scheduled") {
      const after = await scheduleDowngrade(userId, "standard", actor, "scheduled", reason);
      const scheduled = after.pending_tier === "standard" && after.pending_starts_at;
      return {
        before, after,
        action: scheduled ? "downgrade-scheduled" : "noop",
        explanation: scheduled
          ? `${TIER_LABELS[after.tier]} until ${longDate(after.pending_starts_at!)}, then Standard.`
          : "Already on Standard.",
      };
    }
    await revokeTier(userId, actor, { reason, replace_pending: true });
    const { plan: after } = await materializePlan(userId);
    return {
      before, after, action: "downgrade-immediate",
      explanation: "Standard starts now; remaining paid time is forfeited. Refund is manual.",
    };
  }
  const grant = await grantEntitlement(userId, slot, requireExplicitDuration(durationDays), actor, "assign",
    { mode, reason, replace_pending: opts.replace_pending });
  return { before, after: grant, action: grant.action, explanation: grant.explanation };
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
  // Immediate self-service ends paid access through the SAME reset
  // door as assign-Standard-immediate (Fase 2): ledger grants are
  // revoked, never left alive for a refund replay to resurrect.
  // The downgrade notice below is the one notification.
  if (mode === "immediate" && current.tier !== "standard") {
    await revokeTier(userId, actor, { reason, replace_pending: true, notify: false });
    const { plan } = await materializePlan(userId);
    await notifyPlan(actor, userId, "downgrade_scheduled",
      "Your Standard plan starts now",
      "Paid access ended immediately; remaining paid time is forfeited. Refund is manual.",
      `downgrade-immediate:${userId}:${dayKey()}`);
    return plan;
  }
  const transition = planTransition(current, { tier: "standard", duration_days: null, mode });
  const db = await getDb();
  await runAtomic(db, [
    planStatement(db, userId, transition),
    eventStatement(db, userId, "schedule", {
      tier: "standard", action: transition.action, actor, reason,
      detail: transition.explanation,
    }),
  ]);
  await logAdmin(actor, `member.plan.${transition.action}`, userId,
    transition.explanation, reason);
  await notifyPlan(actor, userId, "downgrade_scheduled",
    `Your ${TIER_LABELS[transition.pending_tier ?? slot]} plan is scheduled${transition.pending_starts_at ? ` from ${longDate(transition.pending_starts_at)}` : ""}`,
    transition.explanation,
    `downgrade-scheduled:${userId}:${transition.pending_tier ?? slot}:${transition.pending_starts_at ?? ""}:${dayKey()}`);
  return resolvePlan(transition);
}

export async function cancelPendingPlan(
  userId: string, actor = "member", reason = "",
): Promise<ResolvedPlan> {
  const { plan, active } = await materializePlan(userId);
  if (!active) throw new Error("That member is not active.");
  const cleared = { ...plan, pending_tier: null, pending_duration_days: null,
    pending_starts_at: null, pending_price_idr: null };
  const db = await getDb();
  await runAtomic(db, [
    planStatement(db, userId, cleared),
    eventStatement(db, userId, "cancel", {
      tier: plan.pending_tier, actor, reason,
      detail: plan.pending_tier
        ? `cancelled scheduled ${plan.pending_tier}`
        + `${plan.pending_starts_at ? ` from ${plan.pending_starts_at.slice(0, 10)}` : ""}`
        : "cancelled scheduled plan change",
    }),
  ]);
  await logAdmin(actor, "member.plan.pending-cancelled", userId,
    plan.pending_tier ? `cancelled scheduled ${plan.pending_tier}` : "", reason);
  await notifyPlan(actor, userId, "pending_cancelled",
    plan.pending_tier
      ? `Scheduled ${TIER_LABELS[plan.pending_tier]} plan cancelled`
      : "Scheduled plan change cancelled",
    plan.pending_tier
      ? `Your scheduled ${TIER_LABELS[plan.pending_tier]} plan${plan.pending_starts_at ? ` (was due to start ${longDate(plan.pending_starts_at)})` : ""} was cancelled. Your current ${TIER_LABELS[plan.tier]} plan${plan.expires_at ? ` continues until ${longDate(plan.expires_at)}` : " continues"}.`
      : `Your scheduled plan change was cancelled. Your current ${TIER_LABELS[plan.tier]} plan continues.`,
    `pending-cancelled:${userId}:${plan.pending_tier ?? ""}:${plan.pending_starts_at ?? ""}:${dayKey()}`);
  return cleared;
}

/** Explicit reset to Standard: revoke ledger grants + clear the plan
 *  (refund/admin path). History rows stay, marked revoked. A
 *  scheduled paid plan blocks the reset unless the caller explicitly
 *  confirms discarding it (replace_pending; assign-Standard-
 *  immediate passes it, bulk/revoke buttons do not) — P0-A. */
export async function revokeTier(userId: string, actor = "admin",
  opts: { log?: boolean; reason?: string; replace_pending?: boolean;
    /** false when the caller sends its own one notice (self-service
     *  downgrade, leave) — never two plan emails for one act. */
    notify?: boolean } = {}) {
  if (!opts.replace_pending) {
    const { plan } = await materializePlan(userId);
    const warning = pendingPaidPlanWarning(plan);
    if (warning)
      throw new Error(`${warning} Revoking would remove it, so nothing was changed. `
        + "Cancel the scheduled plan first, or assign Standard immediately to end all paid access now.");
  }
  const db = await getDb();
  const beforePlan = (await materializePlan(userId).catch(() => null))?.plan;
  await runAtomic(db, [
    db.prepare(
      "UPDATE community_entitlement_grants SET revoked_at = ? WHERE community_id = ? AND user_id = ? AND revoked_at IS NULL",
    ).bind(new Date().toISOString(), COMMUNITY_ID, userId),
    db.prepare(
      `UPDATE community_memberships SET tier = 'standard', tier_expires_at = NULL,
         pending_tier = NULL, pending_duration_days = NULL, pending_starts_at = NULL,
         pending_price_idr = NULL, plan_price_idr = NULL, plan_duration_days = NULL
       WHERE community_id = ? AND user_id = ?`,
    ).bind(COMMUNITY_ID, userId),
    eventStatement(db, userId, "revoke", {
      tier: "standard", actor, reason: opts.reason ?? "",
      detail: beforePlan && beforePlan.tier !== "standard"
        ? `revoked ${beforePlan.tier}` : "revoked paid access",
    }),
  ]);
  if (opts.log !== false) await logAdmin(actor, "member.plan.revoke", userId, "", opts.reason ?? "");
  if (opts.notify !== false && !String(opts.reason ?? "").startsWith("refund"))
    await notifyPlan(actor, userId, "access_revoked",
      beforePlan && beforePlan.tier !== "standard"
        ? `Your ${TIER_LABELS[beforePlan.tier]} access was removed`
        : "Your paid access was removed",
      `Your plan was reset to Standard.${opts.reason ? ` Reason: ${opts.reason}` : ""}`,
      `access-revoked:${userId}:${dayKey()}`);
  return listTiers();
}

/** Refund one grant (payment order): replay the whole event
 *  ledger (v58) without that grant — schedule/cancel/revoke events
 *  apply in ledger order, so a cancelled pending plan is never
 *  resurrected and a scheduled Standard survives. Mark-revoked +
 *  refund event + rebuilt plan land in ONE batch; a crash/retry
 *  replays the same ledger to the same plan (idempotent). */
export async function refundGrant(
  userId: string, source: string, sourceRef: string, actor = "admin",
  reason = "",
): Promise<ResolvedPlan> {
  const db = await getDb();
  const grant = await db.prepare(
    `SELECT id, tier FROM community_entitlement_grants
      WHERE community_id = ? AND user_id = ? AND source = ? AND source_ref = ?`,
  ).bind(COMMUNITY_ID, userId, source, sourceRef)
    .first<{ id: string; tier: string }>();
  const rows = await db.prepare(
    `SELECT e.seq, e.kind, e.tier, e.duration_days, e.amount_idr,
            e.credit_days, e.action, e.source, e.source_ref,
            e.created_at, g.id AS grant_row_id, g.revoked_at
       FROM community_entitlement_events e
       LEFT JOIN community_entitlement_grants g ON g.id = e.grant_id
      WHERE e.community_id = ? AND e.user_id = ? ORDER BY e.seq ASC`,
  ).bind(COMMUNITY_ID, userId).all<any>();
  const events = (rows.results ?? []).map((r: any) => ({
    ...r,
    // A grant event whose grant row is gone (member deleted) or
    // already revoked never contributes time again.
    revoked_at: r.kind === "grant" && !r.grant_row_id
      ? r.created_at : r.revoked_at,
  }));
  // This refund applies to the replay whether or not its event row
  // already landed (retry), and even if the grant row is missing.
  events.push({ kind: "refund", tier: grant?.tier ?? null,
    duration_days: null, source, source_ref: sourceRef,
    created_at: new Date().toISOString(), seq: Number.MAX_SAFE_INTEGER });
  const offers = await listOffers(true).catch(() => [] as OfferRow[]);
  const plan = replayPlanGrants(events, offers);
  await runAtomic(db, [
    db.prepare(
      `UPDATE community_entitlement_grants SET revoked_at = ?
        WHERE community_id = ? AND user_id = ? AND source = ? AND source_ref = ?
          AND revoked_at IS NULL`,
    ).bind(new Date().toISOString(), COMMUNITY_ID, userId, source, sourceRef),
    eventStatement(db, userId, "refund", {
      tier: grant?.tier ?? null, source, source_ref: sourceRef,
      grant_id: grant?.id ?? null, actor, reason,
      detail: `refund ${source}:${sourceRef} -> ${plan.tier}`,
    }),
    planStatement(db, userId, plan),
  ]);
  await logAdmin(actor, "member.plan.refund-replay", userId,
    `refund ${source}:${sourceRef} -> ${plan.tier}`
    + `${plan.expires_at ? ` until ${plan.expires_at.slice(0, 10)}` : ""}`
    + `${plan.pending_tier ? ` then ${plan.pending_tier}` : ""}`,
    reason);
  return plan;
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
  // Fase 2 override validasi: the domain — not each surface —
  // refuses an unknown resource type, a resource that does not
  // exist in this community, or a grant to a non-active member.
  // Revoke stays permissive about a since-deleted resource/member
  // so a stale override row can always be cleaned up.
  const resourceTables: Record<string, string> = {
    course: "community_courses", lesson: "community_lessons",
    post: "community_posts", event: "community_events",
    quest: "community_quests",
  };
  const table = resourceTables[resourceType];
  if (!table)
    throw new Error(`Unknown override resource type "${resourceType}". Use course, lesson, post, event, or quest.`);
  if (!resourceId?.trim()) throw new Error("Override needs a resource id.");
  const resourceRow = await db.prepare(
    `SELECT title FROM ${table} WHERE id = ? AND community_id = ?`,
  ).bind(resourceId, COMMUNITY_ID).first<{ title: string }>().catch(() => null);
  if (grant) {
    if (!resourceRow)
      throw new Error(`That ${resourceType} does not exist in this community. Nothing was granted.`);
    const member = await db.prepare(
      "SELECT status FROM community_memberships WHERE community_id = ? AND user_id = ?",
    ).bind(COMMUNITY_ID, userId).first<{ status: string }>().catch(() => null);
    if (!member || member.status !== "active")
      throw new Error("That member is not active. Nothing was granted.");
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
        "DELETE FROM community_overrides WHERE community_id = ? AND user_id = ? AND resource_type = ? AND resource_id = ?",
      )
      .bind(COMMUNITY_ID, userId, resourceType, resourceId)
      .run();
  }
  await logAdmin(actor, grant ? "member.override-grant" : "member.override-revoke", userId,
    `${resourceType}:${resourceId}`, reason);
  const resourceTitle = resourceRow?.title?.replace(/https?:\/\/\S+/g, "").trim() ?? "";
  const resource = resourceTitle
    ? `the ${resourceType} "${resourceTitle}"` : `a specific ${resourceType}`;
  await notifyPlan(actor, userId, grant ? "override_granted" : "override_revoked",
    grant ? `Extra access granted: ${resource}` : `Extra access removed: ${resource}`,
    (grant
      ? `An admin granted you access to ${resource}, outside your plan.`
      : `An admin removed your extra access to ${resource}. Your plan access is unchanged.`)
      + (reason ? ` Reason: ${reason}` : ""),
    `override:${grant ? "granted" : "revoked"}:${userId}:${resourceType}:${resourceId}:${dayKey()}`);
  return listTiers();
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
  const [{ plan, active, points }, ov, levelConfig] = await Promise.all([
    materializePlan(userId, new Date(), opts.bundle?.plan),
    // Feed/search/layout never consume overrides; skip that query there.
    opts.overrides === false
      ? Promise.resolve({ results: [] as { resource_type: string; resource_id: string }[] })
      : db.prepare("SELECT resource_type, resource_id FROM community_overrides WHERE user_id = ?")
          .bind(userId).all<{ resource_type: string; resource_id: string }>(),
    getLevelConfig(),
  ]);
  if (!active) return empty;
  return {
    activeMember: true,
    tier: plan.tier,
    tier_expires_at: plan.expires_at,
    points, level: levelForPoints(points, levelConfig),
    overrides: new Set((ov.results ?? []).map((r) => `${r.resource_type}:${r.resource_id}`)),
    read_only: plan.read_only,
    pending_tier: plan.pending_tier,
    pending_starts_at: plan.pending_starts_at,
  };
}
