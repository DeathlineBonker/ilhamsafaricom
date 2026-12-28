import { dateTime, escapeHtml, fullDateTime, sha256, validTimeZone } from "../../../src/lib/format";
// Email notifications: one dispatch door (notifyEvent) + outbox queue.
// Batch 2 kontrak notifikasi/email: registry in notifications.ts
// decides bell + email lane; prefs are TWO toggles; mandatory email
// has no toggle. Mailketing sends ONE recipient per API call, so
// every email is enqueued and drained by the cron hook.
import { siteConfig } from "../../../site.config";
import {
  COMMUNITY_ID, COMMUNITY_NAME, COMMUNITY_PATH,
  COMMUNITY_PRODUCTION_HOSTNAME, COMMUNITY_STAGING_HOSTNAME,
  communityAbsoluteUrl, communityOriginFor, shortenCommunityHrefs,
} from "./constants";
import { senderForCategory } from "../../mailketing/src/door";
import { getDb, getLevelConfig } from "./store";
import { effectiveTierSql } from "./schema";
import { TIER_LABELS, effectiveGateAllows, gateForResource, levelForPoints, renderWelcomeMessage, type TierSlot } from "./rules";
import { parsePortableText, renderPortableEmailHtml, truncatePortable } from "./portable";
import {
  NOTIFICATION_REGISTRY, audience, notify, summaryNotificationItems,
  type NotificationKind, type Recipient,
} from "./notifications";
import {
  OUTBOX_DRAIN_BATCH, backoffMinutes, classifyEmailError, drainOutboxRows,
  enqueueOutboxRow, extractMessageId, outboxStatus,
  renderEmailTemplate, requeueOutboxRows,
  type DrainResult, type EmailErrorClass, type EmailOutboxConfig,
  type EmailSendFn, type OutboxStatus,
} from "../../../src/lib/email-outbox";
import { absoluteBrandUrl, brandLogoSrc } from "./brand";

export type { Recipient };
export { dedupeStaffRecipients } from "./notifications";

/** The only two member toggles. Mandatory email is not here. */
export interface NotificationPrefs {
  daily_summary: boolean;
  announcements: boolean;
}
export const DEFAULT_PREFS: NotificationPrefs = {
  daily_summary: true, announcements: true,
};

export type EmailCategory = "transactional" | "daily_summary" | "announcements";

/** Pure opt-out decision. Transactional always sends; legacy
 *  category names map onto the two toggles. */
export function prefsAllow(
  prefs: NotificationPrefs, category: string, transactional = false,
): boolean {
  if (transactional || category === "transactional") return true;
  if (category === "announcements") return prefs.announcements;
  return prefs.daily_summary;
}

/** Queue priority: mandatory first, team/summary, broadcast last. */
export function emailPriority(category: string, kind: string): number {
  if (category === "transactional") return 0;
  if (kind === "team" || category === "admin_alerts") return 1;
  if (category === "announcements") return 3;
  return 2;
}

// ---------- Batch 3: daily summary + credit brakes ----------

/** Summary sends at/after 07:00 Asia/Makassar (UTC+8, no DST). */
export const SUMMARY_HOUR_MAKASSAR = 7;
/** Hard system cap: non-mandatory email enqueued per Makassar day.
 *  Reached = summary/broadcast held (bell still lands), mandatory
 *  money/security/ban/plan-expiry always passes. */
export const NON_MANDATORY_DAILY_CAP = 2000;
/** Summary only carries unread bell from this catch-up window, so a
 *  dead cron or first deploy never blasts ancient unread items. */
export const SUMMARY_WINDOW_HOURS = 72;
/** Bounded sweep: members summarized per cron minute. */
export const SUMMARY_SWEEP_BATCH = 50;
/** Bell kinds the summary carries (registry summary lane). Mandatory
 *  kinds already emailed realtime; announcement has its own lane. */
export const SUMMARY_KINDS = [
  "comment", "like", "mention", "quest_review", "event", "level_up", "team",
] as const;

export function makassarDay(now: Date): { date: string; hour: number } {
  const shifted = new Date(now.getTime() + 8 * 3600_000);
  return { date: shifted.toISOString().slice(0, 10), hour: shifted.getUTCHours() };
}
/** Due at/after 07:00 Makassar; later the same day is catch-up. */
export function dailySummaryDue(now: Date): boolean {
  return makassarDay(now).hour >= SUMMARY_HOUR_MAKASSAR;
}
/** UTC instant of Makassar midnight for the day containing `now`. */
export function makassarMidnightUtc(now: Date): string {
  const { date } = makassarDay(now);
  return new Date(Date.parse(`${date}T00:00:00Z`) - 8 * 3600_000).toISOString();
}
/** Only an invalid-address permanent failure stops an address; a
 *  bad Mailketing token (401) must never stop every recipient. */
export function isPermanentAddressFailure(message: string): boolean {
  return /invalid[^.]{0,40}(e-?mail|recipient|address)|recipient[^.]{0,40}invalid|mailbox[^.]{0,40}(not found|unavailable|does not exist)|no such (user|mailbox|recipient)|address[^.]{0,40}(rejected|not found|does not exist)/i
    .test(message);
}
/** Pure cap decision (count = non-mandatory enqueued today). */
export function nonMandatoryCapReached(countToday: number): boolean {
  return countToday >= NON_MANDATORY_DAILY_CAP;
}

export { backoffMinutes, classifyEmailError, extractMessageId };
export type { DrainResult, EmailErrorClass, OutboxStatus };
const randomToken = () =>
  [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
const nowIso = () => new Date().toISOString();

/** Canonical email origins for THIS copy: the configured domain,
 *  its www, the staging dev subdomain, and BOTH community
 *  hostnames (Pola C: BETTER_AUTH_URL pins sdq/sdq-dev, so those
 *  origins must be canonical or the pin is silently ignored and
 *  email links fall back to the personal domain) — https only. A
 *  request from any other host never becomes the domain of future
 *  email links and never writes the DB. When BETTER_AUTH_URL pins
 *  the environment origin, only that origin is accepted from
 *  requests (production cannot adopt the staging origin or vice
 *  versa). */
export function canonicalOrigins(): string[] {
  const d = siteConfig.domain.replace(/^www\./, "");
  return [`https://${d}`, `https://www.${d}`, `https://dev.${d}`,
    `https://${COMMUNITY_STAGING_HOSTNAME}`,
    `https://${COMMUNITY_PRODUCTION_HOSTNAME}`];
}
async function environmentOrigin(): Promise<string | null> {
  try {
    const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
    const configured = typeof env.BETTER_AUTH_URL === "string"
      ? env.BETTER_AUTH_URL.trim().replace(/\/$/, "") : "";
    return canonicalOrigins().includes(configured) ? configured : null;
  } catch { return null; }
}

export async function resolveOrigin(origin?: string): Promise<string> {
  const db = await getDb();
  const pinned = await environmentOrigin();
  const candidate = (origin ?? "").trim().replace(/\/$/, "");
  if (candidate && canonicalOrigins().includes(candidate)
      && (!pinned || candidate === pinned)) {
    await db.prepare("UPDATE community SET site_origin = ? WHERE id = ? AND site_origin <> ?")
      .bind(candidate, COMMUNITY_ID, candidate).run().catch(() => {});
    return candidate;
  }
  // Stored origin is trusted only while it is still canonical for
  // this environment; a poisoned/legacy value falls through.
  const row = await db.prepare("SELECT site_origin FROM community WHERE id = ?")
    .bind(COMMUNITY_ID).first<{ site_origin: string }>().catch(() => null);
  const stored = (row?.site_origin ?? "").trim().replace(/\/$/, "");
  if (stored && canonicalOrigins().includes(stored)
      && (!pinned || stored === pinned)) return stored;
  // No pin (local/dev): the production community origin, never the
  // personal domain (Pola C).
  return pinned ?? `https://${COMMUNITY_PRODUCTION_HOSTNAME}`;
}

/** THE one brand reader (media contract 2026-12-22): community
 *  email, payment cashier email, magic link and the Mailketing
 *  test all read name/logo/accent here — payment passes its own
 *  db handle, the rest use the community door. The Manage-edited
 *  DB name wins, site.config is the default, and the logo is the
 *  logo ONLY: the cover never doubles as the logo (empty logo =
 *  monogram at render). */
export async function communityBrand(
  dbOverride?: { prepare: (sql: string) => any },
): Promise<{ name: string; logo: string; accent: string }> {
  try {
    const db = dbOverride ?? (await getDb());
    const row = await (db.prepare("SELECT name, logo_url, accent_color FROM community WHERE id = ?")
      .bind(COMMUNITY_ID).first() as Promise<{ name: string; logo_url: string; accent_color: string } | null>).catch(() => null);
    return { name: row?.name?.trim() || COMMUNITY_NAME, logo: brandLogoSrc(row?.logo_url), accent: row?.accent_color || "" };
  } catch { return { name: COMMUNITY_NAME, logo: "", accent: "" }; }
}
export async function communityBrandName(): Promise<string> {
  return (await communityBrand()).name;
}

interface PrefsRow {
  daily_summary: number; announcements: number;
  unsubscribe_token_hash: string;
}
const PREF_COLS = "daily_summary, announcements, unsubscribe_token_hash";
const toPrefs = (r: PrefsRow | null): NotificationPrefs => r ? {
  daily_summary: r.daily_summary !== 0,
  announcements: r.announcements !== 0,
} : { ...DEFAULT_PREFS };

/** Unsubscribe token: HASH ONLY at rest. The plaintext column is
 *  never written again and is nulled on every touch (it stays in
 *  the schema dormant; no schema change). Because only the hash
 *  survives, each email that carries an unsubscribe link mints a
 *  fresh token and stores its hash — minting IS the rotation, so
 *  links in older emails stop working once a newer email (or a
 *  prefs change, or a successful unsubscribe) rotates the hash.
 *  The unsubscribe page already tells members to use the link in
 *  their most recent email. */
async function rotateUnsubscribeToken(userId: string): Promise<string> {
  const db = await getDb();
  const token = randomToken();
  const hash = await sha256(token);
  await db.prepare(
    `INSERT INTO community_notification_prefs
       (community_id, user_id, unsubscribe_token_hash, unsubscribe_token, updated_at)
     VALUES (?, ?, ?, NULL, ?)
     ON CONFLICT(community_id, user_id) DO UPDATE SET
       unsubscribe_token_hash = excluded.unsubscribe_token_hash,
       unsubscribe_token = NULL,
       updated_at = excluded.updated_at`,
  ).bind(COMMUNITY_ID, userId, hash, nowIso()).run();
  return token;
}

async function ensurePrefs(userId: string): Promise<{ prefs: NotificationPrefs; token: string }> {
  const token = await rotateUnsubscribeToken(userId);
  return { prefs: await getPrefs(userId), token };
}

export async function getPrefs(userId: string): Promise<NotificationPrefs> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT ${PREF_COLS} FROM community_notification_prefs WHERE community_id = ? AND user_id = ?`,
  ).bind(COMMUNITY_ID, userId).first<PrefsRow>();
  return toPrefs(row);
}

/** THE prefs authorization point: a member updates only their own
 *  two toggles; every other key is ignored, mandatory has no key.
 *  A real change rotates the unsubscribe token, so links minted
 *  before the change stop working immediately. */
export async function updatePrefs(
  userId: string, patch: Partial<NotificationPrefs>,
): Promise<NotificationPrefs> {
  const before = await getPrefs(userId);
  const sets: string[] = []; const binds: unknown[] = [];
  for (const key of ["daily_summary", "announcements"] as const) {
    const v = patch[key];
    if (typeof v === "boolean" && v !== before[key]) {
      sets.push(`${key} = ?`); binds.push(v ? 1 : 0);
    }
  }
  if (sets.length) {
    const db = await getDb();
    const existing = await db.prepare(
      `SELECT user_id FROM community_notification_prefs
        WHERE community_id = ? AND user_id = ?`,
    ).bind(COMMUNITY_ID, userId).first().catch(() => null);
    if (!existing) {
      await db.prepare(
        `INSERT OR IGNORE INTO community_notification_prefs
           (community_id, user_id, unsubscribe_token_hash, unsubscribe_token, updated_at)
         VALUES (?, ?, ?, NULL, ?)`,
      ).bind(COMMUNITY_ID, userId, await sha256(randomToken()), nowIso()).run();
    }
    await db.prepare(
      `UPDATE community_notification_prefs
          SET ${sets.join(", ")}, unsubscribe_token = NULL, updated_at = ?
        WHERE community_id = ? AND user_id = ?`,
    ).bind(...binds, nowIso(), COMMUNITY_ID, userId).run();
    // Rotate after the change: pre-change links are now invalid.
    await rotateUnsubscribeToken(userId);
  }
  return getPrefs(userId);
}

/** Unsubscribe without login. Legacy category scopes from old
 *  emails map onto the two toggles; "all" turns both off. A
 *  successful unsubscribe rotates the token, so the same link
 *  cannot be replayed. */
export async function unsubscribeByToken(token: string, category: string): Promise<boolean> {
  if (!token || token.length < 32) return false;
  const db = await getDb();
  const sets = category === "all" ? "daily_summary = 0, announcements = 0"
    : category === "announcements" ? "announcements = 0"
    : ["daily_summary", "comments", "quests", "events", "level_up",
       "admin_alerts", "welcome"].includes(category) ? "daily_summary = 0"
    : null;
  if (!sets) return false;
  const row = await db.prepare(
    `SELECT user_id FROM community_notification_prefs
      WHERE community_id = ? AND unsubscribe_token_hash = ?`,
  ).bind(COMMUNITY_ID, await sha256(token))
    .first<{ user_id: string }>().catch(() => null);
  if (!row) return false;
  const res = await db.prepare(
    `UPDATE community_notification_prefs
        SET ${sets}, unsubscribe_token = NULL, updated_at = ?
      WHERE community_id = ? AND user_id = ? AND unsubscribe_token_hash = ?`,
  ).bind(nowIso(), COMMUNITY_ID, row.user_id, await sha256(token)).run() as { meta?: { changes?: number } };
  if (!res.meta?.changes) return false;
  await rotateUnsubscribeToken(row.user_id);
  return true;
}

export interface EmailContent {
  subject: string; heading: string; body: string; ctaLabel: string; ctaPath: string;
  bodyPt?: string;
  /** Inbox preview text; defaults to the first body sentence. */
  preheader?: string;
  /** Labeled paragraph rendered before the body (e.g. broadcast
   *  byline naming the author). Escaped here. */
  intro?: string;
  /** Secondary labeled hyperlinks after the body (e.g. event join
   *  link); never rendered as visible raw URLs in HTML. */
  links?: { label: string; url: string }[];
  /** Pre-rendered escaped body HTML (daily summary item list);
   *  wins over body/bodyPt for HTML, body stays the text version. */
  bodyHtml?: string;
  recipientName?: string;
  footerReason?: string;
}

/** Subject hygiene at the one render door: no repeated [Brand]
 *  bracket prefix, no CRLF, single spaces. Brand identity rides
 *  the From name and the template header, not a bracket tag. */
export function cleanEmailSubject(subject: string): string {
  let out = subject.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  while (/^\[[^\]]{1,60}\]\s*/.test(out)) out = out.replace(/^\[[^\]]{1,60}\]\s*/, "");
  return out.slice(0, 180);
}

const BARE_URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
/** Plain body paragraph -> escaped HTML with bare URLs turned into
 *  domain-labeled hyperlinks, so producer copy can never leak a
 *  visible raw URL into the HTML email. */
function paragraphHtml(text: string): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(BARE_URL_RE)) {
    const raw = m[0];
    const url = raw.replace(/[.,;:!?]+$/, "");
    const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    let label = "Open link";
    try { label = new URL(href).hostname.replace(/^www\./, ""); } catch { /* label stays */ }
    out += escapeHtml(text.slice(last, m.index))
      + `<a href="${escapeHtml(href)}" style="color:#3f5244;text-decoration:underline">${escapeHtml(label)}</a>`
      + escapeHtml(raw.slice(url.length));
    last = m.index + raw.length;
  }
  return (out + escapeHtml(text.slice(last))).replace(/\n/g, "<br>");
}

export function renderEmail(content: EmailContent, origin: string, unsubscribeUrl: string | null, brand: string = COMMUNITY_NAME, brandLogo = "", accentColor = "") {
  const subject = cleanEmailSubject(content.subject);
  // Pola C: every link this render emits is a short link on the
  // community hostname of this environment, whatever origin or
  // long path the producer handed in.
  const home = communityOriginFor(origin);
  const cta = communityAbsoluteUrl(content.ctaPath, origin);
  const unsub = unsubscribeUrl
    ? communityAbsoluteUrl(unsubscribeUrl, origin) : null;
  const firstName = (content.recipientName ?? "").trim().split(/\s+/)[0] ?? "";
  // Heading never repeats the subject verbatim: when a producer
  // passes the same line for both, the heading becomes the
  // personal greeting (or the brand) and the subject keeps the news.
  let heading = content.heading.trim();
  const headingIsSubject = heading.toLowerCase() === subject.toLowerCase();
  if (headingIsSubject) heading = firstName ? `Hi ${firstName},` : brand;
  const greeting = firstName && !headingIsSubject
    && !heading.toLowerCase().includes(firstName.toLowerCase())
    && !/^(hi|hello|welcome)\b/i.test(content.body.trim())
    ? `Hi ${firstName},` : "";
  const paragraphs = content.body.split(/\n{2,}/).filter(Boolean);
  const pt = content.bodyPt ? parsePortableText(content.bodyPt) : null;
  const richHtml = pt?.length
    ? shortenCommunityHrefs(
        renderPortableEmailHtml(truncatePortable(pt, 2000), home))
    : "";
  const introHtml = content.intro
    ? `<p style="font-size:14px;line-height:1.6;color:#5e5953;margin:0 0 14px">${paragraphHtml(content.intro)}</p>`
    : "";
  const greetingHtml = greeting
    ? `<p style="font-size:16px;line-height:1.6;margin:0 0 14px">${escapeHtml(greeting)}</p>`
    : "";
  const linksHtml = (content.links ?? [])
    .filter((l) => /^https?:\/\//i.test(l.url) && l.label.trim())
    .map((l) => `<p style="font-size:16px;line-height:1.6;margin:0 0 10px"><a href="${escapeHtml(communityAbsoluteUrl(l.url, origin))}" style="color:#3f5244;text-decoration:underline">${escapeHtml(l.label)}</a></p>`)
    .join("");
  const bodyHtml = greetingHtml + introHtml + (content.bodyHtml || richHtml || paragraphs
    .map((p) => `<p style="font-size:16px;line-height:1.6;margin:0 0 14px">${paragraphHtml(p)}</p>`).join(""))
    + linksHtml;
  const preheader = content.preheader
    ?? content.body.replace(/\s+/g, " ").trim().slice(0, 120)
    ?? subject;
  const html = renderEmailTemplate({
    brand, brandLogo: absoluteBrandUrl(brandLogo, home) || undefined,
    brandUrl: `${home}/`,
    accentColor: accentColor || undefined,
    heading, preheader: preheader || subject, bodyHtml,
    ctaLabel: content.ctaLabel, ctaUrl: cta,
    footerReason: content.footerReason
      ?? `You receive this because you are a member of ${brand}.`,
    unsubscribeUrl: unsub,
  });
  const textLinks = (content.links ?? [])
    .filter((l) => /^https?:\/\//i.test(l.url) && l.label.trim())
    .map((l) => `${l.label}: ${communityAbsoluteUrl(l.url, origin)}`).join("\n");
  const text = `${heading}\n\n${greeting ? `${greeting}\n\n` : ""}${content.intro ? `${content.intro}\n\n` : ""}${content.body}` +
    (textLinks ? `\n\n${textLinks}` : "") +
    `\n\n${content.ctaLabel}: ${cta}` +
    (unsub ? `\n\nUnsubscribe: ${unsub}` : "");
  return { subject, html, text };
}

const communityOutbox = (): EmailOutboxConfig => ({
  table: "community_email_outbox",
  drainLogTable: "community_email_drain_log",
  recipientColumn: "email",
  scopeName: "community",
  scope: { column: "community_id", value: COMMUNITY_ID },
  staleGateExemptWhere: "category = 'transactional'",
  relevantOldWhere: "category = 'transactional'",
  onFailed: alertOutboxFailed,
  // Drain-time link guard expects this environment's origin.
  expectedOrigin: async () => communityOriginFor(await resolveOrigin()),
  // Pola C sender per category: team@ mandatory/summary, news@
  // broadcast (door.ts owns the mapping, config owns addresses).
  senderForCategory: (category) =>
    senderForCategory(category) ?? siteConfig.community.supportEmail,
});

/** Stopped addresses (lowercased) among `emails`; empty when the
 *  v45 table is not there yet (pre-migration isolate). */
export async function stoppedAddresses(emails: string[]): Promise<Set<string>> {
  const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (!wanted.length) return new Set();
  try {
    const db = await getDb();
    const rows = await db.prepare(
      `SELECT email FROM community_email_stopped
        WHERE email IN (${wanted.map(() => "?").join(",")})`,
    ).bind(...wanted).all<{ email: string }>();
    return new Set((rows.results ?? []).map((r) => r.email.toLowerCase()));
  } catch { return new Set(); }
}

export async function stopEmailAddress(email: string, reason: string): Promise<void> {
  const addr = email.trim().toLowerCase();
  if (!addr.includes("@")) return;
  try {
    const db = await getDb();
    await db.prepare(
      `INSERT INTO community_email_stopped (email, reason, stopped_at)
       VALUES (?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET reason = excluded.reason,
         stopped_at = excluded.stopped_at`,
    ).bind(addr, reason.slice(0, 300), nowIso()).run();
  } catch { /* table arrives with schema v45; never break drain */ }
}

/** Non-mandatory rows enqueued since Makassar midnight (the cap). */
async function nonMandatoryCountToday(db: any, now = new Date()): Promise<number> {
  try {
    const row = await db.prepare(
      `SELECT COUNT(*) AS n FROM community_email_outbox
        WHERE community_id = ? AND category <> 'transactional'
          AND created_at >= ?`,
    ).bind(COMMUNITY_ID, makassarMidnightUtc(now)).first() as { n: number } | null;
    return row?.n ?? 0;
  } catch { return 0; }
}

/** Enqueue one row per recipient, honoring the two toggles.
 *  Dedupe key makes replays no-ops. Best-effort. */
export async function enqueueEmails(opts: {
  kind: string; category: EmailCategory; recipients: Recipient[];
  content: EmailContent; origin?: string; transactional?: boolean;
  dedupePrefix: string; brand?: string;
  /** Known display names by user_id (welcome); profile lookup
   *  fills the rest so each recipient is greeted by name. */
  recipientNames?: Record<string, string>;
}): Promise<number> {
  let queued = 0;
  try {
    const brandInfo = await communityBrand(); const brand = opts.brand ?? brandInfo.name;
    const origin = await resolveOrigin(opts.origin);
    const db = await getDb();
    // Credit brakes for non-mandatory mail only: stopped addresses
    // are never emailed again, and the hard daily cap holds
    // summary/broadcast once reached. Mandatory always passes.
    const stopped = opts.transactional ? new Set<string>()
      : await stoppedAddresses(opts.recipients.map((r) => r.email));
    let capCount = opts.transactional ? 0 : await nonMandatoryCountToday(db);
    // Personalization: one bounded profile lookup for the batch;
    // a missing profile simply renders without a greeting.
    const names = new Map<string, string>(
      Object.entries(opts.recipientNames ?? {}));
    const unnamed = opts.recipients.map((r) => r.user_id)
      .filter((id) => !names.get(id));
    for (let i = 0; i < unnamed.length; i += 50) {
      const part = unnamed.slice(i, i + 50);
      const rows = await db.prepare(
        `SELECT user_id, display_name FROM community_profiles
          WHERE user_id IN (${part.map(() => "?").join(",")})`,
      ).bind(...part).all<{ user_id: string; display_name: string }>()
        .catch(() => ({ results: [] as { user_id: string; display_name: string }[] }));
      for (const row of rows.results ?? [])
        if (row.display_name?.trim()) names.set(row.user_id, row.display_name.trim());
    }
    for (const r of opts.recipients) {
      if (!r.email || !r.email.includes("@")) continue;
      if (!opts.transactional) {
        if (stopped.has(r.email.trim().toLowerCase())) continue;
        if (nonMandatoryCapReached(capCount)) break;
      }
      const prefs = await getPrefs(r.user_id);
      if (!prefsAllow(prefs, opts.category, opts.transactional)) continue;
      // Dedupe replay of an already-queued/sent row must not mint
      // a token: rotating would invalidate the unsubscribe link
      // inside that queued email. Failed/stale rows revive below
      // with fresh content and a fresh token.
      const existingRow = await db.prepare(
        "SELECT status FROM community_email_outbox WHERE dedupe_key = ?",
      ).bind(`${opts.dedupePrefix}:${r.user_id}`)
        .first<{ status: string }>().catch(() => null);
      if (existingRow && existingRow.status !== "failed"
          && existingRow.status !== "stale") continue;
      // Mint (rotate) only for mail that actually carries the
      // unsubscribe link: transactional mail must not invalidate
      // the link in the member's last summary/broadcast.
      const token = opts.transactional ? "" : (await ensurePrefs(r.user_id)).token;
      const unsub = opts.transactional ? null
        : `${communityOriginFor(origin)}/unsubscribe?token=${token}&category=${opts.category}`;
      const rendered = renderEmail(
        { ...opts.content, recipientName: opts.content.recipientName ?? names.get(r.user_id) },
        origin, unsub, brand, brandInfo.logo, brandInfo.accent);
      const queuedRow = await enqueueOutboxRow(db, communityOutbox(), {
        dedupeKey: `${opts.dedupePrefix}:${r.user_id}`,
        priority: emailPriority(opts.category, opts.kind),
        fields: {
          community_id: COMMUNITY_ID, user_id: r.user_id, email: r.email,
          kind: opts.kind, category: opts.category,
          subject: rendered.subject, html: rendered.html, text: rendered.text,
        },
        reviveFields: {
          email: r.email, subject: rendered.subject,
          html: rendered.html, text: rendered.text,
        },
      });
      if (queuedRow) { queued++; if (!opts.transactional) capCount++; }
    }
    return queued;
  } catch (e) {
    // Enqueue failure is recorded, never silent (Batch K): a
    // render-guard throw or DB error must be visible in logs
    // with the kind, and rows already queued stay counted.
    console.error(JSON.stringify({ event: "community_email_enqueue_failed",
      kind: opts.kind, queued,
      error: (e instanceof Error ? e.message : String(e)).slice(0, 500) }));
    return queued;
  }
}

export interface NotifyEventOpts {
  kind: NotificationKind;
  actorId: string;
  recipients?: Recipient[];
  audience?: "team" | "moderators" | "owner";
  categoryId?: string | null;
  excludeUserId?: string;
  text: string;
  href: string;
  email?: { subject: string; body: string; ctaLabel?: string; ctaPath?: string; bodyPt?: string;
    heading?: string; preheader?: string; intro?: string;
    links?: { label: string; url: string }[] };
  emailKind?: string;
  /** Lane override for the one matrix exception: event
   *  cancelled/changed is mandatory although kind "event" is
   *  summary-lane for reminders. */
  lane?: "mandatory" | "summary" | "broadcast" | "none";
  dedupeKey: string;
  groupKey?: string;
  origin?: string;
}

/** THE one producer door: bell for every recipient, email by the
 *  registry lane. dedupeKey is required and stable — replaying an
 *  event (ban/plan/…) yields one bell + one email, never two. */
export async function notifyEvent(opts: NotifyEventOpts): Promise<number> {
  const rule = NOTIFICATION_REGISTRY[opts.kind];
  const recipients = opts.recipients
    ?? (opts.audience
      ? await audience(opts.audience, {
          categoryId: opts.categoryId, excludeUserId: opts.excludeUserId,
        })
      : []);
  for (const r of recipients) {
    await notify(r.user_id, opts.actorId, opts.kind, opts.text, opts.href, {
      dedupeKey: opts.groupKey ? undefined : opts.dedupeKey,
      groupKey: opts.groupKey,
    });
  }
  const lane = opts.lane ?? rule.lane;
  // Summary lane = bell only here. The 07:00 sweep emails unread
  // bell once a day; a per-event social email must never enqueue.
  if (!opts.email || lane === "none" || lane === "summary") return 0;
  const category: EmailCategory = lane === "mandatory"
    ? "transactional" : "announcements";
  const brand = await communityBrandName();
  return enqueueEmails({
    kind: opts.emailKind ?? opts.kind,
    category,
    transactional: lane === "mandatory",
    recipients,
    content: {
      // No [Brand] bracket prefix: From name + template header
      // carry the identity; the subject carries the news.
      subject: opts.email.subject,
      heading: opts.email.heading ?? opts.email.subject,
      preheader: opts.email.preheader,
      intro: opts.email.intro,
      links: opts.email.links,
      body: opts.email.body,
      bodyPt: opts.email.bodyPt,
      ctaLabel: opts.email.ctaLabel ?? "Open the community",
      ctaPath: opts.email.ctaPath ?? opts.href,
    },
    origin: opts.origin,
    dedupePrefix: opts.dedupeKey, brand,
  });
}

/** Invite + critical-setting confirmation (Batch 3): mandatory
 *  email through the outbox + shared template, never a direct
 *  send. Body/heading are escaped by renderEmail. Returns 1 when
 *  queued (or already queued under the dedupe key), else 0. */
export async function enqueueManageEmail(opts: {
  to: string; userId: string; kind: "invite" | "setting-confirm";
  subject: string; heading: string; body: string;
  ctaLabel: string; ctaPath: string; dedupeKey: string; origin?: string;
}): Promise<number> {
  if (!opts.to.includes("@")) return 0;
  const origin = await resolveOrigin(opts.origin);
  const db = await getDb();
  const brandInfo = await communityBrand();
  const rendered = renderEmail({
    subject: opts.subject, heading: opts.heading, body: opts.body,
    ctaLabel: opts.ctaLabel, ctaPath: opts.ctaPath,
  }, origin, null, brandInfo.name, brandInfo.logo, brandInfo.accent);
  const queued = await enqueueOutboxRow(db, communityOutbox(), {
    dedupeKey: opts.dedupeKey,
    priority: 0,
    fields: {
      community_id: COMMUNITY_ID, user_id: opts.userId, email: opts.to,
      kind: opts.kind, category: "transactional",
      subject: rendered.subject, html: rendered.html, text: rendered.text,
    },
    reviveFields: {
      email: opts.to, subject: rendered.subject,
      html: rendered.html, text: rendered.text,
    },
  });
  if (queued) return 1;
  const existing = await db.prepare(
    "SELECT id FROM community_email_outbox WHERE dedupe_key = ?",
  ).bind(opts.dedupeKey).first().catch(() => null);
  return existing ? 1 : 0;
}

async function activeMembers(excludeUserId?: string): Promise<Recipient[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT user_id, email FROM community_memberships
     WHERE community_id = ? AND status = 'active' AND email <> ''`,
  ).bind(COMMUNITY_ID).all<Recipient>();
  return (rows.results ?? []).filter((r) => r.user_id !== excludeUserId);
}

export function emailGateAllows(
  gateTier: string | null | undefined, gateLevel: number,
  memberTier: string, memberLevel: number,
): boolean {
  return effectiveGateAllows(
    gateForResource({ gate_tier: gateTier, gate_level: gateLevel }),
    { tier: memberTier, level: memberLevel, activeMember: true });
}

async function gatedMembers(excludeUserId: string | undefined, gateTier?: string | null, gateLevel = 0): Promise<Recipient[]> {
  const gate = gateForResource({ gate_tier: gateTier, gate_level: gateLevel });
  if (gate.tier !== "premium" && gate.tier !== "vip" && gate.level === 0)
    return activeMembers(excludeUserId);
  const db = await getDb();
  const [rows, levelConfig] = await Promise.all([
    db.prepare(
      `SELECT m.user_id, m.email, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier,
              m.points_total
       FROM community_memberships m
       WHERE m.community_id = ? AND m.status = 'active' AND m.email <> ''`,
    ).bind(COMMUNITY_ID).all<Recipient & { tier: string; points_total: number }>(),
    getLevelConfig(),
  ]);
  return (rows.results ?? []).filter((r) => r.user_id !== excludeUserId
    && emailGateAllows(gateTier, gateLevel, r.tier, levelForPoints(r.points_total ?? 0, levelConfig)));
}

// ---------- Broadcast announcement (manual, 72h brake) ----------

export interface BroadcastOpts {
  postId: string; slug: string; title: string; body: string; bodyPt?: string; authorId: string; origin?: string;
  gateTier?: string | null; gateLevel?: number;
}

export async function broadcastBrakeWaitMs(): Promise<number> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT broadcast_min_interval_hours, last_broadcast_at FROM community WHERE id = ?",
  ).bind(COMMUNITY_ID).first<{ broadcast_min_interval_hours: number; last_broadcast_at: string | null }>();
  if (!row?.last_broadcast_at) return 0;
  const intervalMs = (row.broadcast_min_interval_hours ?? 72) * 3600 * 1000;
  return Math.max(0, new Date(row.last_broadcast_at).getTime() + intervalMs - Date.now());
}

/** Brake check only — claiming happens in enqueueBroadcast AFTER
 *  enqueue is proven, so a failed enqueue never burns the 72h
 *  brake (Batch 3). Callers keep the old call shape. */
export async function claimBroadcast(): Promise<boolean> {
  return (await broadcastBrakeWaitMs()) === 0;
}

/** Members active in the last 90 days. No presence table exists,
 *  so activity = joined, authored, liked, RSVPed, read a bell, or
 *  updated a profile inside the window (declared proxy). */
async function activeWithin90Days(): Promise<Set<string>> {
  const db = await getDb();
  const since = new Date(Date.now() - 90 * 86400_000).toISOString();
  const rows = await db.prepare(
    `SELECT user_id FROM community_memberships
       WHERE community_id = ? AND status = 'active' AND joined_at >= ?
     UNION SELECT author_id FROM community_posts
       WHERE community_id = ? AND created_at >= ?
     UNION SELECT author_id FROM community_comments
       WHERE community_id = ? AND created_at >= ?
     UNION SELECT user_id FROM community_likes
       WHERE community_id = ? AND created_at >= ?
     UNION SELECT user_id FROM community_rsvps
       WHERE community_id = ? AND updated_at >= ?
     UNION SELECT user_id FROM community_notifications
       WHERE community_id = ? AND read_at >= ?
     UNION SELECT user_id FROM community_profiles WHERE updated_at >= ?`,
  ).bind(COMMUNITY_ID, since, COMMUNITY_ID, since, COMMUNITY_ID, since,
    COMMUNITY_ID, since, COMMUNITY_ID, since, COMMUNITY_ID, since, since)
    .all<{ user_id: string }>().catch(() => ({ results: [] as { user_id: string }[] }));
  return new Set((rows.results ?? []).map((r) => r.user_id));
}

/** Enqueue a broadcast: bell + email to gate-allowed members who
 *  were active in 90 days and have not already seen this
 *  announcement (read bell). The brake is claimed only after at
 *  least one email is proven queued; a lost claim race removes
 *  the just-queued rows instead of double-sending. */
export async function enqueueBroadcast(opts: BroadcastOpts): Promise<number> {
  if ((await broadcastBrakeWaitMs()) > 0) return -1;
  const db = await getDb();
  const [gated, active90, seenRows] = await Promise.all([
    gatedMembers(opts.authorId, opts.gateTier, opts.gateLevel),
    activeWithin90Days(),
    db.prepare(
      `SELECT user_id FROM community_notifications
        WHERE community_id = ? AND dedupe_key = ? AND read_at IS NOT NULL`,
    ).bind(COMMUNITY_ID, `announcement:${opts.postId}`)
      .all<{ user_id: string }>().catch(() => ({ results: [] as { user_id: string }[] })),
  ]);
  const seen = new Set((seenRows.results ?? []).map((r) => r.user_id));
  const recipients = gated.filter((r) => active90.has(r.user_id) && !seen.has(r.user_id));
  // The author is named in the email (byline), from their profile.
  const author = await db.prepare(
    "SELECT display_name FROM community_profiles WHERE user_id = ?",
  ).bind(opts.authorId).first<{ display_name: string }>().catch(() => null);
  const authorName = author?.display_name?.trim() ?? "";
  const brandName = await communityBrandName();
  // Plain body truncates at a word boundary with an ellipsis,
  // never mid-word (rich body already truncates that way in PT).
  const plain = opts.body.trim();
  const excerpt = plain.length <= 2000 ? plain : (() => {
    const cut = plain.slice(0, 2000);
    const br = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(" "));
    return (br > 1200 ? cut.slice(0, br) : cut).replace(/\s+$/, "") + "…";
  })();
  const queued = await notifyEvent({
    kind: "announcement", actorId: opts.authorId, recipients,
    text: opts.title,
    href: `${COMMUNITY_PATH}/feed/${opts.slug}`,
    email: {
      subject: opts.title,
      heading: opts.title,
      intro: authorName ? `Posted by ${authorName} in ${brandName}.` : undefined,
      body: excerpt || "A new announcement was posted in the community.",
      bodyPt: opts.bodyPt,
      ctaLabel: "Read the announcement",
      ctaPath: `${COMMUNITY_PATH}/feed/${opts.slug}`,
    },
    emailKind: "announcement",
    dedupeKey: `announcement:${opts.postId}`,
    origin: opts.origin,
  });
  if (queued <= 0) return queued; // brake untouched: nothing proven
  const row = await db.prepare(
    "SELECT broadcast_min_interval_hours FROM community WHERE id = ?",
  ).bind(COMMUNITY_ID).first<{ broadcast_min_interval_hours: number }>();
  const intervalMs = (row?.broadcast_min_interval_hours ?? 72) * 3600 * 1000;
  const claim = await db.prepare(
    `UPDATE community SET last_broadcast_at = ? WHERE id = ?
       AND (last_broadcast_at IS NULL OR last_broadcast_at <= ?)`,
  ).bind(nowIso(), COMMUNITY_ID, new Date(Date.now() - intervalMs).toISOString())
    .run() as { meta?: { changes?: number } };
  if (!claim.meta?.changes) {
    // Another broadcast claimed the brake first: withdraw ours.
    await db.prepare(
      `DELETE FROM community_email_outbox
        WHERE community_id = ? AND kind = 'announcement'
          AND dedupe_key LIKE ? AND status = 'pending'`,
    ).bind(COMMUNITY_ID, `announcement:${opts.postId}:%`).run().catch(() => {});
    await db.prepare(
      `DELETE FROM community_notifications
        WHERE community_id = ? AND dedupe_key = ? AND read_at IS NULL`,
    ).bind(COMMUNITY_ID, `announcement:${opts.postId}`).run().catch(() => {});
    return -1;
  }
  return queued;
}

export async function broadcastAnnouncement(opts: BroadcastOpts): Promise<number> {
  return enqueueBroadcast(opts);
}

/** Welcome: one realtime email once per member (matrix footnote). */
export async function sendWelcome(user: { id: string; email?: string | null; name?: string | null }, origin?: string) {
  if (!user.email) return 0;
  const brand = await communityBrandName();
  const db = await getDb();
  const row = await db.prepare("SELECT welcome_message FROM community WHERE id = ?")
    .bind(COMMUNITY_ID).first<{ welcome_message: string }>().catch(() => null);
  const firstName = user.name ? user.name.split(" ")[0] : "";
  const custom = renderWelcomeMessage(row?.welcome_message ?? "", firstName, brand);
  await notify(user.id, "system", "system",
    `Welcome to ${brand}`, COMMUNITY_PATH, { dedupeKey: "welcome" });
  return enqueueEmails({
    kind: "welcome", category: "transactional", transactional: true,
    recipients: [{ user_id: user.id, email: user.email }],
    recipientNames: user.name ? { [user.id]: user.name } : undefined,
    content: {
      subject: `Welcome to ${brand}`,
      preheader: `You are in — start exploring ${brand}.`,
      heading: `Welcome${user.name ? `, ${user.name.split(" ")[0]}` : ""}`,
      body: custom || "You are in. Start with the feed, pick a course in the Classroom, and take your first Quest when you are ready.\n\nYour progress, points and level grow as you create — not just consume.",
      ctaLabel: "Open the community", ctaPath: COMMUNITY_PATH,
    },
    origin, dedupePrefix: "welcome", brand,
  });
}

/** Declarative recipient list for payment's money alerts: the owner
 *  only (matrix: proof alert realtime wajib owner; team summary).
 *  Community answers WHO; payment sends. */
export async function paymentAlertRecipients(): Promise<Recipient[]> {
  return audience("owner");
}

export async function emailForUser(userId: string): Promise<string> {
  const db = await getDb();
  const row = await db.prepare("SELECT email FROM community_memberships WHERE community_id = ? AND user_id = ?")
    .bind(COMMUNITY_ID, userId).first<{ email: string }>().catch(() => null);
  return row?.email ?? "";
}

// ---------- Drain (cron) ----------

export type SendFn = EmailSendFn;

async function alertOutboxFailed(row: { id: string; kind: string }, message: string): Promise<void> {
  console.error(JSON.stringify({ event: "email_outbox_failed", scope: "community",
    outbox_id: row.id, kind: row.kind, error: message }));
  // Permanently-invalid address: stop it once, no non-mandatory
  // email (and no repeated credit burn) ever again.
  if (isPermanentAddressFailure(message)) {
    try {
      const db = await getDb();
      const failed = await db.prepare(
        "SELECT email FROM community_email_outbox WHERE id = ?",
      ).bind(row.id).first<{ email: string }>();
      if (failed?.email) await stopEmailAddress(failed.email, message);
    } catch { /* log above remains the evidence */ }
  }
  try {
    const recipients = await audience("team");
    for (const r of recipients)
      await notify(r.user_id, "system", "system",
        `Email delivery failing (${row.kind}): ${message}`.slice(0, 300),
        `${COMMUNITY_PATH}/manage#overview`,
        { dedupeKey: `outbox-failed:${row.id}` });
  } catch { /* log above remains the evidence */ }
}

export async function drainOutbox(
  send: SendFn, limit = OUTBOX_DRAIN_BATCH,
  opts: { db?: any; now?: Date; sendTimeoutMs?: number; budgetMs?: number } = {},
): Promise<DrainResult> {
  const db = opts.db ?? await getDb();
  return drainOutboxRows(db, communityOutbox(), send, {
    limit, now: opts.now,
    sendTimeoutMs: opts.sendTimeoutMs, budgetMs: opts.budgetMs,
  });
}

export async function requeueCommunityOutbox(
  opts: { db?: any; id?: string } = {},
): Promise<number> {
  const db = opts.db ?? await getDb();
  return requeueOutboxRows(db, communityOutbox(), opts.id);
}

export async function communityOutboxStatus(
  dbArg?: any, opts: { heldPage?: number } = {},
): Promise<OutboxStatus> {
  const db = dbArg ?? await getDb();
  return outboxStatus(db, communityOutbox(), opts);
}

/** Plan expiry: H-7 bell (rides the daily summary), H-1 bell +
 *  mandatory email (matrix). Catch-up windows, not exact 24h
 *  slices: dedupe makes the wider window fire once, so a cron
 *  outage no longer loses the reminder permanently. */
export async function sweepTierExpiryReminders(): Promise<number> {
  const db = await getDb(); let n = 0;
  for (const days of [7, 1]) {
    const rows = await db.prepare(
      `SELECT m.user_id, m.email, m.tier, m.tier_expires_at,
              m.pending_tier, m.pending_starts_at
       FROM community_memberships m
       WHERE m.community_id = ? AND m.status = 'active' AND m.email <> ''
         AND m.tier IN ('premium', 'vip') AND m.tier_expires_at IS NOT NULL
         AND m.tier_expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)
         AND m.tier_expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)
       ORDER BY m.tier_expires_at ASC LIMIT 500`,
    ).bind(COMMUNITY_ID, days === 1 ? "+0 days" : "+1 days", `+${days} days`).all<any>();
    for (const r of rows.results ?? []) {
      const tierLabel = TIER_LABELS[r.tier as TierSlot] ?? String(r.tier);
      const pendingLabel = r.pending_tier
        ? TIER_LABELS[r.pending_tier as TierSlot] ?? String(r.pending_tier) : "";
      // Date AND time (Makassar), never a bare date or lowercase tier.
      const expiry = fullDateTime(String(r.tier_expires_at));
      const after = r.pending_tier
        ? ` Your scheduled ${pendingLabel} plan then starts automatically.`
        : " After that you keep read-only access for 3 days, then return to Standard. Renewing extends from your current expiry — no paid time is lost.";
      n += await notifyEvent({
        kind: "plan", actorId: "system",
        recipients: [{ user_id: r.user_id, email: r.email }],
        text: `Your ${tierLabel} plan ends on ${expiry}.`,
        href: `${COMMUNITY_PATH}/plans`,
        // H-7: bell only, summary carries it. H-1: mandatory email.
        lane: days === 1 ? "mandatory" : "summary",
        email: {
          subject: `Your ${tierLabel} plan ends within 1 day`,
          heading: `Your ${tierLabel} plan is ending soon`,
          preheader: `Ends ${expiry}. Renewing extends from your current expiry.`,
          body: `Your ${tierLabel} plan ends on ${expiry}.${after}`,
          ctaLabel: "See plans", ctaPath: `${COMMUNITY_PATH}/plans`,
        },
        emailKind: "tier-expiring",
        dedupeKey: `tier-expiring:${days}:${r.user_id}:${String(r.tier_expires_at)}`,
      });
    }
  }
  return n;
}

/** Event reminders: bell only (24h rides the daily summary, 1h is
 *  bell-only). Catch-up window (0,24h] + ORDER BY + LIMIT, so a
 *  cron outage delays, never loses, and the sweep stays bounded. */
export async function sweepEventReminders(nowMs = Date.now()): Promise<number> {
  const db = await getDb(); let n = 0;
  for (const [window, toH] of [["24h", 24], ["1h", 1]] as const) {
    const rows = await db.prepare(
      `SELECT e.id, e.title, e.starts_at, e.timezone, e.location, e.join_url,
              e.gate_tier, e.gate_level, m.user_id, m.email
       FROM community_events e
       JOIN community_rsvps r ON r.event_id = e.id AND r.status = 'going'
       JOIN community_memberships m ON m.user_id = r.user_id
         AND m.community_id = e.community_id AND m.status = 'active' AND m.email <> ''
       WHERE e.community_id = ? AND e.status = 'published'
         AND e.starts_at > ? AND e.starts_at <= ?
       ORDER BY e.starts_at ASC LIMIT 500`,
    ).bind(COMMUNITY_ID, new Date(nowMs).toISOString(),
      new Date(nowMs + toH * 3600000).toISOString()).all<any>().catch(() => ({ results: [] as any[] }));
    const byEvent = new Map<string, any[]>();
    for (const r of rows.results ?? []) byEvent.set(r.id, [...(byEvent.get(r.id) ?? []), r]);
    for (const [eventId, members] of byEvent) {
      const e = members[0];
      const gate = gateForResource({ gate_tier: e.gate_tier, gate_level: e.gate_level });
      let recipients = members;
      if (gate.tier === "premium" || gate.tier === "vip" || gate.level > 0) {
        const allowed = new Set(
          (await gatedMembers(undefined, e.gate_tier, e.gate_level)).map((x) => x.user_id));
        recipients = members.filter((m: any) => allowed.has(m.user_id));
      }
      if (!recipients.length) continue;
      // Accurate when/where from the row itself: date, time and
      // zone in the event's own timezone, location, and the join
      // link as a labeled hyperlink — subject matches the window
      // (the 24h window is not always "tomorrow").
      const zone = validTimeZone(e.timezone);
      const when = new Intl.DateTimeFormat("en-GB", {
        timeZone: zone, weekday: "long", day: "numeric", month: "long",
        year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
      }).format(new Date(e.starts_at)) + ` (${zone})`;
      const joinUrl = typeof e.join_url === "string"
        && /^https:\/\//i.test(e.join_url.trim()) ? e.join_url.trim() : "";
      const place = (e.location ?? "").trim() || (joinUrl ? "Online" : "");
      const windowLabel = window === "1h" ? "within the hour" : "within a day";
      n += await notifyEvent({
        kind: "event", actorId: "system", recipients,
        text: `${e.title} starts ${windowLabel} — ${when}${place ? ` · ${place}` : ""}`,
        href: `${COMMUNITY_PATH}/calendar`,
        email: {
          subject: window === "1h"
            ? `Starting within the hour: ${e.title}`
            : `Reminder: ${e.title} starts within a day`,
          heading: e.title,
          preheader: `${when}${place ? ` · ${place}` : ""}`,
          body: `${e.title} starts ${windowLabel}.\n\nWhen: ${when}` +
            (place ? `\nWhere: ${place}` : ""),
          links: joinUrl ? [{ label: "Join the event", url: joinUrl }] : undefined,
          ctaLabel: "Open calendar", ctaPath: `${COMMUNITY_PATH}/calendar`,
        },
        emailKind: "event_reminder",
        dedupeKey: `event-reminder:${window}:${eventId}`,
      });
    }
  }
  return n;
}

/** Daily summary (Batch 3): at/after 07:00 Asia/Makassar, one
 *  email per member carrying unread, not-yet-emailed summary-lane
 *  bell from the catch-up window. Empty/read = no email = 0
 *  credit. Max 1/day/member by dedupe key; bounded per sweep so
 *  the drain is never starved. emailed_at is stamped only after
 *  the enqueue is proven. */
export async function sweepDailySummary(now = new Date()): Promise<number> {
  if (!dailySummaryDue(now)) return 0;
  const db = await getDb();
  const { date } = makassarDay(now);
  const since = new Date(now.getTime() - SUMMARY_WINDOW_HOURS * 3600_000).toISOString();
  const kinds = SUMMARY_KINDS.map(() => "?").join(",");
  const members = await db.prepare(
    `SELECT m.user_id, m.email FROM community_memberships m
      WHERE m.community_id = ? AND m.status = 'active' AND m.email <> ''
        AND EXISTS (
          SELECT 1 FROM community_notifications n
           WHERE n.community_id = m.community_id AND n.user_id = m.user_id
             AND n.read_at IS NULL AND n.emailed_at IS NULL
             AND n.created_at >= ? AND n.kind IN (${kinds}))
        AND COALESCE((SELECT p.daily_summary FROM community_notification_prefs p
           WHERE p.community_id = m.community_id AND p.user_id = m.user_id), 1) <> 0
      ORDER BY m.user_id ASC LIMIT ?`,
  ).bind(COMMUNITY_ID, since, ...SUMMARY_KINDS, SUMMARY_SWEEP_BATCH)
    .all<Recipient>().catch(() => ({ results: [] as Recipient[] }));
  const brand = await communityBrandName();
  const origin = await resolveOrigin();
  // Summary date in the community zone, for subject and heading.
  const dateLabel = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Makassar", weekday: "long", day: "numeric",
    month: "long", year: "numeric",
  }).format(now);
  const shortLabel = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Makassar", day: "numeric", month: "short",
  }).format(now);
  let queued = 0;
  for (const member of members.results ?? []) {
    const { total, items } = await summaryNotificationItems(
      member.user_id, since, SUMMARY_KINDS, 20);
    if (!items.length || total < 1) continue;
    const updates = total === 1 ? "1 new update" : `${total} new updates`;
    // Each item names its actor and target title and links to its
    // own destination; the remainder count is exact, never "more".
    const label = (item: (typeof items)[number]): string => {
      const actor = item.actor_name.trim();
      const others = item.actor_count > 1
        ? ` and ${item.actor_count - 1} other${item.actor_count > 2 ? "s" : ""}` : "";
      const head = actor && !item.text.toLowerCase()
        .startsWith(actor.toLowerCase())
        ? `${actor}${others} ${item.text}` : item.text;
      return item.title && !head.includes(item.title)
        ? `${head} — “${item.title}”` : head;
    };
    const hrefOf = (href: string): string =>
      href.startsWith("/") || /^https:\/\//i.test(href)
        ? communityAbsoluteUrl(href, origin)
        : `${communityOriginFor(origin)}/notifications`;
    const rowsHtml = items.map((item) =>
      `<tr><td style="padding:10px 0;border-bottom:1px solid #e3ddd3">` +
      `<a href="${escapeHtml(hrefOf(item.href))}" style="color:#1c1a18;text-decoration:underline;font-size:16px;line-height:1.5">${escapeHtml(label(item))}</a>` +
      `<div style="font-size:12px;color:#5e5953;margin-top:2px">${escapeHtml(dateTime(item.created_at))}</div>` +
      `</td></tr>`).join("");
    const remainder = total - items.length;
    const remainderHtml = remainder > 0
      ? `<p style="font-size:15px;line-height:1.6;margin:14px 0 0">…and ${remainder} more update${remainder === 1 ? "" : "s"} waiting in <a href="${escapeHtml(`${communityOriginFor(origin)}/notifications`)}" style="color:#3f5244;text-decoration:underline">your notifications</a>.</p>`
      : "";
    const lines = items.map((item) => `• ${label(item)} (${dateTime(item.created_at)})\n  ${hrefOf(item.href)}`);
    if (remainder > 0)
      lines.push(`…and ${remainder} more update${remainder === 1 ? "" : "s"} waiting in your notifications.`);
    const sent = await enqueueEmails({
      kind: "daily_summary", category: "daily_summary",
      recipients: [member],
      content: {
        subject: `${updates} in ${brand} — ${shortLabel}`,
        heading: `${updates} for you`,
        preheader: `${updates} in ${brand} as of ${dateLabel}.`,
        intro: `Your ${brand} summary for ${dateLabel}:`,
        body: lines.join("\n\n"),
        bodyHtml: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rowsHtml}</table>${remainderHtml}`,
        ctaLabel: "Open notifications",
        ctaPath: `${COMMUNITY_PATH}/notifications`,
        footerReason: `You receive this daily summary because you are a member of ${brand}.`,
      },
      dedupePrefix: `daily-summary:${date}`, brand,
    });
    if (!sent) {
      // Dedupe replay (already queued today) still stamps; cap /
      // stopped / prefs-off leaves items for the next catch-up.
      const existing = await db.prepare(
        "SELECT id FROM community_email_outbox WHERE dedupe_key = ?",
      ).bind(`daily-summary:${date}:${member.user_id}`).first().catch(() => null);
      if (!existing) continue;
    } else queued += sent;
    await db.prepare(
      `UPDATE community_notifications SET emailed_at = ?
        WHERE community_id = ? AND user_id = ? AND read_at IS NULL
          AND emailed_at IS NULL AND created_at >= ? AND kind IN (${kinds})`,
    ).bind(now.toISOString(), COMMUNITY_ID, member.user_id, since, ...SUMMARY_KINDS).run();
  }
  return queued;
}
