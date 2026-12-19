// Cashier email: payment owns every money-status email (order created,
// proof, paid receipt, refund, expiry, cancelled) and its outbox.
// Physical transport is the host email capability (Mailketing via
// ctx.email) injected by plugin.ts cron / configurePaymentCore —
// payment never builds its own transport, and enqueueing never blocks
// a money transition. Sellers never send money email: onPaid only
// returns one declarative outcome line for payment's receipt.
import { formatIdr, fullDateTime } from "./format";
import {
  OUTBOX_DRAIN_BATCH, OUTBOX_DRAIN_BUDGET_MS, OUTBOX_MAX_ATTEMPTS,
  OUTBOX_RECLAIM_MINUTES, OUTBOX_SEND_TIMEOUT_MS, classifyEmailError,
  drainOutboxRows, enqueueOutboxRow, ensureOutboxTables, escapeHtml,
  extractMessageId, outboxStatus, renderEmailTemplate, requeueOutboxRows,
  type EmailErrorClass, type EmailOutboxConfig, type OutboxStatus,
} from "../../../src/lib/email-outbox";

export type CashierEmailKind =
  | "order-created" | "proof-received" | "proof-alert" | "proof-rejected"
  | "paid" | "paid-alert" | "refund" | "expiry-warning" | "expired" | "cancelled"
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
  proof_reject_reason?: string | null;
  /** Seller-declared outcome sentence for the paid receipt. */
  outcome_line?: string | null;
}

export interface CashierMessage { to: string; subject: string; html: string; text: string }
/** Transport boleh mengembalikan hasil mailer ({ messageId } bila
 *  Mailketing memberi message_id); pipeline ctx.email yang tidak
 *  mengembalikan apa-apa dicatat apa adanya sebagai null. */
export type EmailTransport = (msg: CashierMessage) => Promise<unknown>;

// Queue mechanics live in the ONE shared engine,
// src/lib/email-outbox.ts. Payment keeps its table, kinds, copy and
// recipients; these aliases keep existing callers working.
export const CASHIER_DRAIN_BATCH = OUTBOX_DRAIN_BATCH;
export const CASHIER_SEND_TIMEOUT_MS = OUTBOX_SEND_TIMEOUT_MS;
export const CASHIER_DRAIN_BUDGET_MS = OUTBOX_DRAIN_BUDGET_MS;
export const CASHIER_RECLAIM_MINUTES = OUTBOX_RECLAIM_MINUTES;
export const CASHIER_EMAIL_MAX_ATTEMPTS = OUTBOX_MAX_ATTEMPTS;
export type CashierErrorClass = EmailErrorClass;
export const classifyCashierError = classifyEmailError;
export const extractCashierMessageId = extractMessageId;

/** Queue priority: staff alerts that need action (proof waiting,
 *  fulfillment failed) drain before buyer receipts, so an alert
 *  never queues behind ordinary mail. FIFO inside a tier. */
export function cashierEmailPriority(kind: CashierEmailKind): number {
  if (kind === "proof-alert" || kind === "fulfillment-failed") return 0;
  if (kind === "paid-alert") return 2;
  return 1;
}

/** Honest refund copy (Henry decision): refund is bookkeeping + seller
 *  revoke; no provider refund call exists, money returns manually. */
export const MANUAL_REFUND_COPY =
  "It is processed manually, not automatically by the payment provider.";

// Copy budget (rebuild contract §2.2): every body is at most two
// sentences — total/status + the one next fact; the link below the
// body is the action. No system explanation, no method choice copy.
const COPY: Record<CashierEmailKind, { subject: (t: string) => string; heading: string; body: (o: CashierOrderInfo) => string; cta: string }> = {
  "order-created": {
    subject: (t) => `Complete your payment — ${t}`,
    heading: "Complete your payment",
    body: (o) => `Total ${formatIdr(o.total)}.${o.expires_at ? ` Pay before ${fullDateTime(o.expires_at)}.` : " Open the link below to pay."}`,
    cta: "Open payment page",
  },
  "proof-received": {
    subject: (t) => `Payment proof received — ${t}`,
    heading: "Payment proof received",
    body: (o) => `Proof for ${formatIdr(o.total)} received — do not pay again. We will email you once it is confirmed.`,
    cta: "View order",
  },
  "proof-alert": {
    subject: (t) => `[Payment] Proof submitted — ${t}`,
    heading: "Transfer proof submitted",
    body: (o) => `Proof for ${formatIdr(o.total)} submitted (order ${o.id}${o.source_plugin ? `, seller ${o.source_plugin}` : ""}). Mark paid or reject it in Payment admin.`,
    cta: "Open payment admin",
  },
  "proof-rejected": {
    subject: (t) => `Payment proof not accepted — ${t}`,
    heading: "Payment proof not accepted",
    body: (o) => `Proof for ${formatIdr(o.total)} was not accepted.${o.proof_reject_reason ? ` ${o.proof_reject_reason}` : " Upload a clear proof of the exact total."}`,
    cta: "Upload new proof",
  },
  paid: {
    subject: (t) => `Payment received — ${t}`,
    heading: "Payment received",
    body: (o) => `Received ${formatIdr(o.total)}${o.paid_at ? ` on ${fullDateTime(o.paid_at)}` : ""}. ${o.outcome_line?.trim() || "This email is your receipt."}`,
    cta: "View order",
  },
  "paid-alert": {
    subject: (t) => `[Payment] Paid — ${t}`,
    heading: "Order paid",
    body: (o) => `Received ${formatIdr(o.total)} (order ${o.id}${o.source_plugin ? `, seller ${o.source_plugin}` : ""}).`,
    cta: "Open payment admin",
  },
  refund: {
    subject: (t) => `Refund processed — ${t}`,
    heading: "Refund processed",
    body: (o) => `Refunded ${formatIdr(o.total)}; access removed. ${MANUAL_REFUND_COPY}`,
    cta: "View order",
  },
  "expiry-warning": {
    subject: (t) => `Your payment expires soon — ${t}`,
    heading: "Your payment expires soon",
    body: (o) => `${formatIdr(o.total)} expires${o.expires_at ? ` ${fullDateTime(o.expires_at)}` : " soon"}. Pay before then.`,
    cta: "Complete payment",
  },
  expired: {
    subject: (t) => `Order expired — ${t}`,
    heading: "Order expired",
    body: (o) => `Order of ${formatIdr(o.total)} expired — already transferred? Upload proof, do not pay again.`,
    cta: "View order",
  },
  cancelled: {
    subject: (t) => `Order cancelled — ${t}`,
    heading: "Order cancelled",
    body: (o) => `Order of ${formatIdr(o.total)} cancelled; nothing to pay — already transferred? Contact the admin.`,
    cta: "View order",
  },
  "fulfillment-failed": {
    subject: (t) => `[Payment] Fulfillment failed — ${t}`,
    heading: "Fulfillment failed",
    body: (o) => `Order ${o.id} is paid (${formatIdr(o.total)}) but fulfillment keeps failing. Retry it from Payment admin.`,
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
  const html = renderEmailTemplate({
    heading: c.heading,
    bodyHtml: `<p style="font-size:16px;line-height:1.6">${escapeHtml(body)}</p>`,
    ctaLabel: c.cta,
    ctaUrl: opts.payUrl,
    afterCtaHtml: `<p style="font-size:12px;color:#5e5953">Order ${escapeHtml(order.id)}</p>`,
  });
  const text = `${c.heading}\n\n${body}\n\n${c.cta}: ${opts.payUrl}\n\nOrder ${order.id}`;
  return { subject: c.subject(title), html, text };
}

// --- Outbox -------------------------------------------------------------
/** Payment's parameters for the shared engine: own table, no stale
 *  gate (money mail stays relevant), priority by kind. */
const cashierOutbox: EmailOutboxConfig = {
  table: "payment_email_outbox",
  drainLogTable: "payment_email_drain_log",
  recipientColumn: "recipient",
  scopeName: "payment",
};

export async function ensureCashierEmailTable(db: any): Promise<void> {
  await ensureOutboxTables(db, {
    table: cashierOutbox.table,
    drainLogTable: cashierOutbox.drainLogTable,
    createTableSql: `CREATE TABLE IF NOT EXISTS payment_email_outbox (
       id TEXT PRIMARY KEY, order_id TEXT NOT NULL, kind TEXT NOT NULL,
       recipient TEXT NOT NULL, subject TEXT NOT NULL,
       html TEXT NOT NULL, text TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
       dedupe_key TEXT NOT NULL UNIQUE, scheduled_at TEXT NOT NULL,
       claimed_at TEXT, last_error TEXT, message_id TEXT, priority INTEGER,
       created_at TEXT NOT NULL, sent_at TEXT)`,
    // Drain order: due rows by priority, then FIFO.
    indexSql: "CREATE INDEX IF NOT EXISTS idx_payment_email_outbox_drain "
      + "ON payment_email_outbox (status, priority, scheduled_at, created_at)",
    priorityBackfillSql: `UPDATE payment_email_outbox SET priority = CASE
         WHEN kind IN ('proof-alert', 'fulfillment-failed') THEN 0
         WHEN kind = 'paid-alert' THEN 2
         ELSE 1 END
       WHERE status = 'pending' AND priority IS NULL`,
  });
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
  /** Seller outcome line, loaded into the paid receipt body. */
  outcomeLine?: string;
}): Promise<boolean> {
  const recipient = (input.recipient ?? "").trim();
  if (!recipient || !recipient.includes("@")) return false;
  await ensureCashierEmailTable(db);
  const rendered = renderCashierEmail(input.kind,
    input.outcomeLine ? { ...input.order, outcome_line: input.outcomeLine } : input.order,
    { payUrl: input.payUrl });
  const dedupe = `${input.kind}:${input.order.id}:${recipient.toLowerCase()}`
    + (input.dedupeSuffix ? `:${input.dedupeSuffix}` : "");
  return enqueueOutboxRow(db, cashierOutbox, {
    dedupeKey: dedupe,
    priority: cashierEmailPriority(input.kind),
    fields: {
      order_id: input.order.id, kind: input.kind, recipient,
      subject: rendered.subject, html: rendered.html, text: rendered.text,
    },
    reviveFields: {
      subject: rendered.subject, html: rendered.html, text: rendered.text,
    },
  });
}

/** Drain due outbox rows through the injected transport (ctx.email)
 *  via the shared engine. Payment/order email selalu relevan
 *  (keputusan Henry §8): tidak ada gerbang basi >48 jam di sini.
 *  Alert gagal = log keras + permukaan status owner, bukan email. */
export async function drainCashierEmails(
  db: any, transport: EmailTransport,
  opts: { limit?: number; now?: Date; sendTimeoutMs?: number; budgetMs?: number } = {},
): Promise<{ sent: number; failed: number; retried: number; stale: number; timedOut: number }> {
  await ensureCashierEmailTable(db);
  return drainOutboxRows(db, cashierOutbox, transport, opts);
}

/** Requeue owner: failed/stale kembali pending, attempts nol,
 *  created_at segar. id kosong = semua. Dedupe_key tetap. */
export async function requeueCashierOutbox(db: any, id?: string): Promise<number> {
  await ensureCashierEmailTable(db);
  return requeueOutboxRows(db, cashierOutbox, id);
}

export type CashierOutboxStatus = OutboxStatus;

/** Status outbox payment untuk permukaan owner di Manage. Counts
 *  (termasuk stale) dibaca dari tabel — selalu angka baris nyata. */
export async function cashierOutboxStatus(db: any): Promise<CashierOutboxStatus> {
  await ensureCashierEmailTable(db);
  return outboxStatus(db, cashierOutbox);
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
  // Drain log grows one row per cron minute; same 90-day window.
  await db.prepare(
    `DELETE FROM payment_email_drain_log WHERE id IN
       (SELECT id FROM payment_email_drain_log WHERE started_at < ? LIMIT 500)`,
  ).bind(cutoff).run().catch(() => {});
  return Number(res?.meta?.changes ?? 0);
}
