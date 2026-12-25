// Community is a SELLER on the payment cashier service (contract
// sdq-payment-plugin-service-contract.md §4): community declares the
// product snapshot and one declarative handler set; payment owns the
// order, methods, /pay page, proof, cashier emails, expiry, webhook
// and audit. Community never reads payment tables, never sends order
// email, and never touches proof.
//
// This adapter is the only community module that imports payment, and
// only through its public door (plugins/payment/src/public.ts).
// Registration happens exactly once, at community plugin activation
// (plugin.ts createPlugin) — no other isolate/route registers.
//
// Circular-import note: registerSeller/payPath/types are imported
// statically (activation needs them); createOrder is loaded
// dynamically inside createCommunityOrder so the community plugin
// entry bundle does not pull the payment provider stack in.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { dayFirstDate, formatIdr } from "../../../src/lib/format";
import {
  TIER_LABELS, dailyPrice, offerDailyPrice, planTransition,
  requireExplicitDuration, scheduledPaidPlan, tierRank,
  type OfferRow, type PlanTransition, type ResolvedPlan, type TierSlot,
} from "./rules";
import { assertActiveMember, claimOwnerIfUnset, joinCommunity, membershipGate, syncMemberProfile } from "./store";
import { grantEntitlement, listOffers, listTiers, memberEntitlement, refundGrant } from "./tiers";
import { notifyEvent, paymentAlertRecipients } from "./email";
import {
  payPath, registerSeller,
  type ConfirmedOrder, type PaymentMethodInput,
} from "../../payment/src/public";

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

/** One pending order per member+tier+offer; payment namespaces the
 *  dedupe key per seller and retires/recreates on a product switch. */
export function communityDedupeKey(userId: string, slot: TierSlot, offerId: string): string {
  return `community:${userId}:${slot}:${offerId}`;
}

/** Where payment's page sends the buyer back to the seller. */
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
  // Kontrak B: checkout page already loaded current plan + offers;
  // passing them skips both refetches (previously 2 previews on a
  // downgrade re-read entitlement + offers twice more).
  known: { current?: ResolvedPlan; offers?: OfferRow[] } = {},
): Promise<CheckoutPreview> {
  const current = known.current ?? await memberEntitlement(userId);
  const offers = known.offers ?? await listOffers(true);
  const transition = planTransition(current, {
    tier: slot, duration_days: offer.duration_days, price_idr: offer.price_idr, mode,
    old_daily_price: dailyPrice(current.price_idr, current.duration_days)
      ?? offerDailyPrice(offers, current.tier),
    new_daily_price: dailyPrice(offer.price_idr, offer.duration_days)
      ?? offerDailyPrice(offers, slot),
  }, now);
  return { current, offer, transition };
}

/** Seller-side view of a created order: payment's receipt fields plus
 *  the product facts community itself declared (no payment row read). */
/** Default period when an entry knows the tier but not the period
 *  (gate CTA, sign-in intent): monthly first — the smallest
 *  commitment — then annual, then lifetime. The buyer sees the
 *  price+period on checkout//pay before paying and can switch on
 *  Plans; an unpaid order simply expires. */
export function defaultCheckoutOffer(offers: OfferRow[], slot: TierSlot): OfferRow | null {
  const priced = offers.filter((o) => o.tier === slot && o.active === 1 && o.price_idr > 0);
  const rank = (d: number | null) => d === 30 ? 0 : d === 365 ? 1 : d === null ? 2 : 3;
  return [...priced].sort((a, b) =>
    rank(a.duration_days) - rank(b.duration_days)
    || (a.sort_order ?? 0) - (b.sort_order ?? 0)
    || a.price_idr - b.price_idr)[0] ?? null;
}

export type CheckoutConfirmReason =
  | "downgrade" | "scheduled-plan" | "material-credit"
  | "retired" | "no-price" | "preview-rejected" | "already-active";

/** A month of paid time converted or lost in an upgrade is material:
 *  the member must see the conversion before paying. Below that the
 *  upgrade/extend is simple and goes straight to /pay (Kontrak H
 *  §3a.2/§9.4). */
export const MATERIAL_CREDIT_DAYS = 30;

/**
 * THE server decision whether checkout needs its confirm page
 * (Kontrak H §3a.2): the preview owns it, UI never guesses. Simple
 * upgrade/extend = no confirm, CTA creates the order and lands on
 * /pay where the buyer chooses a payment METHOD (never a gateway).
 * Confirm only for a downgrade (timing choice), a scheduled paid
 * plan in play, material credit conversion, a retired tier, no
 * price, a preview the server rejects, or nothing to buy (noop).
 */
export function checkoutDecision(input: {
  slot: TierSlot;
  offer: OfferRow | null;
  retired: boolean;
  preview: CheckoutPreview | { error: string } | null;
}): { needsConfirm: boolean; reasons: CheckoutConfirmReason[] } {
  const reasons: CheckoutConfirmReason[] = [];
  if (input.retired) reasons.push("retired");
  if (!input.offer || input.offer.price_idr <= 0) reasons.push("no-price");
  const preview = input.preview;
  if (!preview || "error" in preview) {
    if (preview) reasons.push("preview-rejected");
    else if (!reasons.length) reasons.push("preview-rejected");
    return { needsConfirm: true, reasons };
  }
  const { current, transition } = preview;
  if (transition.action === "downgrade-scheduled"
      || transition.action === "downgrade-immediate"
      || tierRank(input.slot) < tierRank(current.tier))
    reasons.push("downgrade");
  if (scheduledPaidPlan(current)
      || (transition.pending_tier && tierRank(transition.pending_tier) > 0))
    reasons.push("scheduled-plan");
  if (transition.credit_days > 0
      && (transition.credit_days >= MATERIAL_CREDIT_DAYS
        || transition.remaining_days - transition.credit_days >= MATERIAL_CREDIT_DAYS))
    reasons.push("material-credit");
  if (transition.action === "noop") reasons.push("already-active");
  return { needsConfirm: reasons.length > 0, reasons };
}

const shortDuration = (d: number | null) =>
  d === null ? "Lifetime" : d === 30 ? "1 month" : d === 365 ? "1 year" : `${d} days`;
const fmtDay = dayFirstDate;

/** Seller copy for the cashier snapshot: "Extend Premium" /
 *  "1 month · active until 17 Feb 2027". Downgrade is named honestly;
 *  a scheduled downgrade summarizes its start, not a fake end. */
export function communityProductCopy(input: {
  currentTier: TierSlot;
  slot: TierSlot;
  durationDays: number | null;
  transition: Pick<PlanTransition, "action" | "expires_at" | "pending_starts_at">;
}): { title: string; summary: string } {
  const label = TIER_LABELS[input.slot];
  const dur = shortDuration(input.durationDays);
  const until = input.transition.expires_at
    ? `until ${fmtDay(input.transition.expires_at)}` : null;
  switch (input.transition.action) {
    case "extend":
      return { title: `Extend ${label}`,
        summary: until ? `${dur} · active ${until}` : `${dur} · never expires` };
    case "upgrade":
      return { title: input.currentTier === "standard" ? `Join ${label}` : `Upgrade to ${label}`,
        summary: until ? `${dur} · starts today · ${until}` : `${dur} · starts today · never expires` };
    case "downgrade-scheduled":
      return { title: `Downgrade to ${label}`,
        summary: input.transition.pending_starts_at
          ? `${dur} · starts ${fmtDay(input.transition.pending_starts_at)}` : dur };
    default: // downgrade-immediate / noop-shaped: starts now
      return { title: `Downgrade to ${label}`,
        summary: until ? `${dur} · starts today · ${until}` : `${dur} · starts today · never expires` };
  }
}

export interface CommunityCreatedOrder {
  id: string;
  orderId: string;
  /** Relative /pay path for the buyer redirect (Stage 2 §3.3): a
   *  wrong/empty siteOrigin setting can never send the buyer to a
   *  dead origin. The absolute payUrl exists only inside cashier
   *  email, where a relative link would be dead. */
  payPath: string;
  status: string;
  expiresAt: string;
  community_id: string;
  tier: TierSlot;
  offer_id: string;
  duration_days: number | null;
}

export async function createCommunityOrder(
  user: { id: string; email?: string | null; role?: number; name?: string | null },
  slot: TierSlot,
  method?: PaymentMethodInput,
  offerId?: string,
  opts: { downgrade_mode?: "scheduled" | "immediate"; attribution?: import("../../payment/src/public").AttributionContext | null } = {},
): Promise<CommunityCreatedOrder> {
  if (slot === "standard") throw new Error("Standard is free — no payment needed.");
  const gate = await membershipGate(COMMUNITY_ID, user.id);
  await Promise.all([syncMemberProfile(COMMUNITY_ID, user, gate), claimOwnerIfUnset(COMMUNITY_ID, user, gate)]);
  await joinCommunity(COMMUNITY_ID, user, {}, gate);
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
  // Payment requires a buyer email: cashier receipt + guest order link
  // are sent there. Fall back to the membership email on file.
  let email = (user.email ?? "").trim();
  if (!email) {
    const { getDb } = await import("./store");
    const m = await (await getDb())
      .prepare("SELECT email FROM community_memberships WHERE user_id=? AND community_id=?")
      .bind(user.id, COMMUNITY_ID).first<{ email: string }>().catch(() => null);
    email = (m?.email ?? "").trim();
  }
  if (!email)
    throw new Error("Add an email address to your account before buying a plan — payment instructions are sent there.");
  const mode = opts.downgrade_mode ?? "scheduled";
  // Throws for lifetime->timed upgrade / scheduled downgrade from
  // lifetime, with a member-facing explanation.
  const { transition } = await previewCommunityOrder(user.id, slot, offer, mode);
  // Nothing to buy (noop, e.g. lifetime already active): never
  // create an order the grant would not change (Batch I).
  if (transition.action === "noop")
    throw new Error("You already have this plan — there is nothing to buy.");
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
  const copy = communityProductCopy({
    currentTier: current.tier, slot,
    durationDays: offer.duration_days, transition,
  });
  const { createOrder } = await import("../../payment/src/public");
  const created = await createOrder({
    seller: COMMUNITY_SOURCE_PLUGIN,
    product: {
      ref: slot,
      // Action title + one summary line only (rebuild contract §4):
      // no description, no benefits — payment renders, never invents.
      title: copy.title,
      displayLines: [copy.summary],
      amount: offer.price_idr,
      currency: "IDR",
    },
    buyer: { userId: user.id, email, name: user.name ?? undefined },
    returnUrl: COMMUNITY_RETURN_URL,
    metadata: { ...metadata },
    dedupeKey: communityDedupeKey(user.id, slot, offer.id),
    attribution: opts.attribution ?? null,
    preselectMethod: method,
  });
  // No order-created email here: the cashier sends it (with the guest
  // order link). Community only redirects the buyer to the relative
  // payPath — never the absolute, siteOrigin-derived payUrl.
  return {
    id: created.orderId,
    orderId: created.orderId,
    payPath: created.payPath,
    status: created.status,
    expiresAt: created.expiresAt,
    community_id: COMMUNITY_ID,
    tier: slot,
    offer_id: offer.id,
    duration_days: offer.duration_days,
  };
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
 * Resolve what a confirmed community order grants, from the opaque
 * metadata community declared at createOrder (tier falls back to the
 * product ref). Duration must be present in metadata — a missing
 * duration is a fulfillment failure for admin retry, never a silent
 * lifetime grant.
 */
export function parseCommunityOrderGrant(order: ConfirmedOrder): CommunityGrant {
  if (order.seller && order.seller !== COMMUNITY_SOURCE_PLUGIN)
    throw new Error(`Order belongs to seller "${order.seller}", not "${COMMUNITY_SOURCE_PLUGIN}".`);
  const userId = order.buyer.userId;
  if (!userId)
    throw new Error("Community order has no member to grant (guest order).");
  const meta = order.metadata ?? {};
  const communityId = typeof meta.community_id === "string" ? meta.community_id : null;
  if (communityId && communityId !== COMMUNITY_ID)
    throw new Error(`Order belongs to community "${communityId}", not "${COMMUNITY_ID}".`);
  const tierRaw = typeof meta.tier === "string" ? meta.tier : order.productRef;
  if (tierRaw !== "premium" && tierRaw !== "vip")
    throw new Error(`Community order tier "${tierRaw}" is not grantable.`);
  if (!Object.prototype.hasOwnProperty.call(meta, "duration_days"))
    throw new Error("Community order is missing its access duration; refusing to guess lifetime.");
  const durationDays = requireExplicitDuration(meta.duration_days);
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
        pending_price_idr: meta.pending_tier ? (order.amount ?? null) : null,
        price_idr: meta.pending_tier ? null : (order.amount ?? null),
        duration_days: meta.pending_tier ? null : durationDays,
        credit_days: typeof meta.credit_days === "number" ? meta.credit_days : 0,
        remaining_days: typeof meta.remaining_days === "number" ? meta.remaining_days : 0,
        explanation: typeof meta.explanation === "string" ? meta.explanation : "",
      }
    : null;
  // Basis preservation: a scheduled downgrade keeps the current
  // plan's price basis until the pending plan activates.
  return {
    userId,
    slot: tierRaw,
    durationDays,
    mode,
    amountIdr: order.amount ?? null,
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
 *  sourceRef=order id makes retries idempotent. Community keeps
 *  only the bell and returns ONE outcome line; payment loads it
 *  into its receipt — community sends no money email. */
export async function fulfillCommunityOrder(order: ConfirmedOrder, actor = "payment"): Promise<{ outcomeLine?: string }> {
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
    sourceRef: order.orderId,
    price_idr: grant.amountIdr,
    mode: grant.mode,
    snapshot,
  });
  // Honest promise: a scheduled downgrade is not "active now", a
  // duplicate retry / noop grants nothing new — say exactly that.
  let outcomeLine: string | undefined;
  if (!result.duplicate && result.action !== "noop") {
    const scheduled = result.action === "downgrade-scheduled";
    outcomeLine = scheduled
      ? `Your ${TIER_LABELS[grant.slot]} plan is scheduled — your current plan continues until it ends, then this plan starts automatically.`
      : `Your ${TIER_LABELS[grant.slot]} plan is active now.`;
    await notifyEvent({
      kind: "plan", actorId: "system",
      recipients: [{ user_id: grant.userId, email: "" }],
      text: scheduled
        ? `Your ${TIER_LABELS[grant.slot]} plan is scheduled`
        : `Your ${TIER_LABELS[grant.slot]} plan is active`,
      href: `${COMMUNITY_PATH}/plans`,
      dedupeKey: `plan-active:${order.orderId}`,
    });
  }
  // Simple referral: first paid order pays the sharer (best-effort,
  // never fails fulfillment; claim is atomic + retry-safe).
  await import("./referral").then((m) => m.rewardReferral(grant.userId, grant.slot, order.orderId)).catch(() => false);
  return { outcomeLine };
}

/** Refund: remove only what this order granted. The grant ledger is
 *  replayed without this order (tiers.refundGrant), so earlier paid
 *  time, other grants and later purchases survive and the
 *  refunded time does not — in both the latest-grant and the
 *  superseded-grant cases. The refund EMAIL is the cashier's;
 *  community keeps only the in-app product notice. Idempotent:
 *  replaying an already-revoked grant changes nothing. */
export async function refundCommunityOrder(order: ConfirmedOrder, actor = "payment"): Promise<void> {
  const grant = parseCommunityOrderGrant(order);
  const plan = await refundGrant(grant.userId, "payment", order.orderId, actor);
  const kept = plan.tier !== "standard"
    ? ` Your ${TIER_LABELS[plan.tier]} plan${plan.expires_at ? ` continues until ${plan.expires_at.slice(0, 10)}` : " continues"}.`
    : " Your plan is now Standard.";
  await notifyEvent({
    kind: "plan", actorId: "system",
    recipients: [{ user_id: grant.userId, email: "" }],
    text: `Your order was refunded.${kept}`, href: `${COMMUNITY_PATH}/plans`,
    dedupeKey: `refund:${order.orderId}`,
  });
  await import("./referral").then((m) => m.revokeReferralForOrder(order.orderId)).catch(() => {});
}

/** Proof rejected: the cashier emails the buyer; community only adds
 *  the in-app nudge back to the pay page. Dedupe per proof event so
 *  a repeat rejection of a new proof notifies again. */
export async function rejectCommunityProof(order: ConfirmedOrder): Promise<void> {
  const grant = parseCommunityOrderGrant(order);
  const eventKey = order.proof?.submittedAt ?? "";
  await notifyEvent({
    kind: "plan", actorId: "system",
    recipients: [{ user_id: grant.userId, email: "" }],
    text: "Transfer proof not accepted — upload a clearer proof",
    href: payPath(order.orderId),
    dedupeKey: `proof-rejected:${order.orderId}:${eventKey}`,
  });
}

/**
 * THE one declarative registration (contract §4.2): called once from
 * community plugin activation (plugin.ts createPlugin). No route,
 * page or isolate registers handlers anywhere else.
 */
/** Team bell only (summary lane reads the bell): the proof-alert
 *  email is payment's door, always — email stays undefined here. */
export async function proofSubmittedCommunity(order: ConfirmedOrder): Promise<void> {
  const eventKey = order.proof?.submittedAt ?? "";
  await notifyEvent({
    kind: "team", actorId: "system", audience: "team",
    text: `Payment proof submitted — ${formatIdr(order.total)} waiting in Manage Payment`,
    href: `${COMMUNITY_PATH}/manage#payment`,
    dedupeKey: `proof-submitted:${order.orderId}:${eventKey}`,
  });
}

/** Partial refund policy (Fase A): access stays, no revoke. */
export async function partialRefundCommunityOrder(order: ConfirmedOrder): Promise<void> {
  const grant = parseCommunityOrderGrant(order);
  await notifyEvent({
    kind: "plan", actorId: "system",
    recipients: [{ user_id: grant.userId, email: "" }],
    text: "A partial refund was issued for your order. Your plan stays active.",
    href: `${COMMUNITY_PATH}/plans`,
    dedupeKey: `refund-partial:${order.orderId}:${order.refundedAmount}`,
  });
}
/** Dispute policy (Fase A): opened/won keeps access, lost revokes. */
export async function disputeCommunityOrder(order: ConfirmedOrder, actor = "payment"): Promise<void> {
  if (order.disputeStatus === "closed_lost")
    await refundCommunityOrder(order, actor);
}
export function registerCommunityPaymentHandler(): void {
  registerSeller(COMMUNITY_SOURCE_PLUGIN, {
    onPaid: fulfillCommunityOrder,
    onRefund: refundCommunityOrder,
    onPartialRefund: partialRefundCommunityOrder,
    onDispute: disputeCommunityOrder,
    onProofRejected: rejectCommunityProof,
    onProofSubmitted: proofSubmittedCommunity,
    resolveAlertEmails: async () =>
      (await paymentAlertRecipients()).map((r) => r.email),
    resolveAlertPath: () => `${COMMUNITY_PATH}/manage#payment`,
  });
}

// --- Payment desk in Manage (Tahap 4 §3.3) ----------------------------------
// Community Manage reaches the cashier ONLY through payment's public
// desk door with an explicit actor; authorization (team vs owner
// identity, settings owner-only) is enforced inside payment, never
// re-derived here. This adapter only maps Manage body -> desk call
// and sanitizes errors for the Manage door.
export interface PaymentDeskManageActor {
  id: string;
  role: number;
  isOwner: boolean;
  isAdmin: boolean;
  /** Capability answers computed by the community table
   *  (payment.markPaid / payment.refund); payment never re-derives
   *  authority from the raw role number (Kontrak D). */
  canMarkPaid: boolean;
  canRefund: boolean;
}
export async function handlePaymentDesk(
  actor: PaymentDeskManageActor,
  body: Record<string, any>,
  deps: {
    sendEmail?: (msg: { to: string; subject: string; text: string; html: string }) => Promise<unknown>;
  } = {},
): Promise<unknown> {
  const desk = await import("../../payment/src/public");
  const deskActor = {
    id: actor.id, role: actor.role,
    isOwner: actor.isOwner, isAdmin: actor.isAdmin,
    canMarkPaid: actor.canMarkPaid, canRefund: actor.canRefund,
  };
  try {
    const action = String(body.action ?? "list");
    if (action === "list")
      return await desk.deskListOrders(deskActor, {
        sourcePlugin: typeof body.seller === "string" && body.seller
          ? body.seller.slice(0, 80) : undefined,
        status: ["pending", "paid", "expired", "cancelled", "refunded"]
          .includes(body.status) ? body.status : undefined,
        search: typeof body.search === "string" ? body.search.slice(0, 120) : undefined,
        page: Number(body.page ?? 1) || 1,
      });
    if (["mark-paid", "reject-proof", "cancel", "retry-fulfillment", "refund"]
        .includes(action))
      return await desk.deskOrderAction(
        deskActor, action as never, String(body.id ?? "").slice(0, 80),
        { emailTransport: deps.sendEmail
            ? async (msg) => { await deps.sendEmail!(msg); } : undefined,
          // Stage 2 §3.3: registration is ensured at dispatch time
          // (idempotent), never left to whichever isolate activated
          // the community plugin first. Central desk: orders from
          // other sellers still block explicitly in payment if their
          // handler is missing in this isolate.
          ensureSeller: () => registerCommunityPaymentHandler(),
          refundAmount: typeof body.refund_amount === "number" ? body.refund_amount : undefined,
          refundReason: typeof body.refund_reason === "string" ? body.refund_reason.slice(0, 200) : undefined });
    if (action === "audit")
      return await desk.deskOrderAudit(
        deskActor, String(body.id ?? "").slice(0, 80), Number(body.page ?? 1) || 1);
    if (action === "proof")
      return { proof: await desk.deskGetOrderProof(
        deskActor, String(body.id ?? "").slice(0, 80)) };
    if (action === "check") return await desk.deskCheckPayments(deskActor);
    if (action === "test-connection") return await desk.deskTestConnection(deskActor);
    if (action === "settings-get")
      return { settings: await desk.getCashierSettings(deskActor) };
    if (action === "settings-update")
      return {
        settings: await desk.updateCashierSettings(
          deskActor, (body.settings ?? {}) as Record<string, unknown>),
        message: "Cashier settings saved.",
      };
    throw new Error("Unknown payment desk action.");
  } catch (e) {
    // Desk messages are staff-facing by design; safePaymentError
    // collapses anything internal (SQL/driver) to a generic failure.
    throw new Error(desk.safePaymentError(e, "Payment desk request failed. Try again shortly."));
  }
}

/** Slice B: status outbox payment + requeue owner lewat pintu publik
 *  payment (host door). Community tetap tidak membaca tabel payment;
 *  otorisasi owner ditegakkan pemanggil di manage-routes. */
export async function cashierEmailStatus(opts: { heldPage?: number } = {}) {
  const desk = await import("../../payment/src/public");
  return desk.cashierEmailOutboxStatus(opts);
}
export async function requeueCashierEmail(id?: string): Promise<number> {
  const desk = await import("../../payment/src/public");
  return desk.requeueCashierEmailOutbox(id);
}
