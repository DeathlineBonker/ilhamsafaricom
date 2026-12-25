// Stripe hosted Checkout provider (Stage 6, last). Official API:
// POST https://api.stripe.com/v1/checkout/sessions (form-encoded, Bearer
// secret key), webhook event checkout.session.completed signed with
// Stripe-Signature: t=<unix>,v1=<HMAC-SHA256(secret, "<t>.<raw body>")>.
// IDR is a two-decimal currency at Stripe (docs.stripe.com/currencies):
// unit_amount / amount_total are in sen, i.e. rupiah x 100.
import type { ProviderEvent } from "../facts";

export const STRIPE_API = "https://api.stripe.com";
export const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300;

export interface StripeSession { id: string; url: string; status?: string }
const headers = (key: string) => ({
  Authorization: `Bearer ${key}`,
  "Content-Type": "application/x-www-form-urlencoded",
});

export async function createStripeCheckoutSession(secretKey: string, input: {
  orderId: string; amountIdr: number; email: string; productName: string;
  successUrl: string; cancelUrl: string; expiresAt: string;
}, fetchFn: typeof fetch = fetch): Promise<StripeSession> {
  // Stripe session expiry must be 30min..24h from creation.
  const now = Math.floor(Date.now() / 1000);
  const wanted = Math.floor(Date.parse(input.expiresAt) / 1000);
  const expires = Math.min(Math.max(wanted, now + 31 * 60), now + 23 * 3600);
  const body = new URLSearchParams({
    mode: "payment",
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.orderId,
    "metadata[order_id]": input.orderId,
    "payment_intent_data[metadata][order_id]": input.orderId,
    expires_at: String(expires),
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "idr",
    "line_items[0][price_data][unit_amount]": String(input.amountIdr * 100),
    "line_items[0][price_data][product_data][name]": input.productName.slice(0, 250),
  });
  if (input.email) body.set("customer_email", input.email);
  const res = await fetchFn(`${STRIPE_API}/v1/checkout/sessions`, {
    method: "POST",
    headers: { ...headers(secretKey), "Idempotency-Key": `order-${input.orderId}` },
    body: body.toString(),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.id || !data.url)
    throw new Error(data?.error?.message || "Stripe could not create the checkout session. Try again shortly.");
  return data as StripeSession;
}

export async function testStripe(secretKey: string, fetchFn: typeof fetch = fetch) {
  const res = await fetchFn(`${STRIPE_API}/v1/balance`, { headers: headers(secretKey) });
  return res.ok;
}

const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Verify Stripe-Signature header against the RAW body, with tolerance. */
export async function verifyStripeSignature(
  webhookSecret: string, rawBody: string, header: string | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!webhookSecret || !header) return false;
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s?.trim());
    if (k === "t") timestamp = v ?? "";
    if (k === "v1" && v) signatures.push(v);
  }
  const t = Number(timestamp);
  if (!timestamp || !Number.isFinite(t) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - t) > STRIPE_WEBHOOK_TOLERANCE_SECONDS) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );
  const expected = hex(sig);
  return signatures.some((s) => timingSafeEqual(s, expected));
}

export interface StripeEvent {
  id?: string;
  type?: string;
  data?: { object?: {
    id?: string; payment_status?: string; status?: string;
    amount_total?: number; amount?: number; amount_refunded?: number;
    currency?: string; charge?: string;
    client_reference_id?: string; metadata?: { order_id?: string };
  } };
}
/** Classify an event into a typed provider event; orders decide.
 *  Stripe amounts are sen (IDR x 100); ProviderEvent.amount is IDR
 *  units, so every amount is divided by 100 here, once. */
export function classifyStripeEvent(ev: StripeEvent): ProviderEvent {
  const o = ev.data?.object;
  const base = {
    providerEventId: ev.id ?? o?.id ?? null,
    orderRef: o?.metadata?.order_id ?? o?.client_reference_id ?? null,
    invoiceRef: o?.id ?? null,
    currency: o?.currency ? o.currency.toUpperCase() : null,
  };
  const idr = (sen: number | undefined) =>
    typeof sen === "number" && Number.isFinite(sen) ? sen / 100 : null;
  switch (ev.type) {
    case "checkout.session.completed":
      return { ...base, amount: idr(o?.amount_total),
        kind: o?.payment_status === "paid" ? "paid" : "pending" };
    case "checkout.session.async_payment_succeeded":
      return { ...base, amount: idr(o?.amount_total), kind: "paid" };
    case "checkout.session.async_payment_failed":
      return { ...base, amount: idr(o?.amount_total), kind: "failed" };
    case "checkout.session.expired":
      return { ...base, amount: idr(o?.amount_total), kind: "expired" };
    case "charge.refunded":
      return { ...base, amount: idr(o?.amount_refunded), kind: "refund" };
    case "charge.dispute.created":
      return { ...base, amount: idr(o?.amount), kind: "dispute",
        disputeStatus: "opened" };
    case "charge.dispute.closed":
      return { ...base, amount: idr(o?.amount), kind: "dispute",
        disputeStatus: o?.status === "won" || o?.status === "warning_closed"
          ? "closed_won" : "closed_lost" };
    default:
      return { ...base, amount: null, kind: "ignored" };
  }
}
export function stripeEventOrderId(ev: StripeEvent): string | null {
  return classifyStripeEvent(ev).orderRef;
}
/** Validate a paid session against our order. Returns session id. */
export function validateStripeEvent(
  ev: StripeEvent, order: { id: string; total: number; provider_invoice_id?: string | null },
): string | null {
  const c = classifyStripeEvent(ev);
  if (c.kind !== "paid" || !c.invoiceRef || c.orderRef !== order.id) return null;
  if (c.currency !== "IDR" || c.amount !== order.total) return null;
  if (order.provider_invoice_id && c.invoiceRef !== order.provider_invoice_id) return null;
  return c.invoiceRef;
}
