// Community <-> payment adapter (A2). Community owns the product
// (tiers/offers/benefits/duration); payment owns orders/providers.
// This module builds the product snapshot server-side, creates the
// generic order, and registers the fulfillment handler that grants the
// entitlement when payment confirms. Payment never learns what a tier is.
//
// Registration must happen in every isolate that can confirm a payment:
// community plugin createPlugin() calls registerCommunityPaymentHandler(),
// and the payment/plan API doors import this module.
// Registration is idempotent (the registry is a Map keyed by source
// plugin), so calling it more than once is harmless.
//
// Circular-import note: this module statically imports tiers/store/rules
// and payment's pure api.ts only. payment/orders.ts (providers, D1) is
// loaded dynamically inside createCommunityOrder, so the community
// plugin entry bundle does not pull the payment provider stack in, and
// nothing here is imported by tiers/store/payment.
import { COMMUNITY_ID, COMMUNITY_PATH, formatIdr } from "./constants";
import {
  TIER_LABELS, dailyPrice, durationLabel, offerDailyPrice, planTransition,
  planBenefitLines, requireExplicitDuration, soldPlanSlots, tierRank,
  type OfferRow, type PlanTransition, type ResolvedPlan, type TierSlot,
} from "./rules";
import { assertActiveMember, ensureMember } from "./store";
import { grantEntitlement, listOffers, listTiers, memberEntitlement } from "./tiers";
import {
  registerConfirmationHandler, registerProofRejectHandler, registerRefundHandler,
  type ConfirmedOrder, type PaymentMethodId, type ProductSnapshot,
} from "../../payment/src/api";
import type { Order } from "../../payment/src/orders";

export const COMMUNITY_SOURCE_PLUGIN = "community";

export interface CommunityOrderMetadata {
  community_id: string;
  tier: TierSlot;
  offer_id: string;
  /** Days, or null = lifetime offer (explicit in the offer). */
  duration_days: number | null;
  /** Downgrade mode chosen at checkout. */
  mode?: "scheduled" | "immediate";
  /** Checkout-promised transition (credit + resulting expiry/pending),
   *  honored at fulfillment while the quoted plan is still current. */
  credit_days?: number;
  remaining_days?: number;
  explanation?: string;
  base_tier?: string;
  base_expires_at?: string | null;
  result_tier?: string;
  result_expires_at?: string | null;
  pending_tier?: string | null;
  pending_duration_days?: number | null;
  pending_starts_at?: string | null;
}

export function communityOrderMetadata(slot: TierSlot, offer: OfferRow): CommunityOrderMetadata {
  return {
    community_id: COMMUNITY_ID, tier: slot, offer_id: offer.id,
    duration_days: offer.duration_days,
  };
}

/** One pending order per member+tier+offer; a method/price switch
 *  retires and recreates it inside payment (dedupeDecision). */
export function communityDedupeKey(userId: string, slot: TierSlot, offerId: string): string {
  return `community:${userId}:${slot}:${offerId}`;
}

/** Where payment's page sends the buyer back to the seller. Hosted
 *  providers return to /pay/<id> itself (payment owns that landing). */
export const COMMUNITY_RETURN_URL = `${COMMUNITY_PATH}/plans`;

export interface CheckoutPreview {
  current: ResolvedPlan;
  offer: OfferRow;
  transition: PlanTransition;
}

/** What buying this offer does to the member's one plan, computed
 *  server-side. Checkout shows this BEFORE payment (credit days +
 *  new expiry, or the scheduled downgrade date). */
export async function previewCommunityOrder(
  userId: string, slot: TierSlot, offer: OfferRow,
  mode: "scheduled" | "immediate" = "scheduled", now = new Date(),
): Promise<CheckoutPreview> {
  const current = await memberEntitlement(userId);
  const offers = await listOffers(true);
  const transition = planTransition(current, {
    tier: slot, duration_days: offer.duration_days, price_idr: offer.price_idr, mode,
    old_daily_price: dailyPrice(current.price_idr, current.duration_days)
      ?? offerDailyPrice(offers, current.tier),
    new_daily_price: dailyPrice(offer.price_idr, offer.duration_days)
      ?? offerDailyPrice(offers, slot),
  }, now);
  return { current, offer, transition };
}

export async function createCommunityOrder(
  user: { id: string; email?: string | null; role?: number; name?: string | null },
  slot: TierSlot,
  method?: PaymentMethodId,
  offerId?: string,
  opts: { downgrade_mode?: "scheduled" | "immediate" } = {},
): Promise<Order> {
  if (slot === "standard") throw new Error("Standard is free — no payment needed.");
  await ensureMember(COMMUNITY_ID, user);
  await assertActiveMember(user);
  const current = await memberEntitlement(user.id);
  // Lifetime at this tier: a rebuy adds nothing — never charge for it.
  if (current.tier === slot && current.expires_at === null && !current.read_only)
    throw new Error("You already have lifetime access to this plan.");
  if (current.pending_tier === slot)
    throw new Error("That downgrade is already scheduled. Cancel it on Plans first if you want to change it.");
  const allTiers = await listTiers();
  const tier = allTiers.find((t) => t.slot === slot);
  if (!tier || tier.active !== 1) throw new Error("That plan is not available.");
  const offers = (await listOffers(true)).filter((o) => o.tier === slot && o.price_idr > 0);
  const offer = offerId ? offers.find((o) => o.id === offerId) : offers[0];
  if (!offer)
    throw new Error("Online payment price is not set for this plan yet. Contact the admin.");
  const mode = opts.downgrade_mode ?? "scheduled";
  // Throws for lifetime->timed upgrade / scheduled downgrade from
  // lifetime, with a member-facing explanation.
  const { transition } = await previewCommunityOrder(user.id, slot, offer, mode);
  // Benefits promised = derived from real gates + admin supplementary.
  const { planBenefits } = await import("./resources");
  const benefitList = planBenefitLines(slot, await planBenefits().catch(() => null),
    { hidden: tier.benefit_hidden, manual: tier.benefits, soldSlots: soldPlanSlots(allTiers) });
  const snapshot: ProductSnapshot = {
    sourcePlugin: COMMUNITY_SOURCE_PLUGIN,
    productRef: slot,
    title: `${TIER_LABELS[slot]} membership`,
    benefits: benefitList,
    periodLabel: durationLabel(offer.duration_days),
    durationDays: offer.duration_days,
    offerId: offer.id,
    amountIdr: offer.price_idr,
    currency: "IDR",
  };
  const metadata: CommunityOrderMetadata = {
    ...communityOrderMetadata(slot, offer),
    mode,
    credit_days: transition.credit_days,
    remaining_days: transition.remaining_days,
    explanation: transition.explanation,
    base_tier: current.tier,
    base_expires_at: current.expires_at,
    result_tier: transition.tier,
    result_expires_at: transition.expires_at,
    pending_tier: transition.pending_tier,
    pending_duration_days: transition.pending_duration_days,
    pending_starts_at: transition.pending_starts_at,
  };
  const { createOrderForProduct } = await import("../../payment/src/orders");
  const order = await createOrderForProduct({
    buyer: { userId: user.id, email: user.email ?? null, name: user.name ?? null },
    snapshot,
    method,
    returnUrl: COMMUNITY_RETURN_URL,
    metadata: { ...metadata },
    dedupeKey: communityDedupeKey(user.id, slot, offer.id),
  });
  void import("./email").then((m) => m.notifyMemberMandatory({ userId: user.id,
    email: user.email ?? undefined, kind: "order_created",
    subject: "Payment instructions for your order",
    body: `Your ${TIER_LABELS[slot]} order is ${formatIdr(Number(offer.price_idr))}. Open the payment page to choose how to pay — bank transfer shows the exact total (including a unique code) and account there. The order expires at ${String((order as any).expires_at ?? "").slice(0, 16).replace("T", " ")} UTC.`,
    ctaLabel: "Open payment page", ctaPath: `/pay/${order.id}`,
    dedupeKey: `order-created:${order.id}` })).catch(() => {});
  return order;
}

export interface CommunityGrant {
  userId: string;
  slot: TierSlot;
  durationDays: number | null;
  mode: "scheduled" | "immediate";
  amountIdr: number | null;
  /** Checkout-promised transition + the plan it was quoted against. */
  snapshot: PlanTransition | null;
  baseTier: string | null;
  baseExpiresAt: string | null;
}

/**
 * Resolve what a confirmed community order grants, from metadata first
 * and the snapshot as fallback (legacy orders predate metadata; A1's
 * confirmedOrderFromRow synthesizes a snapshot from the legacy
 * tier/offer_id/duration_days columns). Duration must be present
 * somewhere — a missing duration is a fulfillment failure for admin
 * retry, never a silent lifetime grant.
 */
export function parseCommunityOrderGrant(order: ConfirmedOrder): CommunityGrant {
  if (!order.userId)
    throw new Error("Community order has no member to grant (guest order).");
  const meta = order.metadata ?? {};
  const communityId = typeof meta.community_id === "string" ? meta.community_id : null;
  if (communityId && communityId !== COMMUNITY_ID)
    throw new Error(`Order belongs to community "${communityId}", not "${COMMUNITY_ID}".`);
  const tierRaw = typeof meta.tier === "string" ? meta.tier
    : order.snapshot?.productRef ?? order.productRef;
  if (tierRaw !== "premium" && tierRaw !== "vip")
    throw new Error(`Community order tier "${tierRaw}" is not grantable.`);
  const hasMetaDuration = Object.prototype.hasOwnProperty.call(meta, "duration_days");
  const durationRaw = hasMetaDuration ? meta.duration_days : order.snapshot?.durationDays;
  if (durationRaw === undefined)
    throw new Error("Community order is missing its access duration; refusing to guess lifetime.");
  const durationDays = requireExplicitDuration(durationRaw);
  const mode = meta.mode === "immediate" ? "immediate" : "scheduled";
  const snapshot: PlanTransition | null = typeof meta.result_tier === "string"
    ? {
        action: tierRank(tierRaw) > tierRank(String(meta.base_tier ?? "standard")) ? "upgrade"
          : meta.pending_tier ? "downgrade-scheduled"
          : tierRaw === meta.base_tier ? "extend" : "downgrade-immediate",
        tier: meta.result_tier as TierSlot,
        expires_at: typeof meta.result_expires_at === "string" ? meta.result_expires_at : null,
        pending_tier: typeof meta.pending_tier === "string" ? meta.pending_tier as TierSlot : null,
        pending_duration_days: typeof meta.pending_duration_days === "number" ? meta.pending_duration_days : null,
        pending_starts_at: typeof meta.pending_starts_at === "string" ? meta.pending_starts_at : null,
        pending_price_idr: meta.pending_tier ? (order.amountIdr ?? null) : null,
        price_idr: meta.pending_tier ? null : (order.amountIdr ?? null),
        duration_days: meta.pending_tier ? null : durationDays,
        credit_days: typeof meta.credit_days === "number" ? meta.credit_days : 0,
        remaining_days: typeof meta.remaining_days === "number" ? meta.remaining_days : 0,
        explanation: typeof meta.explanation === "string" ? meta.explanation : "",
      }
    : null;
  // Basis preservation: a scheduled downgrade keeps the current
  // plan's price basis until the pending plan activates.
  return {
    userId: order.userId,
    slot: tierRaw,
    durationDays,
    mode,
    amountIdr: order.amountIdr ?? null,
    snapshot,
    baseTier: typeof meta.base_tier === "string" ? meta.base_tier : null,
    baseExpiresAt: typeof meta.base_expires_at === "string" ? meta.base_expires_at : null,
  };
}

/** Fulfillment: apply exactly what checkout promised. The quoted
 *  transition (credit days + expiry) is honored while the member's
 *  plan is still the one it was quoted against; if the plan changed
 *  meanwhile (another purchase/admin action), the transition is
 *  recomputed from the live plan instead of clobbering it.
 *  sourceRef=order id makes retries idempotent. */
export async function fulfillCommunityOrder(order: ConfirmedOrder, actor: string): Promise<void> {
  const grant = parseCommunityOrderGrant(order);
  const current = await memberEntitlement(grant.userId);
  const quotedStillCurrent = grant.snapshot !== null
    && grant.baseTier === current.tier
    && (grant.baseExpiresAt ?? null) === (current.expires_at ?? null);
  const snapshot = quotedStillCurrent && grant.snapshot
    ? {
        ...grant.snapshot,
        // Scheduled downgrade: keep the live plan's price basis.
        ...(grant.snapshot.pending_tier
          ? { price_idr: current.price_idr, duration_days: current.duration_days }
          : {}),
      }
    : undefined;
  const result = await grantEntitlement(grant.userId, grant.slot, grant.durationDays, actor, "payment", {
    sourceRef: order.id,
    price_idr: grant.amountIdr,
    mode: grant.mode,
    snapshot,
  });
  // Honest promise: a scheduled downgrade is not "active now", a
  // duplicate retry / noop grants nothing new — say exactly that.
  if (!result.duplicate && result.action !== "noop") { const { notifyPlanActive } = await import("./email");
    const { getDb } = await import("./store");
    const m = await (await getDb()).prepare("SELECT email FROM community_memberships WHERE user_id=? AND community_id=?").bind(grant.userId, COMMUNITY_ID).first<{email:string}>().catch(()=>null);
    const email = (order as any).email || m?.email;
    const scheduled = result.action === "downgrade-scheduled";
    if (email) await notifyPlanActive({ userId: grant.userId, email, tierLabel: TIER_LABELS[grant.slot], orderId: order.id, scheduled }).catch(()=>0);
    const { notify } = await import("./notifications");
    await notify(grant.userId, "system", "plan",
      scheduled ? `Your ${TIER_LABELS[grant.slot]} plan is scheduled` : `Your ${TIER_LABELS[grant.slot]} plan is active`,
      `${COMMUNITY_PATH}/plans`, { dedupeKey: `plan-active:${order.id}` }); }
  // Simple referral: first paid order pays the sharer (best-effort,
  // never fails fulfillment; claim is atomic + retry-safe).
  await import("./referral").then((m) => m.rewardReferral(grant.userId, grant.slot, order.id)).catch(() => false);
}

async function buyerEmail(userId: string, order: ConfirmedOrder) {
  const { getDb } = await import("./store");
  const m = await (await getDb()).prepare("SELECT email FROM community_memberships WHERE user_id=? AND community_id=?").bind(userId, COMMUNITY_ID).first<{email:string}>().catch(()=>null);
  return (order as any).email || m?.email || "";
}
/** Refund: remove only what this order granted. The grant ledger is
 *  replayed without this order (tiers.refundGrant), so earlier paid
 *  time, trial/referral grants and later purchases survive and the
 *  refunded time does not — in both the latest-grant and the
 *  superseded-grant cases. */
export async function refundCommunityOrder(order: ConfirmedOrder, actor: string): Promise<void> {
  const grant = parseCommunityOrderGrant(order);
  const { refundGrant } = await import("./tiers");
  const plan = await refundGrant(grant.userId, "payment", order.id, actor);
  const kept = plan.tier !== "standard"
    ? ` Your ${TIER_LABELS[plan.tier]} plan${plan.expires_at ? ` continues until ${plan.expires_at.slice(0, 10)}` : " continues"}.`
    : " Your plan is now Standard.";
  const email = await buyerEmail(grant.userId, order);
  if (email) { const { notifyRefund } = await import("./email");
    await notifyRefund({ userId: grant.userId, email, orderId: order.id, kept }).catch(()=>0); }
  { const { notify } = await import("./notifications");
    await notify(grant.userId, "system", "plan", `Your order was refunded.${kept}`, `${COMMUNITY_PATH}/plans`,
      { dedupeKey: `refund:${order.id}` }); }
  await import("./referral").then((m) => m.revokeReferralForOrder(order.id)).catch(() => {});
}
export async function rejectCommunityProof(order: ConfirmedOrder): Promise<void> {
  const grant = parseCommunityOrderGrant(order);
  const email = await buyerEmail(grant.userId, order);
  if (email) { const { notifyProofRejected } = await import("./email");
    await notifyProofRejected({ userId: grant.userId, email, orderId: order.id,
      eventKey: String((order as any).proof_url || (order as any).claimed_at || "") || undefined }).catch(()=>0); }
  { const { notify } = await import("./notifications");
    await notify(grant.userId, "system", "plan", "Transfer proof not accepted — upload a clearer proof", `/pay/${order.id}`,
      { dedupeKey: `proof-rejected:${order.id}:${String((order as any).proof_url || (order as any).claimed_at || "")}` }); }
}
export function registerCommunityPaymentHandler(): void {
  registerConfirmationHandler(COMMUNITY_SOURCE_PLUGIN, fulfillCommunityOrder);
  registerRefundHandler(COMMUNITY_SOURCE_PLUGIN, refundCommunityOrder);
  registerProofRejectHandler(COMMUNITY_SOURCE_PLUGIN, rejectCommunityProof);
}

// Importing this module registers the handler (payment.ts webhook
// isolate); createPlugin() also calls it explicitly.
registerCommunityPaymentHandler();

/** Checkout/API compatibility view: generic orders store tier/community
 *  in metadata, not the legacy columns (null on new orders). Fill the
 *  legacy fields from metadata/snapshot so existing clients keep
 *  reading order.tier / order.duration_days. */
export function communityOrderView<T extends Order>(order: T): T {
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(order.metadata || "{}"); } catch { meta = {}; }
  const tier = order.tier
    ?? (typeof meta.tier === "string" ? meta.tier : null)
    ?? (order.product_ref || null);
  return {
    ...order,
    community_id: order.community_id
      ?? (typeof meta.community_id === "string" ? meta.community_id : COMMUNITY_ID),
    tier,
    offer_id: order.offer_id
      ?? (typeof meta.offer_id === "string" ? meta.offer_id : null),
    duration_days: order.duration_days
      ?? (typeof meta.duration_days === "number" ? meta.duration_days : null),
  };
}
