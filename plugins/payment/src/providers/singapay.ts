// SingaPay provider (Stage 5). Official docs: docs.singapay.id —
// OAuth2 client-credentials access token (POST /api/v1.1/access-token/b2b,
// X-Signature = HMAC-SHA512("{client_id}_{client_secret}_{YYYYMMDD}")),
// Payment Link v2 (POST /api/v2.0/payment-link/{account_id}), webhook
// HMAC-SHA512 over POST:ENDPOINT:TOKEN:SHA256(normalized JSON):TIMESTAMP
// signed with the Client Secret (not the HMAC Validation Key).
// Environments: sandbox https://sandbox-payment-b2b.singapay.id,
// production https://payment-b2b.singapay.id.
import type { ProviderEvent } from "../facts";

export const SINGAPAY_DEFAULT_BASE = "https://payment-b2b.singapay.id";
export const SINGAPAY_WEBHOOK_TOLERANCE_SECONDS = 300;
/** Exact path+query the admin registers as transaction_notif_url;
 *  it is part of the webhook StringToSign, so it must never drift. */
export const SINGAPAY_WEBHOOK_ENDPOINT = "/api/payment?provider=singapay";

export interface SingaPayConfig {
  clientId: string; apiKey: string; clientSecret: string;
  accountId: string; apiBase: string;
}
const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function hmacHex(algo: "SHA-256" | "SHA-512", key: string, message: string) {
  const k = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(key), { name: "HMAC", hash: algo }, false, ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message)));
}
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
/** YYYYMMDD in Asia/Jakarta — SingaPay is an Indonesian gateway and the
 *  token signature is only valid for the current server date. */
export function singapayDateStamp(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}${get("month")}${get("day")}`;
}

export async function singapayAccessToken(
  cfg: SingaPayConfig, fetchFn: typeof fetch = fetch,
): Promise<string> {
  const signature = await hmacHex(
    "SHA-512", cfg.clientSecret,
    `${cfg.clientId}_${cfg.clientSecret}_${singapayDateStamp()}`,
  );
  const res = await fetchFn(`${cfg.apiBase.replace(/\/$/, "")}/api/v1.1/access-token/b2b`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-PARTNER-ID": cfg.apiKey,
      "X-CLIENT-ID": cfg.clientId,
      "X-Signature": signature,
    },
    body: JSON.stringify({ grant_type: "client_credentials" }),
  });
  const data: any = await res.json().catch(() => ({}));
  const token = data?.data?.access_token ?? data?.data?.token ?? data?.access_token;
  if (!res.ok || !token)
    throw new Error(data?.message || "SingaPay rejected the credentials. Check Client ID, API key and Client Secret match the environment.");
  return token as string;
}

export async function testSingaPay(cfg: SingaPayConfig, fetchFn: typeof fetch = fetch) {
  await singapayAccessToken(cfg, fetchFn);
  return true;
}

export interface SingaPayLink { id: string; payment_url: string }
export async function createSingaPayPaymentLink(
  cfg: SingaPayConfig,
  input: {
    orderId: string; amount: number; description: string;
    successUrl: string; expiredUrl: string; expiresAt: string;
    customerName?: string; customerEmail?: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<SingaPayLink> {
  const token = await singapayAccessToken(cfg, fetchFn);
  const body: Record<string, unknown> = {
    // reff_no: max 40 chars, no spaces/slashes — our UUID order id fits.
    reff_no: input.orderId,
    payment_link_type: "total",
    total_amount: input.amount,
    description: input.description.slice(0, 255),
    max_usage: 1,
    expired_at: input.expiresAt,
    success_redirect_url: input.successUrl,
    expired_redirect_url: input.expiredUrl,
    optional_metadata: { order_id: input.orderId },
  };
  // customer_name/email must be sent together or not at all (422 rule).
  if (input.customerName && input.customerEmail) {
    body.customer_name = input.customerName.slice(0, 100);
    body.customer_email = input.customerEmail;
  }
  const res = await fetchFn(
    `${cfg.apiBase.replace(/\/$/, "")}/api/v2.0/payment-link/${encodeURIComponent(cfg.accountId)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-PARTNER-ID": cfg.apiKey,
      },
      body: JSON.stringify(body),
    },
  );
  const data: any = await res.json().catch(() => ({}));
  const link = data?.data;
  if (!res.ok || !link?.payment_url)
    throw new Error(data?.message || "SingaPay could not create the payment link. Try again shortly.");
  return { id: String(link.id ?? input.orderId), payment_url: link.payment_url };
}

/** Recursively sort object keys (arrays keep order) per SingaPay docs. */
export function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJson);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as object).sort())
      out[k] = normalizeJson((value as Record<string, unknown>)[k]);
    return out;
  }
  return value;
}

export async function verifySingaPayWebhook(
  cfg: Pick<SingaPayConfig, "apiKey" | "clientSecret">,
  rawBody: string,
  headers: { signature: string | null; timestamp: string | null; authorization: string | null; partnerId: string | null },
  endpoint = SINGAPAY_WEBHOOK_ENDPOINT,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!cfg.clientSecret || !headers.signature || !headers.timestamp || !headers.authorization)
    return false;
  if (cfg.apiKey && headers.partnerId && headers.partnerId !== cfg.apiKey) return false;
  const t = Number(headers.timestamp);
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > SINGAPAY_WEBHOOK_TOLERANCE_SECONDS)
    return false;
  let parsed: unknown;
  try { parsed = JSON.parse(rawBody); } catch { return false; }
  const bodyHash = hex(await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(JSON.stringify(normalizeJson(parsed))),
  ));
  const token = headers.authorization.replace(/^Bearer\s+/i, "");
  const expected = await hmacHex(
    "SHA-512", cfg.clientSecret,
    `POST:${endpoint}:${token}:${bodyHash}:${headers.timestamp}`,
  );
  return timingSafeEqual(headers.signature.toLowerCase(), expected);
}

export interface SingaPayWebhook { success?: boolean; data?: any }
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : (v as number);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
export function singapayWebhookRefs(wh: SingaPayWebhook) {
  const d = wh.data ?? {};
  const tx = d.transaction ?? {};
  const link = d.additional_info?.payment_link ?? d.payment_link ?? {};
  const meta = link.optional_metadata ?? d.optional_metadata ?? d.metadata ?? {};
  return {
    orderId: (meta.order_id ?? (typeof link.reff_no === "string" && link.reff_no.length === 36 ? link.reff_no : null)) as string | null,
    paymentLinkId: link.id != null ? String(link.id) : null,
    transactionRef: (tx.reference_number ?? tx.reff_no ?? tx.transaction_id ?? tx.id ?? null) as string | null,
  };
}
/** Classify a webhook into a typed provider event; orders decide.
 *  An absent currency stays null so orders can reject a paid/refund
 *  event without a stated currency instead of it silently passing
 *  as IDR. */
export function classifySingaPayWebhook(wh: SingaPayWebhook): ProviderEvent {
  const d = wh.data ?? {};
  const tx = d.transaction ?? {};
  const link = d.additional_info?.payment_link ?? d.payment_link ?? {};
  const status = String(tx.status ?? "").toLowerCase();
  const kind: ProviderEvent["kind"] =
    status === "paid" ? "paid"
    : status.includes("refund") ? "refund"
    : status.includes("dispute") || status.includes("chargeback") ? "dispute"
    : status.includes("expir") ? "expired"
    : status.includes("fail") || status.includes("cancel") ? "failed"
    : status === "pending" ? "pending"
    : "ignored";
  const refs = singapayWebhookRefs(wh);
  const currency = tx.amount?.currency ?? tx.currency;
  return {
    kind,
    providerEventId: refs.transactionRef ?? refs.paymentLinkId,
    orderRef: refs.orderId,
    invoiceRef: refs.paymentLinkId,
    amount: num(tx.amount?.value ?? tx.amount?.amount ?? tx.amount ?? link.total_amount),
    currency: currency ? String(currency).toUpperCase() : null,
    ...(kind === "dispute" ? { disputeStatus: "opened" as const } : {}),
  };
}
/** Validate a paid payment-link webhook against our order.
 *  Returns the replay-guard reference, or null. */
export function validateSingaPayWebhook(
  wh: SingaPayWebhook,
  order: { id: string; total: number; provider_invoice_id?: string | null },
): string | null {
  const ev = classifySingaPayWebhook(wh);
  if (ev.kind !== "paid") return null;
  if (ev.orderRef && ev.orderRef !== order.id) return null;
  if (order.provider_invoice_id && ev.invoiceRef &&
      ev.invoiceRef !== order.provider_invoice_id) return null;
  if (ev.amount === null || Math.round(ev.amount) !== order.total) return null;
  if (ev.currency && ev.currency !== "IDR") return null;
  return ev.providerEventId ?? order.id;
}
