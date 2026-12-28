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
import {
  absoluteBrandUrl, brandInitials, brandPalette,
} from "../../plugins/community/src/brand";
// Brand door lives in plugins/community/src/brand.ts (Batch B);
// re-exported here only for consumers outside that batch's scope.
export {
  absoluteBrandUrl, brandInitials, brandLogoSrc, contrastRatio,
} from "../../plugins/community/src/brand";
import { clampLimit, pageMeta } from "./pagination";
import { siteConfig } from "../../site.config";

export interface OutboxDb {
  prepare: (sql: string) => any;
}

export type EmailSendFn = (msg: {
  to: string; subject: string; html: string; text: string;
  /** Row category + resolved sender (Pola C), when the outbox
   *  configures senderForCategory. The pipeline passes the message
   *  through to the transport hook, which honors fromEmail. */
  category?: string; fromEmail?: string;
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


/** Final-output link guard (Batch K): an inbox has no base URL, so
 *  every href/src in rendered email must be absolute https (or
 *  mailto). A link to one of THIS copy's canonical hosts (apex /
 *  www / dev subdomain) must carry the expected environment origin
 *  — a staging mail linking production (or the reverse) is as dead
 *  as a relative /pay path. External https links (event join,
 *  member-shared) stay legal. Returns violation strings; empty =
 *  sendable. The template throws on violations at render, and the
 *  drain quarantines legacy rows that predate the guard. */
export function emailLinkViolations(
  html: string, expectedOrigin?: string | null,
): string[] {
  const domain = siteConfig.domain.replace(/^www\./, "");
  const canonical = new Set([domain, `www.${domain}`, `dev.${domain}`,
    siteConfig.community.stagingHostname,
    siteConfig.community.productionHostname]);
  const norm = (host: string) => host.replace(/^www\./, "");
  let expectedHost = "";
  try {
    if (expectedOrigin) expectedHost = norm(new URL(expectedOrigin).hostname);
  } catch { /* unparsable expected origin: relative check still runs */ }
  const violations: string[] = [];
  for (const m of html.matchAll(/\b(?:href|src)\s*=\s*"([^"]*)"/gi)) {
    const raw = m[1].replace(/&amp;/g, "&").trim();
    if (!raw) { violations.push("empty href/src"); continue; }
    if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+/i.test(raw)) continue;
    let url: URL;
    try { url = new URL(raw); } catch {
      violations.push(`relative link in email: ${raw.slice(0, 80)}`);
      continue;
    }
    if (canonical.has(url.hostname)) {
      if (url.protocol !== "https:")
        violations.push(`own-host link not https: ${raw.slice(0, 80)}`);
      else if (expectedHost && norm(url.hostname) !== expectedHost)
        violations.push(
          `wrong-environment link (expected ${expectedHost}): ${raw.slice(0, 80)}`);
    } else if (url.protocol !== "https:") {
      violations.push(`non-https link in email: ${raw.slice(0, 80)}`);
    }
  }
  return violations;
}
export function assertEmailLinksAbsolute(
  html: string, expectedOrigin?: string | null,
): void {
  const violations = emailLinkViolations(html, expectedOrigin);
  if (violations.length)
    throw new Error(`email link guard: ${violations.join("; ")}`);
}

/** The one warm-paper template wrapper for every queued email.
 *  Callers supply already-escaped bodyHtml/footerHtml; heading,
 *  brand, CTA label and URL are escaped here. Table layout with a
 *  VML button fallback so Outlook renders the same card, a hidden
 *  preheader for the inbox list, dark-mode overrides, and a footer
 *  carrying brand identity, the reason for the mail, and an
 *  unsubscribe hyperlink when the caller supplies one. No visible
 *  raw URL anywhere: every link is the button or labeled text.
 *  The plain-text projection is rendered from the same copy by the
 *  caller and stored beside the HTML; the Mailketing payload
 *  carries one content field, so html wins there and text is the
 *  fallback for text-only mail (see mailer.ts). */
export function renderEmailTemplate(opts: {
  brand?: string;
  brandLogo?: string;
  /** Where the brand header/footer links point; defaults to the
   *  CTA URL's origin. */
  brandUrl?: string;
  accentColor?: string;
  heading: string;
  /** Inbox-list preview text; defaults to the heading. */
  preheader?: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  afterCtaHtml?: string;
  footerHtml?: string | null;
  /** Why the recipient gets this mail, one plain sentence. */
  footerReason?: string;
  unsubscribeUrl?: string | null;
  lang?: string;
}): string {
  // Colors come from the one brand owner (brand.ts): owner pick
  // or system default, derived button/eyebrow/dark palette. This
  // template owns layout only, never a copied palette.
  const e = brandPalette(opts.accentColor).email;
  const accent = e.accent;
  const buttonText = e.buttonText;
  const eyebrow = e.eyebrow;
  const brandUrl = opts.brandUrl
    || opts.ctaUrl.replace(/^(https?:\/\/[^/]+).*$/i, "$1");
  const logo = absoluteBrandUrl(opts.brandLogo, brandUrl);
  const preheader = (opts.preheader ?? opts.heading).replace(/\s+/g, " ").trim().slice(0, 140);
  // Logo only — the cover never doubles as the logo. No logo (or an
  // unsafe value) renders the monogram initial cell instead of a
  // broken image; alt="" because the brand name text follows and
  // must not be duplicated by screen readers / blocked-image alt.
  const brandMark = logo
    ? `<img src="${escapeHtml(logo)}" alt="" width="44" height="44" style="border:0;border-radius:10px;vertical-align:middle;width:44px;height:44px;max-width:44px;max-height:44px;object-fit:cover" />&nbsp;&nbsp;`
    : `<span aria-hidden="true" style="display:inline-block;width:44px;height:44px;line-height:44px;text-align:center;border-radius:10px;background:${accent};color:${buttonText};font-family:Helvetica,Arial,sans-serif;font-size:16px;font-weight:bold;letter-spacing:.05em;vertical-align:middle">${escapeHtml(brandInitials(opts.brand))}</span>&nbsp;&nbsp;`;
  const brandCell = opts.brand
    ? `<tr><td style="padding:28px 32px 0"><a href="${escapeHtml(brandUrl)}" style="text-decoration:none">` +
      brandMark +
      `<span class="e-brand" style="letter-spacing:.14em;font-size:12px;font-weight:bold;text-transform:uppercase;color:${eyebrow};font-family:Helvetica,Arial,sans-serif;vertical-align:middle">${escapeHtml(opts.brand)}</span></a></td></tr>\n`
    : "";
  const footerBits: string[] = [];
  if (opts.brand)
    footerBits.push(`<a href="${escapeHtml(brandUrl)}" style="color:${e.muted};text-decoration:underline">${escapeHtml(opts.brand)}</a>`);
  if (opts.footerReason) footerBits.push(escapeHtml(opts.footerReason));
  if (opts.unsubscribeUrl)
    footerBits.push(`<a href="${escapeHtml(opts.unsubscribeUrl)}" style="color:${e.muted};text-decoration:underline">Unsubscribe</a>`);
  const footer = (opts.footerHtml || footerBits.length)
    ? `<tr><td class="e-muted e-border" style="padding:20px 32px 28px;border-top:1px solid ${e.border};font-size:12px;line-height:1.6;color:${e.muted};font-family:Helvetica,Arial,sans-serif">` +
      (opts.footerHtml ? `${opts.footerHtml}\n` : "") +
      (footerBits.length ? `<p style="margin:0">${footerBits.join(" &middot; ")}</p>` : "") +
      `</td></tr>\n`
    : "";
  const html = `<!doctype html>
<html lang="${escapeHtml(opts.lang ?? "en")}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="color-scheme" content="light dark" />
<meta name="supported-color-schemes" content="light dark" />
<title>${escapeHtml(opts.heading)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>
@media (prefers-color-scheme: dark) {
  .e-bg { background:${e.darkBg} !important; }
  .e-card { background:${e.darkCard} !important; }
  .e-text { color:${e.darkText} !important; }
  .e-muted { color:${e.darkMuted} !important; }
  .e-brand { color:${e.darkBrand} !important; }
  .e-border { border-color:${e.darkBorder} !important; }
  .e-link { color:${e.darkLink} !important; }
  /* Producer body copy carries light inline colors; the template
     owner remaps that one palette in dark instead of every
     producer growing its own dark classes. Scoped to the body
     cell so the CTA button text is never remapped. */
  .e-body [style*="color:#1c1a18"] { color:${e.darkText} !important; }
  .e-body [style*="color:#5e5953"] { color:${e.darkMuted} !important; }
  .e-body [style*="color:#3f5244"] { color:${e.darkLink} !important; }
  .e-muted a { color:${e.darkMuted} !important; }
}
a { text-decoration: underline; }
</style>
</head>
<body class="e-bg" style="margin:0;padding:0;background:${e.bg}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(preheader)}${"&#847;&zwnj;&nbsp;".repeat(12)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="e-bg" style="background:${e.bg}">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" class="e-card e-text" style="width:100%;max-width:560px;background:${e.card};color:${e.text};font-family:Georgia,'Times New Roman',serif;border-radius:12px">
${brandCell}<tr><td style="padding:${opts.brand ? "18px" : "32px"} 32px 0"><h1 class="e-text" style="font-size:26px;line-height:1.25;margin:0;color:${e.text}">${escapeHtml(opts.heading)}</h1></td></tr>
<tr><td class="e-text e-body" style="padding:16px 32px 0;font-size:16px;line-height:1.6;color:${e.text}">${opts.bodyHtml}</td></tr>
<tr><td style="padding:24px 32px 28px">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${escapeHtml(opts.ctaUrl)}" style="width:240px;height:46px;v-text-anchor:middle" arcsize="10%" fillcolor="${accent}" strokecolor="${accent}"><v:textbox inset="0,0,0,0"><center style="font-family:Helvetica,Arial,sans-serif;font-size:15px;font-weight:bold;color:${buttonText}">${escapeHtml(opts.ctaLabel)}</center></v:textbox></v:roundrect><![endif]-->
<!--[if !mso]><!--><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="${accent}" style="border-radius:6px"><a href="${escapeHtml(opts.ctaUrl)}" style="display:inline-block;padding:13px 26px;font-family:Helvetica,Arial,sans-serif;font-size:15px;font-weight:bold;color:${buttonText};text-decoration:none;border-radius:6px">${escapeHtml(opts.ctaLabel)}</a></td></tr></table><!--<![endif]-->
</td></tr>
${opts.afterCtaHtml ? `<tr><td class="e-muted" style="padding:0 32px 24px;font-size:13px;line-height:1.6;color:${e.muted};font-family:Helvetica,Arial,sans-serif">${opts.afterCtaHtml}</td></tr>\n` : ""}${footer}</table>
</td></tr>
</table>
</body>
</html>`;
  // Final-output guard: no producer can queue a relative or
  // wrong-environment link again (Batch K). Expected origin is
  // the brand URL's origin — the environment this mail belongs to.
  assertEmailLinksAbsolute(html,
    /^https:\/\//i.test(brandUrl) ? brandUrl : opts.ctaUrl);
  return html;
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
  /** Environment origin resolver for the drain-time link guard:
   *  legacy rows rendered before the guard are quarantined
   *  (parked failed with the reason) instead of sent with dead
   *  relative / wrong-environment links. */
  expectedOrigin?: () => Promise<string | null>;
  /** Sender per row category (Pola C: team@ mandatory, news@
   *  broadcast). Set only by outboxes whose table has a category
   *  column; the drain then selects it and forwards category +
   *  fromEmail to the transport. */
  senderForCategory?: (category: string) => string | undefined;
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
    `SELECT id, ${recipient} AS recipient, subject, html, text, attempts, kind${cfg.senderForCategory ? ", category" : ""}
       FROM ${table}
      WHERE ${scopeWhere(cfg)} AND status = 'pending' AND scheduled_at <= ?
      ORDER BY COALESCE(priority, 2) ASC, created_at ASC LIMIT ?`,
  ).bind(...scopeBinds(cfg), startedAt.toISOString(),
    Math.min(OUTBOX_DRAIN_BATCH, Math.max(1, opts.limit ?? OUTBOX_DRAIN_BATCH))).all();
  const expectedOrigin = cfg.expectedOrigin
    ? await cfg.expectedOrigin().catch(() => null) : null;
  for (const row of rows.results ?? []) {
    // Deadline: never start a send that cannot finish in the hook.
    if (Date.now() - startedAt.getTime() > budgetMs) break;
    // Legacy-row quarantine (Batch K): a row rendered before the
    // final-output guard with relative / wrong-environment links
    // is parked failed with the reason, never sent dead. Owner
    // requeue after a producer fix re-renders via revive fields
    // on the next enqueue replay; the guard re-checks either way.
    const violations = emailLinkViolations(row.html ?? "", expectedOrigin);
    if (violations.length) {
      const message = `quarantined: ${violations.join("; ")}`.slice(0, 500);
      await db.prepare(
        `UPDATE ${table} SET status = 'failed', attempts = attempts + 1,
           last_error = ? WHERE id = ? AND status = 'pending'`,
      ).bind(message, row.id).run();
      failed++;
      await alertFailed(cfg, row, message);
      continue;
    }
    const claim = await db.prepare(
      `UPDATE ${table} SET status = 'sending', claimed_at = ?
        WHERE id = ? AND status = 'pending'`,
    ).bind(new Date().toISOString(), row.id).run() as { meta?: { changes?: number } };
    if (!claim.meta?.changes) continue;
    try {
      const result = await sendWithTimeout(
        () => send({ to: row.recipient, subject: row.subject, html: row.html, text: row.text,
          category: row.category,
          fromEmail: cfg.senderForCategory?.(row.category ?? "") }),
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
