// The ONE email outbox engine (Batch 1, kontrak notifikasi/email).
// Community and payment each keep their own table, kinds, copy and
// recipients — one door per domain does not change — but enqueue /
// dedupe / drain claim-retry-reclaim / status / requeue / classify /
// template / pipeline transport / cron self-heal live here
// exactly once. Domain differences are parameters (scope, stale
// gate, alert hook, priority), never a copied engine.
//
// Capacity, measured-safe by construction: each outbox drains at
// most OUTBOX_DRAIN_BATCH rows per cron minute, so the two outboxes
// together cap at 40/minute (contract floor: >=30/minute total).
// Sends stay sequential because the Mailketing messageId seam is a
// single last-delivery slot matched on recipient+subject. A new
// send never starts after OUTBOX_DRAIN_BUDGET_MS, and one send is
// capped at OUTBOX_SEND_TIMEOUT_MS — above the mailer's 10s fetch
// abort and the 15s email:deliver hook, so a slow-but-delivered
// mail is recorded, not raced into a duplicate. Worst case a drain
// ends at 32s + 12s = 44s, inside the 50s cron hook with room for
// the non-email sweeps. Actual throughput is min(batch, budget /
// real Mailketing latency); the budget gate, not hope, enforces it.
import { escapeHtml } from "./format";
import { clampLimit, pageMeta } from "./pagination";

export interface OutboxDb {
  prepare: (sql: string) => any;
}

export type EmailSendFn = (msg: {
  to: string; subject: string; html: string; text: string;
}) => Promise<unknown>;

export interface DrainResult {
  sent: number; failed: number; retried: number; stale: number; timedOut: number;
}

export interface OutboxStatus {
  counts: Record<string, number>;
  oldestPendingAt: string | null;
  oldestPendingAgeHours: number | null;
  lastDrain: { started_at: string; sent: number; failed: number; retried: number; stale: number } | null;
  /** Parked rows (failed/stale), one page (default 50) — pair with
   *  heldTotal/heldPage/heldPages, never read as the whole list. */
  held: { id: string; kind: string; email: string; status: string; attempts: number; created_at: string; last_error: string | null }[];
  /** Exact held count + clamped page meta (pagination phase 3). */
  heldTotal: number;
  heldPage: number;
  heldPages: number;
  /** Pending >48h rows that stay relevant and send next drain,
   *  one page; relevantOldTotal is the exact count. */
  relevantOld: { id: string; kind: string; email: string; created_at: string }[];
  relevantOldTotal: number;
  relevantOldPage: number;
  relevantOldPages: number;
  /** Sent in the last 7 days per kind — where the credit goes. */
  sentLast7Days: { kind: string; n: number }[];
}

/** One backoff/reclaim/timeout number for every outbox. */
export const OUTBOX_MAX_ATTEMPTS = 5;
export const OUTBOX_DRAIN_BATCH = 20;
export const OUTBOX_SEND_TIMEOUT_MS = 12_000;
export const OUTBOX_DRAIN_BUDGET_MS = 32_000;
export const OUTBOX_RECLAIM_MINUTES = 15;
/** Non-transactional mail older than this is held as 'stale'
 *  instead of being sent blind after a long outage. */
export const OUTBOX_STALE_AFTER_MS = 48 * 3600 * 1000;

/** Retry backoff minutes by attempt count (unit-tested). */
export function backoffMinutes(attempts: number): number {
  return Math.min(60, 5 * 2 ** Math.max(0, attempts - 1));
}

export type EmailErrorClass = "permanent" | "transient";
/** Permanent = retry cannot help until the owner fixes the cause
 *  (bad token, invalid address, not configured): park 'failed'
 *  once, never burn retries. Transient (timeout, network,
 *  408/429/5xx, unknown) retries with backoff. */
export function classifyEmailError(e: unknown): EmailErrorClass {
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

/** messageId exactly as the transport returned it; a pipeline that
 *  returns nothing records null, never an invented id. */
export function extractMessageId(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  for (const key of ["messageId", "message_id", "id"]) {
    const v = r[key];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 200);
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  const data = r.data as Record<string, unknown> | undefined;
  if (data && typeof data === "object") return extractMessageId(data);
  return null;
}


/** The one warm-paper template wrapper for every queued email.
 *  Callers supply already-escaped bodyHtml/footerHtml; heading,
 *  brand, CTA label and URL are escaped here. The plain-text
 *  projection is rendered from the same copy by the caller and
 *  stored beside the HTML; the Mailketing payload carries one
 *  content field, so html wins there and text is the fallback
 *  for text-only mail (see mailer.ts) — consistent, not discarded
 *  silently. */
export function renderEmailTemplate(opts: {
  brand?: string;
  brandLogo?: string;
  accentColor?: string;
  heading: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  afterCtaHtml?: string;
  footerHtml?: string | null;
}): string {
  return `<!doctype html><html><body style="margin:0;background:#f4f0e8;font-family:Georgia,serif;color:#1c1a18">
<div style="max-width:560px;margin:0 auto;padding:32px 24px">
${opts.brandLogo ? `<img src="${escapeHtml(opts.brandLogo)}" alt="" width="48" height="48" style="border-radius:10px;object-fit:cover" />\n` : ""}${opts.brand ? `<p style="letter-spacing:.14em;font-size:12px;text-transform:uppercase;color:${opts.accentColor && /^#[0-9a-fA-F]{6}$/.test(opts.accentColor) ? opts.accentColor : "#5e5953"}">${escapeHtml(opts.brand)}</p>\n` : ""}<h1 style="font-size:26px;line-height:1.25;margin:8px 0 16px">${escapeHtml(opts.heading)}</h1>
${opts.bodyHtml}
<p style="margin:28px 0"><a href="${escapeHtml(opts.ctaUrl)}" style="background:${opts.accentColor && /^#[0-9a-fA-F]{6}$/.test(opts.accentColor) ? opts.accentColor : "#3f5244"};color:#fbf9f5;padding:12px 22px;border-radius:4px;text-decoration:none;font-family:Helvetica,Arial,sans-serif;font-size:15px">${escapeHtml(opts.ctaLabel)}</a></p>
<p style="font-size:13px;color:#5e5953">Or open: ${escapeHtml(opts.ctaUrl)}</p>
${opts.afterCtaHtml ? `${opts.afterCtaHtml}\n` : ""}${opts.footerHtml ? `${opts.footerHtml}\n` : ""}</div></body></html>`;
}

class SendTimeoutError extends Error {
  constructor(ms: number) { super(`send timed out after ${ms}ms; delivery unknown`); }
}
/** Timeout race: the outcome is unknown, so the caller must NOT
 *  retry at once (duplicate risk) — the row stays 'sending' and
 *  the stale reclaim raises attempts. */
async function sendWithTimeout<T>(send: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      send(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SendTimeoutError(ms)), ms); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

export interface EmailOutboxConfig {
  table: string;
  drainLogTable: string;
  /** Recipient column name ('email' community, 'recipient' payment). */
  recipientColumn: string;
  /** Log scope name ('community' | 'payment'). */
  scopeName: string;
  /** Row scope filter, e.g. community_id = ?. */
  scope?: { column: string; value: string };
  /** When set, pending rows older than OUTBOX_STALE_AFTER_MS are
   *  held 'stale' unless this SQL fragment (no binds) exempts them,
   *  e.g. "category = 'transactional'". Absent = no stale gate. */
  staleGateExemptWhere?: string;
  /** SQL fragment (no binds) selecting which pending >48h rows are
   *  listed as relevantOld. Default: all of them. */
  relevantOldWhere?: string;
  /** Failure alert hook; default is the loud structured log. */
  onFailed?: (row: { id: string; kind: string }, message: string) => Promise<void>;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`email-outbox: bad identifier ${name}`);
  return name;
}
const scopeWhere = (cfg: EmailOutboxConfig) =>
  cfg.scope ? `${ident(cfg.scope.column)} = ?` : "1 = 1";
const scopeBinds = (cfg: EmailOutboxConfig): unknown[] =>
  cfg.scope ? [cfg.scope.value] : [];

async function alertFailed(
  cfg: EmailOutboxConfig, row: { id: string; kind: string }, message: string,
): Promise<void> {
  if (cfg.onFailed) return cfg.onFailed(row, message);
  console.error(JSON.stringify({ event: "email_outbox_failed", scope: cfg.scopeName,
    outbox_id: row.id, kind: row.kind, error: message }));
}

/** Enqueue one row; the dedupe key makes replays no-ops. A replay
 *  after the row parked failed/stale revives that same row with
 *  fresh content AND a fresh created_at — without the created_at
 *  refresh a revived stale row would be re-held by the stale gate
 *  forever (the old requeue loop). Pending/sending/sent stay
 *  no-ops. Returns true when a row was queued or revived. */
export async function enqueueOutboxRow(
  db: OutboxDb, cfg: EmailOutboxConfig,
  input: {
    dedupeKey: string;
    priority: number;
    /** Domain columns: kind, recipient, subject, html, text, … */
    fields: Record<string, unknown>;
    /** Columns refreshed on revive; defaults to fields. */
    reviveFields?: Record<string, unknown>;
    now?: Date;
  },
): Promise<boolean> {
  const table = ident(cfg.table);
  const now = (input.now ?? new Date()).toISOString();
  const cols = Object.keys(input.fields).map(ident);
  const res = await db.prepare(
    `INSERT OR IGNORE INTO ${table}
       (id, ${cols.join(", ")}, status, attempts, dedupe_key,
        scheduled_at, created_at, priority)
     VALUES (?, ${cols.map(() => "?").join(", ")}, 'pending', 0, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), ...cols.map((c) => input.fields[c]),
    input.dedupeKey, now, now, input.priority).run() as { meta?: { changes?: number } };
  if ((res.meta?.changes ?? 0) > 0) return true;
  const revive = input.reviveFields ?? input.fields;
  const reviveCols = Object.keys(revive).map(ident);
  const revived = await db.prepare(
    `UPDATE ${table}
        SET status = 'pending', attempts = 0, scheduled_at = ?,
            created_at = ?, claimed_at = NULL, last_error = NULL,
            priority = ?${reviveCols.map((c) => `, ${c} = ?`).join("")}
      WHERE ${scopeWhere(cfg)} AND dedupe_key = ?
        AND status IN ('failed', 'stale')`,
  ).bind(now, now, input.priority,
    ...reviveCols.map((c) => revive[c]),
    ...scopeBinds(cfg), input.dedupeKey).run() as { meta?: { changes?: number } };
  return (revived.meta?.changes ?? 0) > 0;
}

/** Drain due rows, one recipient per send. Each row is claimed
 *  atomically (pending -> sending) so overlapping cron runs never
 *  double-send; failures retry with backoff, then park failed. */
export async function drainOutboxRows(
  db: OutboxDb, cfg: EmailOutboxConfig, send: EmailSendFn,
  opts: { limit?: number; now?: Date; sendTimeoutMs?: number; budgetMs?: number } = {},
): Promise<DrainResult> {
  const table = ident(cfg.table);
  const recipient = ident(cfg.recipientColumn);
  const startedAt = opts.now ?? new Date();
  const sendTimeoutMs = opts.sendTimeoutMs ?? OUTBOX_SEND_TIMEOUT_MS;
  const budgetMs = opts.budgetMs ?? OUTBOX_DRAIN_BUDGET_MS;
  // Stale gate BEFORE any send: old non-exempt mail is held, not
  // sent blind. It stays visible in status and owner-requeueable.
  let stale = 0;
  if (cfg.staleGateExemptWhere) {
    const staleCutoff = new Date(startedAt.getTime() - OUTBOX_STALE_AFTER_MS).toISOString();
    const staleRes = await db.prepare(
      `UPDATE ${table}
          SET status = 'stale', last_error = 'stale >48h; held by first-drain gate'
        WHERE ${scopeWhere(cfg)} AND status = 'pending'
          AND NOT (${cfg.staleGateExemptWhere}) AND created_at <= ?`,
    ).bind(...scopeBinds(cfg), staleCutoff).run() as { meta?: { changes?: number } };
    stale = staleRes.meta?.changes ?? 0;
    if (stale) console.log(JSON.stringify({
      event: "email_outbox_stale_held", scope: cfg.scopeName, stale }));
  }
  // Reclaim rows stuck in 'sending' (isolate died / send timed out
  // with unknown outcome): attempts rise, so a poison row still
  // parks failed after OUTBOX_MAX_ATTEMPTS. COALESCE covers rows
  // claimed without a claimed_at stamp — they reclaim too.
  const reclaimBefore = new Date(
    startedAt.getTime() - OUTBOX_RECLAIM_MINUTES * 60_000).toISOString();
  const reclaimedFailed = await db.prepare(
    `UPDATE ${table} SET status = 'failed', attempts = attempts + 1,
        last_error = 'stuck in sending; reclaimed as failed'
      WHERE ${scopeWhere(cfg)} AND status = 'sending' AND attempts + 1 >= ?
        AND COALESCE(claimed_at, scheduled_at) <= ? RETURNING id, kind`,
  ).bind(...scopeBinds(cfg), OUTBOX_MAX_ATTEMPTS, reclaimBefore)
    .all().catch(() => ({ results: [] as any[] }));
  await db.prepare(
    `UPDATE ${table} SET status = 'pending', attempts = attempts + 1,
        last_error = 'stuck in sending; reclaimed', scheduled_at = ?, claimed_at = NULL
      WHERE ${scopeWhere(cfg)} AND status = 'sending'
        AND COALESCE(claimed_at, scheduled_at) <= ?`,
  ).bind(startedAt.toISOString(), ...scopeBinds(cfg), reclaimBefore)
    .run().catch(() => {});
  let sent = 0, failed = 0, retried = 0, timedOut = 0;
  for (const row of reclaimedFailed.results ?? []) {
    failed++;
    await alertFailed(cfg, row, "stuck in sending; reclaimed as failed");
  }
  const rows = await db.prepare(
    `SELECT id, ${recipient} AS recipient, subject, html, text, attempts, kind
       FROM ${table}
      WHERE ${scopeWhere(cfg)} AND status = 'pending' AND scheduled_at <= ?
      ORDER BY COALESCE(priority, 2) ASC, created_at ASC LIMIT ?`,
  ).bind(...scopeBinds(cfg), startedAt.toISOString(),
    Math.min(OUTBOX_DRAIN_BATCH, Math.max(1, opts.limit ?? OUTBOX_DRAIN_BATCH))).all();
  for (const row of rows.results ?? []) {
    // Deadline: never start a send that cannot finish in the hook.
    if (Date.now() - startedAt.getTime() > budgetMs) break;
    const claim = await db.prepare(
      `UPDATE ${table} SET status = 'sending', claimed_at = ?
        WHERE id = ? AND status = 'pending'`,
    ).bind(new Date().toISOString(), row.id).run() as { meta?: { changes?: number } };
    if (!claim.meta?.changes) continue;
    try {
      const result = await sendWithTimeout(
        () => send({ to: row.recipient, subject: row.subject, html: row.html, text: row.text }),
        sendTimeoutMs);
      await db.prepare(
        `UPDATE ${table}
            SET status = 'sent', sent_at = ?, message_id = ?, last_error = NULL
          WHERE id = ? AND status = 'sending'`,
      ).bind(new Date().toISOString(), extractMessageId(result), row.id).run();
      sent++;
    } catch (e) {
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      if (e instanceof SendTimeoutError) {
        // Outcome unknown: leave 'sending'; the reclaim raises
        // attempts. An immediate retry risks a duplicate.
        timedOut++; retried++;
        console.error(JSON.stringify({ event: "email_send_timeout_unknown",
          scope: cfg.scopeName, outbox_id: row.id, kind: row.kind }));
        continue;
      }
      const attempts = (row.attempts ?? 0) + 1;
      if (classifyEmailError(e) === "permanent" || attempts >= OUTBOX_MAX_ATTEMPTS) {
        await db.prepare(
          `UPDATE ${table} SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?`,
        ).bind(attempts, message, row.id).run();
        failed++;
        await alertFailed(cfg, row, message);
      } else {
        await db.prepare(
          `UPDATE ${table} SET status = 'pending', attempts = ?,
             last_error = ?, scheduled_at = ?, claimed_at = NULL WHERE id = ?`,
        ).bind(attempts, message,
          new Date(Date.now() + backoffMinutes(attempts) * 60_000).toISOString(),
          row.id).run();
        retried++;
      }
    }
  }
  const result = { sent, failed, retried, stale, timedOut };
  await db.prepare(
    `INSERT INTO ${ident(cfg.drainLogTable)}
       (id, started_at, finished_at, sent, failed, retried, stale)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), startedAt.toISOString(), new Date().toISOString(),
    sent, failed, retried, stale).run().catch(() => {});
  return result;
}

/** Owner requeue: failed/stale rows back to pending, attempts
 *  zero, created_at refreshed so the stale gate cannot re-hold
 *  them in a pending -> stale -> pending loop. Empty id = all. */
export async function requeueOutboxRows(
  db: OutboxDb, cfg: EmailOutboxConfig, id?: string,
): Promise<number> {
  const now = new Date().toISOString();
  const res = await db.prepare(
    `UPDATE ${ident(cfg.table)}
        SET status = 'pending', attempts = 0, scheduled_at = ?,
            created_at = ?, claimed_at = NULL, last_error = NULL
      WHERE ${scopeWhere(cfg)}${id ? " AND id = ?" : ""}
        AND status IN ('failed', 'stale')`,
  ).bind(now, now, ...scopeBinds(cfg), ...(id ? [id] : [])).run() as
    { meta?: { changes?: number } };
  return res.meta?.changes ?? 0;
}

/** Owner status surface data; counts are read from the table, so
 *  stale/failed numbers are always the real rows, never a copy.
 *  held/relevantOld are paged (pagination phase 3): optional page
 *  params, exact totals, clamped pages, stable (created_at, id)
 *  order. Zero-arg callers keep page 1 of 50, as before — but now
 *  with heldTotal/relevantOldTotal saying what page 1 leaves out. */
export async function outboxStatus(
  db: OutboxDb, cfg: EmailOutboxConfig,
  opts: {
    heldPage?: number; relevantOldPage?: number; perPage?: number;
  } = {},
): Promise<OutboxStatus> {
  const perPage = clampLimit(opts.perPage, { default: 50, max: 100 });
  const table = ident(cfg.table);
  const recipient = ident(cfg.recipientColumn);
  const countRows = await db.prepare(
    `SELECT status, COUNT(*) AS n, MIN(created_at) AS oldest
       FROM ${table} WHERE ${scopeWhere(cfg)} GROUP BY status`,
  ).bind(...scopeBinds(cfg)).all();
  const counts: Record<string, number> = { pending: 0, sending: 0, sent: 0, failed: 0, stale: 0 };
  let oldestPendingAt: string | null = null;
  for (const r of countRows.results ?? []) {
    counts[r.status] = Number(r.n);
    if (r.status === "pending") oldestPendingAt = r.oldest;
  }
  const lastDrain = await db.prepare(
    `SELECT started_at, sent, failed, retried, stale FROM ${ident(cfg.drainLogTable)}
      ORDER BY started_at DESC LIMIT 1`,
  ).first().catch(() => null);
  // Held total is exact from the GROUP BY counts above; the page
  // clamps against it, so page 999 is the last page, never empty.
  const heldMeta = pageMeta(
    (counts.failed ?? 0) + (counts.stale ?? 0), opts.heldPage ?? 1, perPage);
  const held = await db.prepare(
    `SELECT id, kind, ${recipient} AS email, status, attempts, created_at, last_error
       FROM ${table}
      WHERE ${scopeWhere(cfg)} AND status IN ('failed', 'stale')
      ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`,
  ).bind(...scopeBinds(cfg), heldMeta.perPage, heldMeta.offset).all();
  const relevantCutoff =
    new Date(Date.now() - OUTBOX_STALE_AFTER_MS).toISOString();
  const relevantCount = await db.prepare(
    `SELECT COUNT(*) AS n FROM ${table}
      WHERE ${scopeWhere(cfg)} AND status = 'pending'
        AND (${cfg.relevantOldWhere ?? "1 = 1"}) AND created_at <= ?`,
  ).bind(...scopeBinds(cfg), relevantCutoff).first();
  const relevantMeta = pageMeta(
    Number(relevantCount?.n ?? 0), opts.relevantOldPage ?? 1, perPage);
  const relevantOld = await db.prepare(
    `SELECT id, kind, ${recipient} AS email, created_at FROM ${table}
      WHERE ${scopeWhere(cfg)} AND status = 'pending'
        AND (${cfg.relevantOldWhere ?? "1 = 1"}) AND created_at <= ?
      ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`,
  ).bind(...scopeBinds(cfg), relevantCutoff,
    relevantMeta.perPage, relevantMeta.offset).all();
  const sent7 = await db.prepare(
    `SELECT kind, COUNT(*) AS n FROM ${table}
      WHERE ${scopeWhere(cfg)} AND status = 'sent'
        AND sent_at IS NOT NULL AND sent_at >= ?
      GROUP BY kind ORDER BY n DESC, kind ASC`,
  ).bind(...scopeBinds(cfg), new Date(Date.now() - 7 * 86400000).toISOString()).all()
    .catch(() => ({ results: [] as any[] }));
  return {
    sentLast7Days: (sent7.results ?? []).map((r: any) => ({ kind: r.kind, n: Number(r.n) })),
    counts, oldestPendingAt,
    oldestPendingAgeHours: oldestPendingAt
      ? Math.round((Date.now() - new Date(oldestPendingAt).getTime()) / 360000) / 10 : null,
    lastDrain: lastDrain ?? null,
    held: held.results ?? [],
    heldTotal: heldMeta.total, heldPage: heldMeta.page,
    heldPages: heldMeta.pages,
    relevantOld: relevantOld.results ?? [],
    relevantOldTotal: relevantMeta.total,
    relevantOldPage: relevantMeta.page,
    relevantOldPages: relevantMeta.pages,
  };
}

/** Table DDL for an outbox whose schema is not owned by a versioned
 *  schema file (payment). Idempotent; adds message_id/priority to a
 *  pre-existing table and runs the caller's priority backfill only
 *  when the column is new. Community's tables live in schema.ts v43
 *  and never call this. */
export async function ensureOutboxTables(
  db: OutboxDb,
  opts: {
    table: string; drainLogTable: string;
    createTableSql: string; indexSql?: string;
    priorityBackfillSql?: string;
  },
): Promise<void> {
  const table = ident(opts.table);
  await db.prepare(opts.createTableSql).run();
  // Columns before index: on a pre-existing table without
  // message_id/priority, creating the drain index first throws
  // "no such column: priority" before the ALTERs can run — every
  // ensure (status, drain, enqueue) then fails forever.
  const cols = await db.prepare(`PRAGMA table_info(${table})`).all()
    .catch(() => ({ results: [] as any[] }));
  const names = new Set((cols.results ?? []).map((c: any) => String(c.name)));
  if (names.size && !names.has("message_id"))
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN message_id TEXT`).run();
  if (names.size && !names.has("priority")) {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN priority INTEGER`).run();
    if (opts.priorityBackfillSql) await db.prepare(opts.priorityBackfillSql).run();
  }
  if (opts.indexSql) await db.prepare(opts.indexSql).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS ${ident(opts.drainLogTable)} (
       id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
       sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
       retried INTEGER NOT NULL DEFAULT 0, stale INTEGER NOT NULL DEFAULT 0)`,
  ).run();
}

/** Pipeline transport that also returns the provider messageId.
 *  EmDash discards the email:deliver hook return value, so the id
 *  is consumed from the Mailketing plugin's declared last-delivery
 *  seam (matched on recipient+subject; drains send sequentially).
 *  The seam function is injected from the mailketing door so this
 *  engine never imports a plugin descriptor. */
export function pipelineTransport(
  ctx: any,
  takeMessageId: (to: string, subject: string) => string | undefined,
): EmailSendFn {
  return async (msg) => {
    await ctx.email.send(msg);
    return { messageId: takeMessageId(msg.to, msg.subject) };
  };
}

// ---------- Cron registration (shared by both plugin hosts) ----------

export interface CronDbLike {
  prepare: (sql: string) => {
    bind: (...values: unknown[]) => { run: () => Promise<unknown> };
  };
}

/** Cron registration self-heal (kontrak tulang §3.1). EmDash runs
 *  plugin:activate only on first install and has no boot/deploy
 *  hook, so a plugin activated before its cron code existed never
 *  gets its schedule. createPlugin() runs on every isolate boot,
 *  so this upserts the one fixed row (plugin_id+task_name) into
 *  EmDash's core _emdash_cron_tasks. Heal-only WHERE: healthy rows
 *  untouched, missing/disabled/drifted rows repaired. Failure logs
 *  loud, the guard resets for the next boot, never throws into
 *  plugin loading. env.DB here is the named A0 exception. */
export function createCronSelfHeal(opts: {
  pluginId: string; taskName: string; schedule: string;
  label: string; failureHint: string;
}): (db?: CronDbLike) => Promise<boolean> {
  let attempted = false;
  return async (db?: CronDbLike): Promise<boolean> => {
    if (!db && attempted) return true;
    let database = db;
    if (!database) {
      try {
        const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
        database = env.DB as CronDbLike | undefined;
      } catch {
        database = undefined;
      }
    }
    if (!database) {
      // Build-time entrypoint import and unit tests have no D1
      // binding; that is not a runtime failure.
      console.warn(`[${opts.label}] cron self-heal skipped: DB binding unavailable (build/test?)`);
      return false;
    }
    attempted = true;
    const nextMinute = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 60_000).toISOString();
    try {
      await database
        .prepare(
          `INSERT INTO _emdash_cron_tasks (id, plugin_id, task_name, schedule, is_oneshot, data, next_run_at, status, enabled)
           VALUES (?, ?, ?, ?, 0, NULL, ?, 'idle', 1)
           ON CONFLICT (plugin_id, task_name) DO UPDATE SET
             schedule = excluded.schedule,
             is_oneshot = 0,
             enabled = 1,
             next_run_at = excluded.next_run_at,
             status = CASE WHEN _emdash_cron_tasks.status = 'running' THEN 'running' ELSE 'idle' END,
             locked_at = CASE WHEN _emdash_cron_tasks.status = 'running' THEN _emdash_cron_tasks.locked_at ELSE NULL END
           WHERE _emdash_cron_tasks.enabled = 0
              OR _emdash_cron_tasks.schedule <> excluded.schedule
              OR _emdash_cron_tasks.is_oneshot <> 0`,
        )
        .bind(crypto.randomUUID(), opts.pluginId, opts.taskName, opts.schedule, nextMinute)
        .run();
      return true;
    } catch (err) {
      attempted = false;
      console.error(
        `[${opts.label}] CRON REGISTRATION FAILED for ${opts.pluginId}:${opts.taskName} — ${opts.failureHint}:`,
        err instanceof Error ? err.message : err,
      );
      return false;
    }
  };
}

/** Native registration on first activation; boot self-heal covers
 *  later deploys. Loud, not thrown: a throw disables the plugin. */
export async function registerCronOnActivate(
  ctx: any, opts: { taskName: string; schedule: string; label: string },
): Promise<void> {
  try {
    if (!ctx.cron || typeof ctx.cron.schedule !== "function")
      throw new Error("ctx.cron unavailable in plugin:activate");
    await ctx.cron.schedule(opts.taskName, { schedule: opts.schedule });
  } catch (err) {
    console.error(
      `[${opts.label}] CRON REGISTRATION FAILED in plugin:activate for ${opts.taskName}:`,
      err instanceof Error ? err.message : err,
    );
    ctx.log?.error?.("cron registration failed", { task: opts.taskName });
  }
}

/** One isolated cron step: a failure logs loud and never blocks
 *  the steps after it. */
export async function runCronStepLoud(
  label: string, name: string, run: () => Promise<unknown>,
): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`[${label}] cron sweep failed: ${name}:`,
      err instanceof Error ? err.message : err);
  }
}
