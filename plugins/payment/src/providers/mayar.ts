// Mayar hosted payment provider (Stage 4). Official docs (docs.mayar.id,
// Headless API v2): Bearer API key (Read & Write); production base
// https://api.mayar.id/hl/v2, sandbox https://api.mayar.io/hl/v2.
// We use single payment requests (POST /payments/create — only `amount`
// required; invoice create also demands a customer mobile we don't hold).
// Mayar does NOT sign webhooks: authenticity = secret token in the webhook
// URL, and we additionally re-check the payment via API before granting.
import type { ProviderEvent } from "../facts";

export const MAYAR_DEFAULT_BASE = "https://api.mayar.id/hl/v2";

export interface MayarPayment { id: string; transactionId?: string; link: string }
const headers = (key: string) => ({
  Authorization: `Bearer ${key}`,
  "Content-Type": "application/json",
});
const cleanBase = (base: string) => (base || MAYAR_DEFAULT_BASE).replace(/\/$/, "");

export async function createMayarPayment(
  apiKey: string, apiBase: string,
  input: { orderId: string; amount: number; email: string; name: string; description: string; redirectUrl: string; expiresAt: string },
  fetchFn: typeof fetch = fetch,
): Promise<MayarPayment> {
  const res = await fetchFn(`${cleanBase(apiBase)}/payments/create`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({
      name: input.name,
      amount: input.amount,
      email: input.email || undefined,
      description: input.description,
      redirectUrl: input.redirectUrl,
      expiredAt: input.expiresAt,
      extraData: { orderId: input.orderId },
    }),
  });
  const data: any = await res.json().catch(() => ({}));
  const d = data?.data ?? data;
  if (!res.ok || !d?.id || !d?.link)
    throw new Error(data?.messages || data?.message || "Mayar could not create the payment. Try again shortly.");
  return d as MayarPayment;
}

/** Re-check a payment request server-side; webhook payloads are never trusted alone. */
export async function getMayarPayment(
  apiKey: string, apiBase: string, id: string, fetchFn: typeof fetch = fetch,
): Promise<{ id: string; status?: string; amount?: number } | null> {
  const res = await fetchFn(`${cleanBase(apiBase)}/payments/${encodeURIComponent(id)}`, {
    headers: headers(apiKey),
  });
  if (!res.ok) return null;
  const data: any = await res.json().catch(() => ({}));
  return (data?.data ?? data) || null;
}

export async function testMayar(apiKey: string, apiBase: string, fetchFn: typeof fetch = fetch) {
  const res = await fetchFn(`${cleanBase(apiBase)}/invoices?limit=1`, { headers: headers(apiKey) });
  return res.ok;
}

export interface MayarWebhook {
  event?: string;
  data?: {
    id?: string; transactionId?: string; status?: boolean | string;
    amount?: number; currency?: string;
    productId?: string; extraData?: { orderId?: string };
  };
}
export interface MayarPaymentState {
  id?: string; status?: string; amount?: number; currency?: string;
}
/** Classify a webhook into a typed provider event; orders decide.
 *  A paid webhook is still never trusted alone: orders re-check via
 *  API (classifyMayarPayment) before granting. Mayar payloads may
 *  omit currency; that stays null here so orders can reject a
 *  paid/refund event without a stated currency instead of it
 *  silently passing as IDR. */
export function classifyMayarWebhook(wh: MayarWebhook): ProviderEvent {
  const event = (wh.event ?? "").toLowerCase();
  const kind: ProviderEvent["kind"] =
    event === "payment.received" ? "paid"
    : event.includes("refund") ? "refund"
    : event.includes("expir") ? "expired"
    : event.includes("fail") || event.includes("cancel") ? "failed"
    : event.includes("pending") ? "pending"
    : "ignored";
  return {
    kind,
    providerEventId: wh.data?.transactionId ?? wh.data?.id ?? null,
    orderRef: wh.data?.extraData?.orderId ?? null,
    invoiceRef: wh.data?.id ?? null,
    amount: wh.data?.amount ?? null,
    currency: wh.data?.currency ? wh.data.currency.toUpperCase() : null,
  };
}
/** Classify an API re-check result (getMayarPayment) the same way. */
export function classifyMayarPayment(
  payment: MayarPaymentState | null,
): ProviderEvent {
  const status = (payment?.status ?? "").toLowerCase();
  const kind: ProviderEvent["kind"] =
    !payment?.id ? "ignored"
    : status === "paid" ? "paid"
    : status.includes("refund") ? "refund"
    : status.includes("expir") ? "expired"
    : status.includes("fail") || status.includes("cancel") ? "failed"
    : status === "pending" || status === "unpaid" || status === "waiting"
      ? "pending"
    : "ignored";
  return {
    kind,
    providerEventId: payment?.id ?? null,
    orderRef: null,
    invoiceRef: payment?.id ?? null,
    amount: payment?.amount ?? null,
    currency: payment?.currency ? payment.currency.toUpperCase() : null,
  };
}
/** Extract our order id from a webhook, tolerating documented shape variance. */
export function mayarWebhookOrderId(wh: MayarWebhook): string | null {
  return classifyMayarWebhook(wh).orderRef;
}
export function isMayarPaidEvent(wh: MayarWebhook): boolean {
  return classifyMayarWebhook(wh).kind === "paid";
}
/** Validate the API re-check against our order. Returns payment id when payable. */
export function validateMayarPayment(
  payment: MayarPaymentState | null,
  order: { total: number; provider_invoice_id?: string | null },
): string | null {
  const ev = classifyMayarPayment(payment);
  if (ev.kind !== "paid" || !ev.invoiceRef) return null;
  if (order.provider_invoice_id && ev.invoiceRef !== order.provider_invoice_id) return null;
  if (ev.amount !== order.total) return null;
  return ev.invoiceRef;
}
