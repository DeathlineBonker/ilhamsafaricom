// Xendit hosted invoice provider (Stage 3). Docs: POST https://api.xendit.co/v2/invoices
// Basic auth secret key + ":"; webhook header x-callback-token = verification token.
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

export interface XenditCallback { id?: string; external_id?: string; status?: string; amount?: number; paid_amount?: number; currency?: string }
/** Validate callback against our order. Returns invoice id when payable. */
export function validateXenditCallback(cb: XenditCallback, order: { id: string; total: number }): string | null {
  if (!cb.id || cb.external_id !== order.id) return null;
  if (cb.status !== "PAID" && cb.status !== "SETTLED") return null;
  if ((cb.currency ?? "IDR") !== "IDR") return null;
  const paid = cb.paid_amount ?? cb.amount;
  if (paid !== order.total) return null;
  return cb.id;
}
