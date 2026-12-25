// Cashier email: payment owns every money-status email (order created,
// proof, paid receipt, refund, expiry, cancelled) and its outbox.
// Physical transport is the host email capability (Mailketing via
// ctx.email) injected by plugin.ts cron / configurePaymentCore —
// payment never builds its own transport, and enqueueing never blocks
// a money transition. Sellers never send money email: onPaid only
// returns one declarative outcome line for payment's receipt.
import { siteConfig } from "../../../site.config";
import { escapeHtml, formatIdr, fullDateTime } from "../../../src/lib/format";
import {
  drainOutboxRows, enqueueOutboxRow, ensureOutboxTables,
  outboxStatus, renderEmailTemplate, requeueOutboxRows,
  type EmailOutboxConfig, type OutboxStatus,
} from "../../../src/lib/email-outbox";

// The shared template may grow optional preheader/footerReason fields
// (email contract 2026-12-22); pass them defensively so this file
// typechecks against either signature. footerHtml already exists.
const renderTemplate = renderEmailTemplate as (
  opts: Parameters<typeof renderEmailTemplate>[0]
    & { preheader?: string; footerReason?: string; brandUrl?: string },
) => string;

export type CashierEmailKind =
  | "order-created" | "proof-received" | "proof-alert" | "proof-rejected"
  | "paid" | "paid-alert" | "refund" | "expiry-warning" | "expired" | "cancelled"
  | "fulfillment-failed";

export interface CashierOrderInfo {
  id: string;
  product_title?: string | null;
  total: number;
  amount_idr?: number;
  unique_code?: number | null;
  method?: string | null;
  email?: string | null;
  buyer_name?: string | null;
  expires_at?: string | null;
  paid_at?: string | null;
  source_plugin?: string | null;
  proof_reject_reason?: string | null;
  /** Seller-declared outcome sentence for the paid receipt. */
  outcome_line?: string | null;
  /** Fase A refund/dispute honesty: amount actually refunded this
   *  time, cumulative, and who sent it (manual desk vs provider). */
  refund_amount?: number | null;
  refunded_amount?: number | null;
  refund_source?: "manual" | "provider" | null;
  dispute_status?: string | null;
}

/** Bank destination shown in the order-created email so the buyer
 *  can pay without clicking first (acceptance 14). Supplied by
 *  orders.ts from cashier settings; never invented here. */
export interface CashierBankInfo {
  bankName?: string | null;
  accountNumber?: string | null;
  accountName?: string | null;
}

export interface CashierRenderOpts {
  payUrl: string;
  brand?: string;
  brandLogo?: string;
  accentColor?: string;
  bank?: CashierBankInfo | null;
  /** Contact address for cancelled/refund help copy; defaults to
   *  site.config contactEmail when the caller has none. */
  contactEmail?: string | null;
}

export interface CashierMessage { to: string; subject: string; html: string; text: string }
/** Transport boleh mengembalikan hasil mailer ({ messageId } bila
 *  Mailketing memberi message_id); pipeline ctx.email yang tidak
 *  mengembalikan apa-apa dicatat apa adanya sebagai null. */
export type EmailTransport = (msg: CashierMessage) => Promise<unknown>;

// Queue mechanics live in the ONE shared engine,
// src/lib/email-outbox.ts. Payment keeps its table, kinds, copy and
// recipients; callers import engine numbers from the engine owner.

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

// Copy rules (email contract 2026-12-22): subject carries the brand
// once, no [Payment] bracket; body is at most two sentences — the
// structured detail rows below it carry product/total/method/deadline
// so nothing important hides inside a sentence. Buyer mail never
// shows the order UUID or the raw seller plugin id; staff alerts
// name the buyer (name + email) and keep the order id the desk
// search needs. Greeting uses the buyer's first name when known.
const STAFF_KINDS: ReadonlySet<CashierEmailKind> = new Set([
  "proof-alert", "paid-alert", "fulfillment-failed",
]);

const firstName = (o: CashierOrderInfo): string =>
  (o.buyer_name ?? "").trim().split(/\s+/)[0] ?? "";

const buyerLabel = (o: CashierOrderInfo): string =>
  (o.buyer_name ?? "").trim() || (o.email ?? "").trim() || "A buyer";

const methodLabel = (o: CashierOrderInfo): string => {
  if (o.method === "bank-transfer") return "Bank transfer";
  if (o.method === "unselected") return "Not chosen yet";
  return o.method?.trim() ? "Bank transfer" : "";
};

interface DetailRow { label: string; value: string; href?: string }

function detailRows(
  kind: CashierEmailKind, o: CashierOrderInfo, opts: CashierRenderOpts, title: string,
): DetailRow[] {
  const staff = STAFF_KINDS.has(kind);
  const rows: DetailRow[] = [];
  if (staff) {
    rows.push({ label: "Buyer", value: buyerLabel(o) });
    if (o.email?.trim() && o.email.trim() !== buyerLabel(o))
      rows.push({ label: "Buyer email", value: o.email.trim(), href: `mailto:${o.email.trim()}` });
  }
  rows.push({ label: "Product", value: title });
  const showBreakdown = (kind === "order-created" || kind === "expiry-warning")
    && typeof o.amount_idr === "number" && (o.unique_code ?? 0) > 0
    && o.amount_idr !== o.total;
  if (showBreakdown) {
    rows.push({ label: "Price", value: formatIdr(o.amount_idr!) });
    rows.push({ label: "Unique code", value: `+${formatIdr(o.unique_code!)}` });
  }
  rows.push({
    label: kind === "order-created" || kind === "expiry-warning"
      ? "Total to transfer"
      : kind === "refund" ? "Refund amount" : "Total",
    value: formatIdr(kind === "refund" && o.refund_amount != null ? o.refund_amount : o.total),
  });
  const method = methodLabel(o);
  if (method) rows.push({ label: "Payment method", value: method });
  if ((kind === "order-created" || kind === "expiry-warning") && opts.bank?.accountNumber?.trim()) {
    if (opts.bank.bankName?.trim())
      rows.push({ label: "Transfer to", value: opts.bank.bankName.trim() });
    rows.push({ label: "Account number", value: opts.bank.accountNumber.trim() });
    if (opts.bank.accountName?.trim())
      rows.push({ label: "Account name", value: opts.bank.accountName.trim() });
  }
  if ((kind === "order-created" || kind === "expiry-warning") && o.expires_at)
    rows.push({ label: "Pay before", value: fullDateTime(o.expires_at) });
  if (kind === "expired" && o.expires_at)
    rows.push({ label: "Expired at", value: fullDateTime(o.expires_at) });
  if ((kind === "paid" || kind === "paid-alert") && o.paid_at)
    rows.push({ label: "Paid on", value: fullDateTime(o.paid_at) });
  if (kind === "proof-received")
    rows.push({ label: "Status", value: "Waiting for confirmation" });
  if (kind === "proof-rejected" && o.proof_reject_reason?.trim())
    rows.push({ label: "Reason", value: o.proof_reject_reason.trim() });
  if (staff) rows.push({ label: "Order ID", value: o.id });
  return rows;
}

const rowsHtml = (rows: DetailRow[]): string =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:20px 0;font-family:Helvetica,Arial,sans-serif;font-size:14px">`
  + rows.map((r) => {
      const value = r.href
        ? `<a href="${escapeHtml(r.href)}" style="color:#3f5244;text-decoration:underline">${escapeHtml(r.value)}</a>`
        : escapeHtml(r.value);
      return `<tr><td style="padding:7px 12px 7px 0;color:#5e5953;vertical-align:top;white-space:nowrap">${escapeHtml(r.label)}</td>`
        + `<td style="padding:7px 0;color:#1c1a18;vertical-align:top"><strong>${value}</strong></td></tr>`;
    }).join("")
  + `</table>`;

const rowsText = (rows: DetailRow[]): string =>
  rows.map((r) => `${r.label}: ${r.value}`).join("\n");

interface CashierCopy {
  subject: (title: string, brand: string) => string;
  heading: string;
  body: (o: CashierOrderInfo, ctx: { title: string; contactEmail: string; hasBank: boolean }) => string;
  cta: string;
}

const COPY: Record<CashierEmailKind, CashierCopy> = {
  "order-created": {
    subject: (t, b) => `${b} — complete your payment for ${t}`,
    heading: "Complete your payment",
    body: (o, ctx) => ctx.hasBank
      ? `Transfer exactly ${formatIdr(o.total)} to the account below${o.expires_at ? ` before ${fullDateTime(o.expires_at)}` : ""} — the unique code in the total identifies your payment.`
      : `Pay ${formatIdr(o.total)}${o.expires_at ? ` before ${fullDateTime(o.expires_at)}` : ""} using the payment page below.`,
    cta: "Open payment page",
  },
  "proof-received": {
    subject: (t, b) => `${b} — payment proof received for ${t}`,
    heading: "Payment proof received",
    body: () => `We received your transfer proof — please do not pay again. We will email you once it is confirmed.`,
    cta: "View order",
  },
  "proof-alert": {
    subject: (t, b) => `${b} — transfer proof waiting: ${t}`,
    heading: "Transfer proof waiting",
    body: (o) => `${buyerLabel(o)} submitted transfer proof for ${formatIdr(o.total)}. Mark it paid or reject it in the payment admin.`,
    cta: "Open payment admin",
  },
  "proof-rejected": {
    subject: (t, b) => `${b} — payment proof not accepted for ${t}`,
    heading: "Payment proof not accepted",
    body: (o) => o.proof_reject_reason?.trim()
      ? `Your proof was not accepted for the reason below. Upload a new proof of the exact total ${formatIdr(o.total)}.`
      : `Your proof was not accepted. Upload a clear proof showing the exact total ${formatIdr(o.total)}.`,
    cta: "Upload new proof",
  },
  paid: {
    subject: (t, b) => `${b} — Payment received for ${t}`,
    heading: "Payment received",
    body: (o) => `Thank you — we received ${formatIdr(o.total)}${o.paid_at ? ` on ${fullDateTime(o.paid_at)}` : ""}. ${o.outcome_line?.trim() || "This email is your receipt."}`,
    cta: "View order",
  },
  "paid-alert": {
    subject: (t, b) => `${b} — paid: ${t}`,
    heading: "Order paid",
    body: (o) => `${buyerLabel(o)} paid ${formatIdr(o.total)}. Fulfillment runs automatically; open the payment admin only if something looks wrong.`,
    cta: "Open payment admin",
  },
  refund: {
    // Honest copy (acceptance 14): the money is NOT back yet when
    // this sends — refund is manual bookkeeping + revoke, so the
    // subject/heading say "in progress", never "processed/refunded".
    subject: (t, b) => `${b} — refund in progress for ${t}`,
    heading: "Refund in progress",
    body: (o) => {
      const amount = o.refund_amount ?? o.total;
      const partial = amount < (o.amount_idr ?? o.total);
      const access = partial
        ? "Your access stays active"
        : "Access for this purchase has been removed";
      const how = o.refund_source === "provider"
        ? "It was sent back through the payment provider, so please allow time for it to reach your account."
        : `${MANUAL_REFUND_COPY.replace(/\.$/, "")}, so please allow time for it to reach your account.`;
      return `${access} and a ${partial ? "partial " : ""}refund of ${formatIdr(amount)} is being returned to you. ${how}`;
    },
    cta: "View order",
  },
  "expiry-warning": {
    subject: (t, b) => `${b} — your payment for ${t} expires soon`,
    heading: "Your payment expires soon",
    body: (o) => `Your order of ${formatIdr(o.total)} expires${o.expires_at ? ` ${fullDateTime(o.expires_at)}` : " soon"}. Pay before then so the order stays open.`,
    cta: "Complete payment",
  },
  expired: {
    subject: (t, b) => `${b} — order expired: ${t}`,
    heading: "Order expired",
    body: () => `This order has expired, so please do not pay it now. If you already transferred, upload your payment proof below instead of paying again.`,
    cta: "Upload payment proof",
  },
  cancelled: {
    subject: (t, b) => `${b} — order cancelled: ${t}`,
    heading: "Order cancelled",
    body: (o, ctx) => ctx.contactEmail
      ? `This order was cancelled and there is nothing to pay. If you already transferred, contact us at ${ctx.contactEmail} and we will help.`
      : `This order was cancelled and there is nothing to pay. If you already transferred, contact the admin and we will help.`,
    cta: "View order",
  },
  "fulfillment-failed": {
    subject: (t, b) => `${b} — fulfillment failed: ${t}`,
    heading: "Fulfillment failed",
    body: (o) => `${buyerLabel(o)} paid ${formatIdr(o.total)}, but fulfillment keeps failing. Retry it from the payment admin.`,
    cta: "Open payment admin",
  },
};

export function renderCashierEmail(
  kind: CashierEmailKind, order: CashierOrderInfo,
  opts: CashierRenderOpts,
): { subject: string; html: string; text: string } {
  const title = order.product_title?.trim() || "Purchase";
  const brand = opts.brand?.trim() || siteConfig.community.name;
  const contactEmail = opts.contactEmail?.trim() || siteConfig.contactEmail;
  const c = COPY[kind];
  const body = c.body(order, {
    title, contactEmail, hasBank: !!opts.bank?.accountNumber?.trim(),
  });
  const rows = detailRows(kind, order, opts, title);
  const staff = STAFF_KINDS.has(kind);
  const greeting = !staff && firstName(order) ? `Hi ${firstName(order)},` : "";
  // Cancelled help address is a mailto hyperlink in HTML, never a
  // bare address the reader must copy (body text keeps it readable).
  const bodyHtmlText = kind === "cancelled" && contactEmail
    ? escapeHtml(body).replace(
        escapeHtml(contactEmail),
        `<a href="mailto:${escapeHtml(contactEmail)}" style="color:#3f5244;text-decoration:underline">${escapeHtml(contactEmail)}</a>`,
      )
    : escapeHtml(body);
  const reason = staff
    ? `You received this because you handle payments for ${brand}.`
    : `You received this because of a purchase at ${brand}.`;
  const html = renderTemplate({
    brand, brandLogo: opts.brandLogo, accentColor: opts.accentColor,
    heading: c.heading,
    preheader: body,
    footerReason: reason,
    bodyHtml: (greeting
      ? `<p style="font-size:16px;line-height:1.6;margin:0 0 8px">${escapeHtml(greeting)}</p>`
      : "")
      + `<p style="font-size:16px;line-height:1.6;margin:0">${bodyHtmlText}</p>`
      + rowsHtml(rows),
    ctaLabel: c.cta,
    ctaUrl: opts.payUrl,
    // Brand link follows the pay URL's own origin; a relative
    // payUrl now fails the template link guard instead of
    // silently branding the mail with the production host.
    brandUrl: /^https:\/\//.test(opts.payUrl)
      ? opts.payUrl.replace(/^(https:\/\/[^/]+).*$/, "$1")
      : undefined,
  });
  // Text structure: block 1 heading (+ greeting), block 2 the
  // ≤2-sentence body, then detail rows, CTA link, footer reason.
  const text = [
    greeting ? `${c.heading}\n${greeting}` : c.heading,
    body,
    rowsText(rows),
    `${c.cta}: ${opts.payUrl}`,
    reason,
  ].join("\n\n");
  return { subject: c.subject(title, brand), html, text };
}

// --- Outbox -------------------------------------------------------------
/** Payment's parameters for the shared engine: own table, no stale
 *  gate (money mail stays relevant), priority by kind. */
const cashierOutbox: EmailOutboxConfig = {
  table: "payment_email_outbox",
  drainLogTable: "payment_email_drain_log",
  recipientColumn: "recipient",
  scopeName: "payment",
  // Drain-time link guard expects this environment's origin —
  // the one origin door, dynamically imported like orders.ts
  // imports the brand reader (no static plugin cycle).
  expectedOrigin: () => import("../../community/src/email")
    .then((m) => m.resolveOrigin())
    .catch(() => `https://${siteConfig.domain.replace(/^www\./, "")}`),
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
/** The one dedupe-key shape; orders.ts pre-checks it before
 *  rotating a guest token so a replay never kills the emailed
 *  link (Batch K). */
export function cashierDedupeKey(
  kind: CashierEmailKind, orderId: string, recipient: string,
  dedupeSuffix?: string,
): string {
  return `${kind}:${orderId}:${recipient.trim().toLowerCase()}`
    + (dedupeSuffix ? `:${dedupeSuffix}` : "");
}

export async function enqueueCashierEmail(db: any, input: {
  kind: CashierEmailKind;
  order: CashierOrderInfo;
  recipient: string;
  payUrl: string;
  /** Extra dedupe discriminator (e.g. proof claimed_at, token rotation). */
  dedupeSuffix?: string;
  /** Seller outcome line, loaded into the paid receipt body. */
  outcomeLine?: string;
  brand?: string; brandLogo?: string; accentColor?: string;
  bank?: CashierBankInfo | null;
  contactEmail?: string | null;
}): Promise<boolean> {
  const recipient = (input.recipient ?? "").trim();
  if (!recipient || !recipient.includes("@")) return false;
  await ensureCashierEmailTable(db);
  const rendered = renderCashierEmail(input.kind,
    input.outcomeLine ? { ...input.order, outcome_line: input.outcomeLine } : input.order,
    { payUrl: input.payUrl, brand: input.brand, brandLogo: input.brandLogo,
      accentColor: input.accentColor, bank: input.bank, contactEmail: input.contactEmail });
  const dedupe = cashierDedupeKey(
    input.kind, input.order.id, recipient, input.dedupeSuffix);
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
export async function cashierOutboxStatus(
  db: any, opts: { heldPage?: number } = {},
): Promise<CashierOutboxStatus> {
  await ensureCashierEmailTable(db);
  return outboxStatus(db, cashierOutbox, opts);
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
