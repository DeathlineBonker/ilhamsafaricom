// Canonical taxonomy: one event list, provider mapping lives in
// providers.ts. Surfaces and payment facts only ever speak these.
import { SURFACES, THIRD_PARTY_ZONES, type Surface, type Zone } from "./constants";
import type { PaymentFact } from "../../payment/src/public";

export type CanonicalKind =
  | "page_view" | "view_content" | "cta_click" | "search" | "lead"
  | "registration" | "order_created" | "payment_attempt"
  | "payment_proof" | "payment_failed" | "purchase" | "refund"
  | "dispute" | "surface_view";

export interface CanonicalEvent {
  /** Dedup id, identical browser + server. */
  eventId: string;
  kind: CanonicalKind;
  occurredAt: string;
  zone: Zone;
  surface: Surface;
  valueAmount?: number;
  currency?: string;
  orderId?: string;
  productRef?: string;
  reason?: string;
  /** Pseudonymous identity for conversion matching; hashed later. */
  email?: string;
  externalId?: string;
  attribution?: Record<string, unknown> | null;
  consent?: { analytics?: boolean; marketing?: boolean; personalization?: boolean };
  url?: string;
}

export const isSurface = (v: unknown): v is Surface =>
  typeof v === "string" && (SURFACES as readonly string[]).includes(v);
export const thirdPartyAllowed = (zone: Zone) => THIRD_PARTY_ZONES.includes(zone);

/** Outbound URL scrub: query always dropped, /pay/<id> -> /pay,
 *  tokens/invites/search terms never leave. */
export function scrubUrl(raw: string): string {
  let path = raw;
  try { path = new URL(raw, "https://example.invalid").pathname; } catch { path = "/"; }
  path = path.split("?")[0].split("#")[0];
  if (path.startsWith("/pay/")) return "/pay";
  path = path.replace(/\/(invite|token|magic)[^/]*/gi, "/$1");
  return path.slice(0, 300) || "/";
}

const FACT_KIND: Partial<Record<PaymentFact["kind"], CanonicalKind>> = {
  order_created: "order_created",
  payment_attempt: "payment_attempt",
  payment_proof_submitted: "payment_proof",
  payment_succeeded: "purchase",
  payment_failed: "payment_failed",
  payment_proof_rejected: "payment_failed",
  refund_succeeded: "refund",
  dispute_opened: "dispute",
  dispute_closed: "dispute",
};

/** Payment fact -> canonical event. Value is amount_idr, never the
 *  collected total with its unique code. */
export function factToEvent(fact: PaymentFact): CanonicalEvent | null {
  const kind = FACT_KIND[fact.kind];
  if (!kind) return null;
  return {
    eventId: fact.factId,
    kind,
    occurredAt: fact.occurredAt,
    zone: "conversion",
    surface: "checkout",
    valueAmount: kind === "refund"
      ? fact.detail?.refundAmount ?? fact.valueAmount
      : fact.valueAmount,
    currency: fact.currency,
    orderId: fact.orderId,
    productRef: fact.productRef,
    reason: fact.detail?.reason ?? fact.detail?.disputeStatus,
    email: fact.buyer.email || undefined,
    externalId: fact.buyer.userId ?? undefined,
    attribution: fact.attribution as Record<string, unknown> | null,
    consent: fact.attribution?.consent,
    url: "/pay",
  };
}

/** Provider event names per canonical kind; null = platform has no
 *  honest equivalent, nothing is invented. */
export const PROVIDER_EVENT_NAMES: Record<string, Partial<Record<CanonicalKind, string>>> = {
  ga4: {
    page_view: "page_view", view_content: "view_item",
    cta_click: "select_promotion", search: "search", lead: "generate_lead",
    registration: "sign_up", order_created: "begin_checkout",
    payment_attempt: "add_payment_info", payment_proof: "add_payment_info",
    purchase: "purchase", refund: "refund",
  },
  meta: {
    page_view: "PageView", view_content: "ViewContent", search: "Search",
    lead: "Lead", registration: "CompleteRegistration",
    order_created: "InitiateCheckout", payment_attempt: "AddPaymentInfo",
    payment_proof: "AddPaymentInfo", purchase: "Purchase",
  },
  tiktok: {
    page_view: "PageView", view_content: "ViewContent", search: "Search",
    lead: "SubmitForm", registration: "CompleteRegistration",
    order_created: "InitiateCheckout", payment_attempt: "AddPaymentInfo",
    payment_proof: "AddPaymentInfo", purchase: "Purchase",
  },
  googleAds: { lead: "conversion", registration: "conversion", purchase: "conversion" },
};
