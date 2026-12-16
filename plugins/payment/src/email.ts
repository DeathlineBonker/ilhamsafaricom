// Cashier email: payment owns every money-status email (order created,
// proof, paid receipt, refund, expiry, cancelled) and its outbox.
// Physical transport is the host email capability (Mailketing via
// ctx.email) injected by plugin.ts cron / configurePaymentCore —
// payment never builds its own transport, and enqueueing never blocks
// a money transition. Sellers only send product email (plan active,
// ticket issued), never order email.
import { escapeHtml, formatIdr, fullDateTime } from "./format";

export type CashierEmailKind =
  | "order-created" | "proof-received" | "proof-alert" | "proof-rejected"
  | "paid" | "refund" | "expiry-warning" | "expired" | "cancelled"
  | "fulfillment-failed";

export interface CashierOrderInfo {
  id: string;
  product_title?: string | null;
  total: number;
  amount_idr?: number;
  method?: string | null;
  email?: string | null;
  buyer_name?: string | null;
  expires_at?: string | null;
  paid_at?: string | null;
  source_plugin?: string | null;
}

export interface CashierMessage { to: string; subject: string; html: string; text: string }
export type EmailTransport = (msg: CashierMessage) => Promise<void>;

/** Honest refund copy (Henry decision): refund is bookkeeping + seller
 *  revoke; no provider refund call exists, money returns manually. */
export const MANUAL_REFUND_COPY =
  "Your refund is processed manually — the money is sent back to you by the admin, not automatically by the payment provider. Please allow time for the manual transfer and contact the admin if it has not arrived.";

const COPY: Record<CashierEmailKind, { subject: (t: string) => string; heading: string; body: (o: CashierOrderInfo) => string; cta: string }> = {
  "order-created": {
    subject: (t) => `Complete your payment — ${t}`,
    heading: "Complete your payment",
    body: (o) => `Your order is waiting for payment. Total to pay: ${formatIdr(o.total)}.${o.expires_at ? ` Pay before ${fullDateTime(o.expires_at)}.` : ""} Open your payment page to choose a payment method and see the instructions. Keep this email: the link below is your personal access to this order.`,
    cta: "Open payment page",
  },
  "proof-received": {
    subject: (t) => `Payment proof received — ${t}`,
    heading: "Payment proof received",
    body: (o) => `We received your transfer proof for ${formatIdr(o.total)}. The admin is checking it — do not pay again. You will get another email once it is confirmed.`,
    cta: "View order",
  },
  "proof-alert": {
    subject: (t) => `[Payment] Proof submitted — ${t}`,
    heading: "Transfer proof submitted",
    body: (o) => `A buyer submitted transfer proof for ${formatIdr(o.total)} (order ${o.id}${o.source_plugin ? `, seller ${o.source_plugin}` : ""}). Check the proof in Payment admin and mark paid or reject it.`,
    cta: "View order",
  },
  "proof-rejected": {
    subject: (t) => `Payment proof not accepted — ${t}`,
    heading: "Payment proof not accepted",
    body: (o) => `The admin could not accept the transfer proof for ${formatIdr(o.total)}. Open your payment page and upload a clear proof of the exact total, or contact the admin if you believe this is a mistake.`,
    cta: "Upload new proof",
  },
  paid: {
    subject: (t) => `Payment received — ${t}`,
    heading: "Payment received",
    body: (o) => `Thank you — we received ${formatIdr(o.total)}${o.paid_at ? ` on ${fullDateTime(o.paid_at)}` : ""}. This email is your receipt. Your purchase is being activated by the seller.`,
    cta: "View order",
  },
  refund: {
    subject: (t) => `Refund processed — ${t}`,
    heading: "Refund processed",
    body: (o) => `Your order of ${formatIdr(o.total)} has been refunded and access from this purchase has been revoked. ${MANUAL_REFUND_COPY}`,
    cta: "View order",
  },
  "expiry-warning": {
    subject: (t) => `Your payment expires soon — ${t}`,
    heading: "Your payment expires soon",
    body: (o) => `Your unpaid order of ${formatIdr(o.total)} expires${o.expires_at ? ` at ${fullDateTime(o.expires_at)}` : " soon"}. Pay before then to keep this order.`,
    cta: "Complete payment",
  },
  expired: {
    subject: (t) => `Order expired — ${t}`,
    heading: "Order expired",
    body: (o) => `Your unpaid order of ${formatIdr(o.total)} has expired. If you already transferred, contact the admin with your proof — late payments can still be recovered. Otherwise, place a new order.`,
    cta: "View order",
  },
  cancelled: {
    subject: (t) => `Order cancelled — ${t}`,
    heading: "Order cancelled",
    body: (o) => `Your order of ${formatIdr(o.total)} was cancelled by the admin. No payment is due for this order. If you already transferred, contact the admin.`,
    cta: "View order",
  },
  "fulfillment-failed": {
    subject: (t) => `[Payment] Fulfillment failed — ${t}`,
    heading: "Fulfillment failed",
    body: (o) => `Order ${o.id} is paid (${formatIdr(o.total)}) but the seller handler keeps failing. The payment stands; retry fulfillment from Payment admin or fix the seller handler.`,
    cta: "View order",
  },
};

export function renderCashierEmail(
  kind: CashierEmailKind, order: CashierOrderInfo,
  opts: { payUrl: string },
): { subject: string; html: string; text: string } {
  const title = order.product_title?.trim() || "Purchase";
  const c = COPY[kind];
  const body = c.body(order);
  const html = `<!doctype html><html><body style="margin:0;background:#f4f0e8;font-family:Georgia,serif;color:#1c1a18">`
    + `<div style="max-width:560px;margin:0 auto;padding:32px 24px">`
    + `<p style="letter-spacing:.14em;font-size:12px;text-transform:uppercase;color:#5e5953">Payment</p>`
    + `<h1 style="font-size:26px;line-height:1.25;margin:8px 0 16px">${escapeHtml(c.heading)}</h1>`
    + `<p style="font-size:16px;line-height:1.6"><strong>${escapeHtml(title)}</strong> — ${escapeHtml(formatIdr(order.total))}</p>`
    + `<p style="font-size:16px;line-height:1.6">${escapeHtml(body)}</p>`
    + `<p style="margin:28px 0"><a href="${escapeHtml(opts.payUrl)}" style="background:#3f5244;color:#fbf9f5;padding:12px 22px;border-radius:4px;text-decoration:none;font-family:Helvetica,Arial,sans-serif;font-size:15px">${escapeHtml(c.cta)}</a></p>`
    + `<p style="font-size:13px;color:#5e5953">Or open: ${escapeHtml(opts.payUrl)}</p>`
    + `<p style="font-size:12px;color:#5e5953">Order ${escapeHtml(order.id)}</p>`
    + `</div></body></html>`;
  const text = `${c.heading}\n\n${title} — ${formatIdr(order.total)}\n\n${body}\n\n${c.cta}: ${opts.payUrl}\n\nOrder ${order.id}`;
  return { subject: c.subject(title), html, text };
}

// --- Outbox -------------------------------------------------------------
export async function ensureCashierEmailTable(db: any): Promise<void> {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS payment_email_outbox (
       id TEXT PRIMARY KEY, order_id TEXT NOT NULL, kind TEXT NOT NULL,
       recipient TEXT NOT NULL, subject TEXT NOT NULL,
       html TEXT NOT NULL, text TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
       dedupe_key TEXT NOT NULL UNIQUE, scheduled_at TEXT NOT NULL,
       claimed_at TEXT, last_error TEXT,
       created_at TEXT NOT NULL, sent_at TEXT)`,
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_email_outbox_due ON payment_email_outbox (status, scheduled_at)",
  ).run();
}

/** Enqueue one cashier email. Dedupe key makes transition replays
 *  no-ops. Returns true when a new row was queued. Throws on DB error —
 *  callers on money paths wrap in .catch so email never blocks money. */
export async function enqueueCashierEmail(db: any, input: {
  kind: CashierEmailKind;
  order: CashierOrderInfo;
  recipient: string;
  payUrl: string;
  /** Extra dedupe discriminator (e.g. proof claimed_at, token rotation). */
  dedupeSuffix?: string;
}): Promise<boolean> {
  const recipient = (input.recipient ?? "").trim();
  if (!recipient || !recipient.includes("@")) return false;
  await ensureCashierEmailTable(db);
  const rendered = renderCashierEmail(input.kind, input.order, { payUrl: input.payUrl });
  const now = new Date().toISOString();
  const dedupe = `${input.kind}:${input.order.id}:${recipient.toLowerCase()}`
    + (input.dedupeSuffix ? `:${input.dedupeSuffix}` : "");
  const res = await db.prepare(
    `INSERT OR IGNORE INTO payment_email_outbox
       (id, order_id, kind, recipient, subject, html, text, status, attempts,
        dedupe_key, scheduled_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), input.order.id, input.kind, recipient,
    rendered.subject, rendered.html, rendered.text, dedupe, now, now).run();
  return (res.meta?.changes ?? 0) > 0;
}

export const CASHIER_EMAIL_MAX_ATTEMPTS = 5;

/** Drain due outbox rows through the injected transport (ctx.email).
 *  Claim is atomic per row; stale 'sending' rows are reclaimed. */
export async function drainCashierEmails(
  db: any, transport: EmailTransport,
  opts: { limit?: number; now?: Date } = {},
): Promise<{ sent: number; failed: number; retried: number }> {
  await ensureCashierEmailTable(db);
  const now = opts.now ?? new Date();
  const stale = new Date(now.getTime() - 10 * 60_000).toISOString();
  const rows = await db.prepare(
    `SELECT * FROM payment_email_outbox
      WHERE (status = 'pending' AND scheduled_at <= ?)
         OR (status = 'sending' AND claimed_at IS NOT NULL AND claimed_at < ?)
      ORDER BY created_at ASC LIMIT ?`,
  ).bind(now.toISOString(), stale, Math.min(100, Math.max(1, opts.limit ?? 25))).all();
  let sent = 0, failed = 0, retried = 0;
  for (const row of rows.results ?? []) {
    const claim = await db.prepare(
      `UPDATE payment_email_outbox SET status = 'sending', claimed_at = ?
        WHERE id = ? AND (status = 'pending'
          OR (status = 'sending' AND claimed_at IS NOT NULL AND claimed_at < ?))`,
    ).bind(now.toISOString(), row.id, stale).run();
    if ((claim.meta?.changes ?? 0) === 0) continue;
    try {
      await transport({ to: row.recipient, subject: row.subject, html: row.html, text: row.text });
      await db.prepare(
        "UPDATE payment_email_outbox SET status = 'sent', sent_at = ?, last_error = NULL WHERE id = ?",
      ).bind(new Date().toISOString(), row.id).run();
      sent++;
    } catch (e) {
      const attempts = (row.attempts ?? 0) + 1;
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      if (attempts >= CASHIER_EMAIL_MAX_ATTEMPTS) {
        await db.prepare(
          "UPDATE payment_email_outbox SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?",
        ).bind(attempts, message, row.id).run();
        failed++;
      } else {
        const next = new Date(now.getTime() + Math.min(60, 2 ** attempts) * 60_000).toISOString();
        await db.prepare(
          `UPDATE payment_email_outbox SET status = 'pending', attempts = ?,
             last_error = ?, scheduled_at = ?, claimed_at = NULL WHERE id = ?`,
        ).bind(attempts, message, next, row.id).run();
        retried++;
      }
    }
  }
  return { sent, failed, retried };
}

export async function listCashierEmails(db: any, orderId?: string, limit = 100) {
  await ensureCashierEmailTable(db);
  const rows = orderId
    ? await db.prepare(
        "SELECT * FROM payment_email_outbox WHERE order_id = ? ORDER BY created_at ASC LIMIT ?",
      ).bind(orderId, Math.min(500, Math.max(1, limit))).all()
    : await db.prepare(
        "SELECT * FROM payment_email_outbox ORDER BY created_at DESC LIMIT ?",
      ).bind(Math.min(500, Math.max(1, limit))).all();
  return rows.results ?? [];
}

/** A0 retention: sent cashier email pruned after 90 days, bounded
 *  batch. Orders and payment_audit_log are money ledgers: never pruned. */
export async function sweepCashierEmailRetention(db: any, now = new Date()): Promise<number> {
  await ensureCashierEmailTable(db);
  const cutoff = new Date(now.getTime() - 90 * 86_400_000).toISOString();
  const res = await db.prepare(
    `DELETE FROM payment_email_outbox WHERE id IN
       (SELECT id FROM payment_email_outbox
         WHERE status = 'sent' AND sent_at IS NOT NULL AND sent_at < ? LIMIT 500)`,
  ).bind(cutoff).run();
  return Number(res?.meta?.changes ?? 0);
}
