// Community <-> payment adapter (A2). Community owns the product
// (tiers/offers/benefits/duration); payment owns orders/providers.
// This module builds the product snapshot server-side, creates the
// generic order, and registers the fulfillment handler that grants the
// entitlement when payment confirms. Payment never learns what a tier is.
//
// Registration must happen in every isolate that can confirm a payment:
// community plugin createPlugin() calls registerCommunityPaymentHandler(),
// and src/pages/api/payment.ts (webhooks + checkout) imports this module.
// Registration is idempotent (the registry is a Map keyed by source
// plugin), so calling it more than once is harmless.
//
// Circular-import note: this module statically imports tiers/store/rules
// and payment's pure api.ts only. payment/orders.ts (providers, D1) is
// loaded dynamically inside createCommunityOrder, so the community
// plugin entry bundle does not pull the payment provider stack in, and
// nothing here is imported by tiers/store/payment.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import {
  TIER_LABELS, checkoutAllowed, durationLabel, requireExplicitDuration,
  type OfferRow, type TierSlot,
} from "./rules";
import { assertActiveMember, ensureMember } from "./store";
import { grantEntitlement, listOffers, listTiers, memberEntitlement } from "./tiers";
import {
  registerConfirmationHandler,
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

/** Hosted providers return here; payment substitutes {order_id}. */
export const COMMUNITY_RETURN_URL = `${COMMUNITY_PATH}/checkout?order={order_id}`;

export async function createCommunityOrder(
  user: { id: string; email?: string | null; role?: number; name?: string | null },
  slot: TierSlot,
  method: PaymentMethodId = "manual-bank",
  offerId?: string,
): Promise<Order> {
  if (slot === "standard") throw new Error("Standard is free — no payment needed.");
  // Active members only (banned/left/non-member cannot checkout), and
  // checkout only upgrades/renews — never a paid downgrade. Effective
  // tier is entitlement-resolved, so an expired VIP with lifetime
  // Premium can buy VIP again, and lifetime Premium can extend Premium.
  await ensureMember(COMMUNITY_ID, user);
  await assertActiveMember(user);
  const current = await memberEntitlement(user.id);
  if (!checkoutAllowed(current.tier, slot))
    throw new Error("You already have this plan or a higher one.");
  // Lifetime at this tier: a timed/lifetime rebuy adds nothing — never
  // charge for redundant access.
  if (current.tier === slot && current.expires_at === null)
    throw new Error("You already have lifetime access to this plan.");
  const tier = (await listTiers()).find((t) => t.slot === slot);
  if (!tier || tier.active !== 1) throw new Error("That plan is not available.");
  const offers = (await listOffers(true)).filter((o) => o.tier === slot && o.price_idr > 0);
  const offer = offerId ? offers.find((o) => o.id === offerId) : offers[0];
  if (!offer)
    throw new Error("Online payment price is not set for this plan yet. Contact the admin.");
  // Snapshot is built server-side from the tier+offer rows; the client
  // only ever names tier/offer/method, never price or duration.
  const snapshot: ProductSnapshot = {
    sourcePlugin: COMMUNITY_SOURCE_PLUGIN,
    productRef: slot,
    title: `${TIER_LABELS[slot]} membership`,
    benefits: (tier.benefits ?? "").split("\n"),
    periodLabel: durationLabel(offer.duration_days),
    durationDays: offer.duration_days,
    offerId: offer.id,
    amountIdr: offer.price_idr,
    currency: "IDR",
  };
  const { createOrderForProduct } = await import("../../payment/src/orders");
  return createOrderForProduct({
    buyer: { userId: user.id, email: user.email ?? null, name: user.name ?? null },
    snapshot,
    method,
    returnUrl: COMMUNITY_RETURN_URL,
    metadata: { ...communityOrderMetadata(slot, offer) },
    dedupeKey: communityDedupeKey(user.id, slot, offer.id),
  });
}

export interface CommunityGrant {
  userId: string;
  slot: TierSlot;
  durationDays: number | null;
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
  return {
    userId: order.userId,
    slot: tierRaw,
    durationDays: requireExplicitDuration(durationRaw),
  };
}

/** Fulfillment: grant exactly what was bought. Never downgrades — a
 *  lower grant recorded under a higher active tier is fallback cover
 *  (entitlement table), and sourceRef=order id makes admin fulfillment
 *  retries idempotent (one grant per order, however often retried). */
export async function fulfillCommunityOrder(order: ConfirmedOrder, actor: string): Promise<void> {
  const grant = parseCommunityOrderGrant(order);
  await grantEntitlement(grant.userId, grant.slot, grant.durationDays, actor, "payment", {
    sourceRef: order.id,
  });
}

export function registerCommunityPaymentHandler(): void {
  registerConfirmationHandler(COMMUNITY_SOURCE_PLUGIN, fulfillCommunityOrder);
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
