// Xendit hosted invoice provider (Stage 3). Docs: POST https://api.xendit.co/v2/invoices
// Basic auth secret key + ":"; webhook header x-callback-token = verification token.
import type { ProviderEvent } from "../facts";

export const XENDIT_API = "https://api.xendit.co";
export interface XenditInvoice { id: string; invoice_url: string; status: string; external_id: string; amount: number; currency?: string }
const basic = (key: string) => "Basic " + btoa(key + ":");

export async function createXenditInvoice(secretKey: string, input: {
  externalId: string; amount: number; payerEmail: string; description: string;
  successUrl: string; failureUrl: string;
}, fetchFn: typeof fetch = fetch): Promise<XenditInvoice> {
  const res = await fetchFn(`${XENDIT_API}/v2/invoices`, {
    method: "POST",
    headers: { Authorization: basic(secretKey), "Content-Type": "application/json" },
    body: JSON.stringify({
      external_id: input.externalId, amount: input.amount, payer_email: input.payerEmail,
      description: input.description, currency: "IDR",
      success_redirect_url: input.successUrl, failure_redirect_url: input.failureUrl,
      invoice_duration: 86400,
    }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.id || !data.invoice_url)
    throw new Error(data.message || "Xendit could not create the invoice. Try again shortly.");
  return data as XenditInvoice;
}

export async function testXendit(secretKey: string, fetchFn: typeof fetch = fetch) {
  const res = await fetchFn(`${XENDIT_API}/balance`, { headers: { Authorization: basic(secretKey) } });
  return res.ok;
}

/** Constant-time compare of webhook verification token. */
export function verifyCallbackToken(expected: string, received: string | null): boolean {
  if (!expected || !received || expected.length !== received.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ received.charCodeAt(i);
  return diff === 0;
}

export interface XenditCallback { id?: string; external_id?: string; status?: string; amount?: number; paid_amount?: number; refund_amount?: number; currency?: string }
/** Classify a callback into a typed provider event; orders decide.
 *  Currency defaults to IDR: invoices are created in IDR and the
 *  legacy validator accepted an absent currency as IDR. */
export function classifyXenditCallback(cb: XenditCallback): ProviderEvent {
  const status = (cb.status ?? "").toUpperCase();
  const kind: ProviderEvent["kind"] =
    status === "PAID" || status === "SETTLED" ? "paid"
    : status.includes("REFUND") ? "refund"
    : status === "EXPIRED" ? "expired"
    : status === "FAILED" ? "failed"
    : status === "PENDING" ? "pending"
    : "ignored";
  return {
    kind,
    providerEventId: cb.id ?? null,
    orderRef: cb.external_id ?? null,
    invoiceRef: cb.id ?? null,
    amount: kind === "refund"
      ? cb.refund_amount ?? cb.paid_amount ?? cb.amount ?? null
      : cb.paid_amount ?? cb.amount ?? null,
    currency: (cb.currency ?? "IDR").toUpperCase(),
  };
}
/** Validate callback against our order. Returns invoice id when payable. */
export function validateXenditCallback(cb: XenditCallback, order: { id: string; total: number }): string | null {
  const ev = classifyXenditCallback(cb);
  if (ev.kind !== "paid" || !ev.invoiceRef || ev.orderRef !== order.id) return null;
  if (ev.currency !== "IDR" || ev.amount !== order.total) return null;
  return ev.invoiceRef;
}
