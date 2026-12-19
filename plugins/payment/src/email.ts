// Cashier email: payment owns every money-status email (order created,
// proof, paid receipt, refund, expiry, cancelled) and its outbox.
// Physical transport is the host email capability (Mailketing via
// ctx.email) injected by plugin.ts cron / configurePaymentCore —
// payment never builds its own transport, and enqueueing never blocks
// a money transition. Sellers never send money email: onPaid only
// returns one declarative outcome line for payment's receipt.
import { escapeHtml, formatIdr, fullDateTime } from "./format";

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

/** Slice B (kontrak tulang §3.3): timeout berjenjang di bawah hook
 *  cron 5 detik, batch kecil terukur-aman (latensi belum terukur
 *  live): 5/menit, deadline mulai-kiriman, timeout per kiriman.
 *  Helper kecil ini sengaja lokal — payment tidak mengimpor
 *  community, dua plugin tetap mandiri. */
export const CASHIER_DRAIN_BATCH = 5;
export const CASHIER_SEND_TIMEOUT_MS = 2000;
export const CASHIER_DRAIN_BUDGET_MS = 2500;
export const CASHIER_RECLAIM_MINUTES = 10;

export type CashierErrorClass = "permanent" | "transient";
/** Permanen (token/alamat/konfigurasi) parkir failed sekali, tidak
 *  membakar retry; transien (408/429/5xx/jaringan/tak dikenal)
 *  retry backoff, tidak langsung failed. */
export function classifyCashierError(e: unknown): CashierErrorClass {
  const err = e as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
  const message = e instanceof Error ? e.message : String(e ?? "");
  const http = [err?.status, err?.statusCode, err?.code]
    .map((v) => (typeof v === "number" ? v : NaN)).find((v) => v >= 100 && v < 600)
    ?? Number(message.match(/\bHTTP\s+(\d{3})\b/i)?.[1] ?? NaN);
  if (http === 408 || http === 429 || http >= 500) return "transient";
  if ([400, 401, 403, 404, 410, 422].includes(http)) return "permanent";
  if (/invalid[^.]{0,40}(e-?mail|recipient|address)|recipient[^.]{0,40}invalid|e-?mail[^.]{0,40}(required|is required)|not configured|token is required|unauthori[sz]ed|forbidden|invalid token|sender email[^.]{0,40}required/i.test(message))
    return "permanent";
  return "transient";
}
export function extractCashierMessageId(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  for (const key of ["messageId", "message_id", "id"]) {
    const v = r[key];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 200);
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  const data = r.data as Record<string, unknown> | undefined;
  if (data && typeof data === "object") return extractCashierMessageId(data);
  return null;
}
class CashierSendTimeoutError extends Error {
  constructor(ms: number) { super(`send timed out after ${ms}ms; delivery unknown`); }
}
async function sendWithTimeout<T>(send: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      send(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new CashierSendTimeoutError(ms)), ms); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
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
  const html = `<!doctype html><html><body style="margin:0;background:#f4f0e8;font-family:Georgia,serif;color:#1c1a18">`
    + `<div style="max-width:560px;margin:0 auto;padding:32px 24px">`
    + `<h1 style="font-size:26px;line-height:1.25;margin:8px 0 16px">${escapeHtml(c.heading)}</h1>`
    + `<p style="font-size:16px;line-height:1.6">${escapeHtml(body)}</p>`
    + `<p style="margin:28px 0"><a href="${escapeHtml(opts.payUrl)}" style="background:#3f5244;color:#fbf9f5;padding:12px 22px;border-radius:4px;text-decoration:none;font-family:Helvetica,Arial,sans-serif;font-size:15px">${escapeHtml(c.cta)}</a></p>`
    + `<p style="font-size:13px;color:#5e5953">Or open: ${escapeHtml(opts.payUrl)}</p>`
    + `<p style="font-size:12px;color:#5e5953">Order ${escapeHtml(order.id)}</p>`
    + `</div></body></html>`;
  const text = `${c.heading}\n\n${body}\n\n${c.cta}: ${opts.payUrl}\n\nOrder ${order.id}`;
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
  // Slice B migrasi aditif aman: message_id per baris + log drain
  // terakhir. Idempoten via pragma, kolom nullable, baris lama utuh.
  const cols = await db.prepare("PRAGMA table_info(payment_email_outbox)").all()
    .catch(() => ({ results: [] as any[] }));
  const names = new Set((cols.results ?? []).map((c: any) => String(c.name)));
  if (names.size && !names.has("message_id"))
    await db.prepare("ALTER TABLE payment_email_outbox ADD COLUMN message_id TEXT").run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS payment_email_drain_log (
       id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
       sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
       retried INTEGER NOT NULL DEFAULT 0, stale INTEGER NOT NULL DEFAULT 0)`,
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
  /** Seller outcome line, loaded into the paid receipt body. */
  outcomeLine?: string;
}): Promise<boolean> {
  const recipient = (input.recipient ?? "").trim();
  if (!recipient || !recipient.includes("@")) return false;
  await ensureCashierEmailTable(db);
  const rendered = renderCashierEmail(input.kind,
    input.outcomeLine ? { ...input.order, outcome_line: input.outcomeLine } : input.order,
    { payUrl: input.payUrl });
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
  if ((res.meta?.changes ?? 0) > 0) return true;
  // Dedupe tidak mengunci selamanya (kontrak §3.6): transisi uang
  // yang sama sesudah baris parkir failed menghidupkan baris itu
  // dengan isi segar. Pending/sending/sent tetap no-op.
  const revived = await db.prepare(
    `UPDATE payment_email_outbox
        SET status = 'pending', attempts = 0, scheduled_at = ?,
            claimed_at = NULL, last_error = NULL,
            subject = ?, html = ?, text = ?
      WHERE dedupe_key = ? AND status = 'failed'`,
  ).bind(now, rendered.subject, rendered.html, rendered.text, dedupe).run();
  return (revived.meta?.changes ?? 0) > 0;
}

export const CASHIER_EMAIL_MAX_ATTEMPTS = 5;

/** Drain due outbox rows through the injected transport (ctx.email).
 *  Claim is atomic per row; stale 'sending' rows are reclaimed with
 *  attempts naik. Payment/order email selalu relevan (keputusan
 *  Henry §8): tidak ada gerbang basi >48 jam di outbox ini.
 *  Alert gagal = log keras + permukaan status owner, bukan email. */
export async function drainCashierEmails(
  db: any, transport: EmailTransport,
  opts: { limit?: number; now?: Date; sendTimeoutMs?: number; budgetMs?: number } = {},
): Promise<{ sent: number; failed: number; retried: number; stale: number; timedOut: number }> {
  await ensureCashierEmailTable(db);
  const startedAt = opts.now ?? new Date();
  const sendTimeoutMs = opts.sendTimeoutMs ?? CASHIER_SEND_TIMEOUT_MS;
  const budgetMs = opts.budgetMs ?? CASHIER_DRAIN_BUDGET_MS;
  const staleBefore = new Date(startedAt.getTime() - CASHIER_RECLAIM_MINUTES * 60_000).toISOString();
  let sent = 0, failed = 0, retried = 0, timedOut = 0;
  // Reclaim basi dulu: attempts naik; yang habis parkir failed.
  const reclaimedFailed = await db.prepare(
    `UPDATE payment_email_outbox SET status = 'failed', attempts = attempts + 1,
        last_error = 'stuck in sending; reclaimed as failed'
      WHERE status = 'sending' AND claimed_at IS NOT NULL AND claimed_at < ?
        AND attempts + 1 >= ? RETURNING id, kind`,
  ).bind(staleBefore, CASHIER_EMAIL_MAX_ATTEMPTS).all().catch(() => ({ results: [] as any[] }));
  for (const row of reclaimedFailed.results ?? []) {
    failed++;
    console.error(JSON.stringify({ event: "email_outbox_failed", scope: "payment",
      outbox_id: row.id, kind: row.kind, error: "stuck in sending; reclaimed as failed" }));
  }
  await db.prepare(
    `UPDATE payment_email_outbox SET status = 'pending', attempts = attempts + 1,
        last_error = 'stuck in sending; reclaimed', scheduled_at = ?, claimed_at = NULL
      WHERE status = 'sending' AND claimed_at IS NOT NULL AND claimed_at < ?`,
  ).bind(startedAt.toISOString(), staleBefore).run().catch(() => {});
  const rows = await db.prepare(
    `SELECT * FROM payment_email_outbox
      WHERE status = 'pending' AND scheduled_at <= ?
      ORDER BY created_at ASC LIMIT ?`,
  ).bind(startedAt.toISOString(),
    Math.min(CASHIER_DRAIN_BATCH, Math.max(1, opts.limit ?? CASHIER_DRAIN_BATCH))).all();
  for (const row of rows.results ?? []) {
    if (Date.now() - startedAt.getTime() > budgetMs) break;
    const claim = await db.prepare(
      `UPDATE payment_email_outbox SET status = 'sending', claimed_at = ?
        WHERE id = ? AND status = 'pending'`,
    ).bind(new Date().toISOString(), row.id).run();
    if ((claim.meta?.changes ?? 0) === 0) continue;
    try {
      const result = await sendWithTimeout(
        () => transport({ to: row.recipient, subject: row.subject, html: row.html, text: row.text }),
        sendTimeoutMs);
      await db.prepare(
        `UPDATE payment_email_outbox
            SET status = 'sent', sent_at = ?, message_id = ?, last_error = NULL
          WHERE id = ? AND status = 'sending'`,
      ).bind(new Date().toISOString(), extractCashierMessageId(result), row.id).run();
      sent++;
    } catch (e) {
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      if (e instanceof CashierSendTimeoutError) {
        // Hasil tak diketahui: tetap 'sending', reclaim basi yang
        // menaikkan attempts. Retry seketika = risiko duplikat.
        timedOut++; retried++;
        console.error(JSON.stringify({ event: "email_send_timeout_unknown", scope: "payment",
          outbox_id: row.id, kind: row.kind }));
        continue;
      }
      const attempts = (row.attempts ?? 0) + 1;
      if (classifyCashierError(e) === "permanent" || attempts >= CASHIER_EMAIL_MAX_ATTEMPTS) {
        await db.prepare(
          "UPDATE payment_email_outbox SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?",
        ).bind(attempts, message, row.id).run();
        failed++;
        console.error(JSON.stringify({ event: "email_outbox_failed", scope: "payment",
          outbox_id: row.id, kind: row.kind, error: message }));
      } else {
        const next = new Date(Date.now() + Math.min(60, 2 ** attempts) * 60_000).toISOString();
        await db.prepare(
          `UPDATE payment_email_outbox SET status = 'pending', attempts = ?,
             last_error = ?, scheduled_at = ?, claimed_at = NULL WHERE id = ?`,
        ).bind(attempts, message, next, row.id).run();
        retried++;
      }
    }
  }
  await db.prepare(
    `INSERT INTO payment_email_drain_log (id, started_at, finished_at, sent, failed, retried, stale)
     VALUES (?, ?, ?, ?, ?, ?, 0)`,
  ).bind(crypto.randomUUID(), startedAt.toISOString(), new Date().toISOString(),
    sent, failed, retried).run().catch(() => {});
  return { sent, failed, retried, stale: 0, timedOut };
}

/** Requeue owner: failed kembali pending, attempts nol. id kosong =
 *  semua failed. Dedupe_key tetap — baris sama hidup lagi. */
export async function requeueCashierOutbox(db: any, id?: string): Promise<number> {
  await ensureCashierEmailTable(db);
  const now = new Date().toISOString();
  const res = id
    ? await db.prepare(
        `UPDATE payment_email_outbox
            SET status = 'pending', attempts = 0, scheduled_at = ?,
                claimed_at = NULL, last_error = NULL
          WHERE id = ? AND status = 'failed'`,
      ).bind(now, id).run()
    : await db.prepare(
        `UPDATE payment_email_outbox
            SET status = 'pending', attempts = 0, scheduled_at = ?,
                claimed_at = NULL, last_error = NULL
          WHERE status = 'failed'`,
      ).bind(now).run();
  return res.meta?.changes ?? 0;
}

export interface CashierOutboxStatus {
  counts: Record<string, number>;
  oldestPendingAt: string | null;
  oldestPendingAgeHours: number | null;
  lastDrain: { started_at: string; sent: number; failed: number; retried: number; stale: number } | null;
  held: { id: string; kind: string; email: string; status: string; attempts: number; created_at: string; last_error: string | null }[];
  /** Pending >48 jam: payment tetap relevan, ini daftar persis yang
   *  akan terkirim drain berikutnya (gerbang §8). */
  relevantOld: { id: string; kind: string; email: string; created_at: string }[];
  /** Sent in the last 7 days per kind — where the credit goes. */
  sentLast7Days: { kind: string; n: number }[];
}

/** Status outbox payment untuk permukaan owner di Manage. */
export async function cashierOutboxStatus(db: any): Promise<CashierOutboxStatus> {
  await ensureCashierEmailTable(db);
  const countRows = await db.prepare(
    `SELECT status, COUNT(*) AS n, MIN(created_at) AS oldest
       FROM payment_email_outbox GROUP BY status`,
  ).all();
  const counts: Record<string, number> = { pending: 0, sending: 0, sent: 0, failed: 0, stale: 0 };
  let oldestPendingAt: string | null = null;
  for (const r of countRows.results ?? []) {
    counts[r.status] = Number(r.n);
    if (r.status === "pending") oldestPendingAt = r.oldest;
  }
  const lastDrain = await db.prepare(
    `SELECT started_at, sent, failed, retried, stale FROM payment_email_drain_log
      ORDER BY started_at DESC LIMIT 1`,
  ).first().catch(() => null);
  const held = await db.prepare(
    `SELECT id, kind, recipient AS email, status, attempts, created_at, last_error
       FROM payment_email_outbox WHERE status = 'failed'
      ORDER BY created_at ASC LIMIT 50`,
  ).all();
  const relevantOld = await db.prepare(
    `SELECT id, kind, recipient AS email, created_at FROM payment_email_outbox
      WHERE status = 'pending' AND created_at <= ?
      ORDER BY created_at ASC LIMIT 50`,
  ).bind(new Date(Date.now() - 48 * 3600 * 1000).toISOString()).all();
  const sent7 = await db.prepare(
    `SELECT kind, COUNT(*) AS n FROM payment_email_outbox
      WHERE status = 'sent' AND sent_at IS NOT NULL AND sent_at >= ?
      GROUP BY kind ORDER BY n DESC, kind ASC`,
  ).bind(new Date(Date.now() - 7 * 86400000).toISOString()).all()
    .catch(() => ({ results: [] as any[] }));
  return {
    sentLast7Days: (sent7.results ?? []).map((r: any) => ({ kind: r.kind, n: Number(r.n) })),
    counts, oldestPendingAt,
    oldestPendingAgeHours: oldestPendingAt
      ? Math.round((Date.now() - new Date(oldestPendingAt).getTime()) / 360000) / 10 : null,
    lastDrain: lastDrain ?? null,
    held: held.results ?? [], relevantOld: relevantOld.results ?? [],
  };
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
