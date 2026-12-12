// Mayar hosted payment provider (Stage 4). Official docs (docs.mayar.id,
// Headless API v2): Bearer API key (Read & Write); production base
// https://api.mayar.id/hl/v2, sandbox https://api.mayar.io/hl/v2.
// We use single payment requests (POST /payments/create — only `amount`
// required; invoice create also demands a customer mobile we don't hold).
// Mayar does NOT sign webhooks: authenticity = secret token in the webhook
// URL, and we additionally re-check the payment via API before granting.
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
    id?: string; status?: boolean | string; amount?: number;
    productId?: string; extraData?: { orderId?: string };
  };
}
/** Extract our order id from a webhook, tolerating documented shape variance. */
export function mayarWebhookOrderId(wh: MayarWebhook): string | null {
  return wh.data?.extraData?.orderId ?? null;
}
export function isMayarPaidEvent(wh: MayarWebhook): boolean {
  return wh.event === "payment.received";
}
/** Validate the API re-check against our order. Returns payment id when payable. */
export function validateMayarPayment(
  payment: { id?: string; status?: string; amount?: number } | null,
  order: { total: number; provider_invoice_id?: string | null },
): string | null {
  if (!payment?.id) return null;
  if (order.provider_invoice_id && payment.id !== order.provider_invoice_id) return null;
  if ((payment.status ?? "").toLowerCase() !== "paid") return null;
  if (payment.amount !== order.total) return null;
  return payment.id;
}
