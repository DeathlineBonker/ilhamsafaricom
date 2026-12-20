import { escapeHtml, longDate, sha256 } from "../../../src/lib/format";
// Email notifications: one dispatch door (notifyEvent) + outbox queue.
// Batch 2 kontrak notifikasi/email: registry in notifications.ts
// decides bell + email lane; prefs are TWO toggles; mandatory email
// has no toggle. Mailketing sends ONE recipient per API call, so
// every email is enqueued and drained by the cron hook.
import { siteConfig } from "../../../site.config";
import { COMMUNITY_ID, COMMUNITY_NAME, COMMUNITY_PATH } from "./constants";
import { getDb, getLevelConfig } from "./store";
import { effectiveTierSql } from "./schema";
import { effectiveGateAllows, gateForResource, levelForPoints, renderWelcomeMessage } from "./rules";
import { parsePortableText, renderPortableEmailHtml, truncatePortable } from "./portable";
import {
  NOTIFICATION_REGISTRY, audience, notify,
  type NotificationKind, type Recipient,
} from "./notifications";
import {
  OUTBOX_DRAIN_BATCH, backoffMinutes, classifyEmailError, drainOutboxRows,
  enqueueOutboxRow, extractMessageId, outboxStatus,
  renderEmailTemplate, requeueOutboxRows,
  type DrainResult, type EmailErrorClass, type EmailOutboxConfig,
  type EmailSendFn, type OutboxStatus,
} from "../../../src/lib/email-outbox";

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

export async function resolveOrigin(origin?: string): Promise<string> {
  const db = await getDb();
  if (origin && /^https?:\/\/[^/]+$/.test(origin)) {
    await db.prepare("UPDATE community SET site_origin = ? WHERE id = ? AND site_origin <> ?")
      .bind(origin, COMMUNITY_ID, origin).run().catch(() => {});
    return origin;
  }
  const row = await db.prepare("SELECT site_origin FROM community WHERE id = ?")
    .bind(COMMUNITY_ID).first<{ site_origin: string }>().catch(() => null);
  if (row?.site_origin) return row.site_origin;
  // Fallback origin: the environment's canonical BETTER_AUTH_URL,
  // then the configured domain — never a hardcoded copy owner.
  try {
    const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
    const configured = typeof env.BETTER_AUTH_URL === "string" ? env.BETTER_AUTH_URL.trim() : "";
    if (/^https?:\/\/[^/]+$/.test(configured)) return configured;
  } catch { /* outside the Worker runtime: config domain below */ }
  return `https://${siteConfig.domain}`;
}

/** Brand name for email: the Manage-edited DB community name wins;
 *  site.config is the default when the row is missing/blank. */
export async function communityBrand(): Promise<{ name: string; logo: string; accent: string }> {
  try {
    const db = await getDb();
    const row = await db.prepare("SELECT name, logo_url, cover_url, accent_color FROM community WHERE id = ?")
      .bind(COMMUNITY_ID).first<{ name: string; logo_url: string; cover_url: string; accent_color: string }>().catch(() => null);
    return { name: row?.name?.trim() || COMMUNITY_NAME, logo: row?.logo_url || row?.cover_url || "", accent: row?.accent_color || "" };
  } catch { return { name: COMMUNITY_NAME, logo: "", accent: "" }; }
}
export async function communityBrandName(): Promise<string> {
  return (await communityBrand()).name;
}

interface PrefsRow {
  daily_summary: number; announcements: number;
  unsubscribe_token_hash: string; unsubscribe_token?: string | null;
}
const PREF_COLS = "daily_summary, announcements, unsubscribe_token_hash, unsubscribe_token";
const toPrefs = (r: PrefsRow | null): NotificationPrefs => r ? {
  daily_summary: r.daily_summary !== 0,
  announcements: r.announcements !== 0,
} : { ...DEFAULT_PREFS };

/** Prefs row is created lazily. The unsubscribe token is STABLE per
 *  member: every email ever sent carries a working link. */
async function ensurePrefs(userId: string): Promise<{ prefs: NotificationPrefs; token: string }> {
  const db = await getDb();
  const read = () => db.prepare(
    `SELECT ${PREF_COLS} FROM community_notification_prefs WHERE community_id = ? AND user_id = ?`,
  ).bind(COMMUNITY_ID, userId).first<PrefsRow>();
  let row = await read();
  if (!row?.unsubscribe_token) {
    const token = randomToken();
    const hash = await sha256(token);
    if (!row) {
      await db.prepare(
        `INSERT OR IGNORE INTO community_notification_prefs
           (community_id, user_id, unsubscribe_token_hash, unsubscribe_token, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(COMMUNITY_ID, userId, hash, token, nowIso()).run();
    } else {
      await db.prepare(
        `UPDATE community_notification_prefs
           SET unsubscribe_token = ?, unsubscribe_token_hash = ?
         WHERE community_id = ? AND user_id = ? AND unsubscribe_token IS NULL`,
      ).bind(token, hash, COMMUNITY_ID, userId).run();
    }
    row = await read();
  }
  return { prefs: toPrefs(row), token: row?.unsubscribe_token ?? "" };
}

export async function getPrefs(userId: string): Promise<NotificationPrefs> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT ${PREF_COLS} FROM community_notification_prefs WHERE community_id = ? AND user_id = ?`,
  ).bind(COMMUNITY_ID, userId).first<PrefsRow>();
  return toPrefs(row);
}

/** THE prefs authorization point: a member updates only their own
 *  two toggles; every other key is ignored, mandatory has no key. */
export async function updatePrefs(
  userId: string, patch: Partial<NotificationPrefs>,
): Promise<NotificationPrefs> {
  await ensurePrefs(userId);
  const db = await getDb();
  const sets: string[] = []; const binds: unknown[] = [];
  for (const key of ["daily_summary", "announcements"] as const) {
    const v = patch[key];
    if (typeof v === "boolean") { sets.push(`${key} = ?`); binds.push(v ? 1 : 0); }
  }
  if (sets.length) {
    await db.prepare(
      `UPDATE community_notification_prefs SET ${sets.join(", ")}, updated_at = ? WHERE community_id = ? AND user_id = ?`,
    ).bind(...binds, nowIso(), COMMUNITY_ID, userId).run();
  }
  return getPrefs(userId);
}

/** Unsubscribe without login. Legacy category scopes from old
 *  emails map onto the two toggles; "all" turns both off. */
export async function unsubscribeByToken(token: string, category: string): Promise<boolean> {
  if (!token || token.length < 32) return false;
  const db = await getDb();
  const sets = category === "all" ? "daily_summary = 0, announcements = 0"
    : category === "announcements" ? "announcements = 0"
    : ["daily_summary", "comments", "quests", "events", "level_up",
       "admin_alerts", "welcome"].includes(category) ? "daily_summary = 0"
    : null;
  if (!sets) return false;
  const res = await db.prepare(
    `UPDATE community_notification_prefs SET ${sets}, updated_at = ?
     WHERE community_id = ? AND unsubscribe_token_hash = ?`,
  ).bind(nowIso(), COMMUNITY_ID, await sha256(token)).run() as { meta?: { changes?: number } };
  return !!res.meta?.changes;
}

export interface EmailContent {
  subject: string; heading: string; body: string; ctaLabel: string; ctaPath: string;
  bodyPt?: string;
}

export function renderEmail(content: EmailContent, origin: string, unsubscribeUrl: string | null, brand: string = COMMUNITY_NAME, brandLogo = "", accentColor = "") {
  const cta = `${origin}${content.ctaPath}`;
  const paragraphs = content.body.split(/\n{2,}/).filter(Boolean);
  const pt = content.bodyPt ? parsePortableText(content.bodyPt) : null;
  const richHtml = pt?.length
    ? renderPortableEmailHtml(truncatePortable(pt, 2000), origin)
    : "";
  const html = renderEmailTemplate({
    brand, brandLogo: brandLogo || undefined, accentColor: accentColor || undefined,
    heading: content.heading,
    bodyHtml: richHtml || paragraphs
      .map((p) => `<p style="font-size:16px;line-height:1.6">${escapeHtml(p)}</p>`).join(""),
    ctaLabel: content.ctaLabel,
    ctaUrl: cta,
    footerHtml: unsubscribeUrl
      ? `<p style="font-size:12px;color:#5e5953;border-top:1px solid #e3ddd3;padding-top:14px">You receive this because you are a member of ${escapeHtml(brand)}. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#5e5953">Unsubscribe</a></p>`
      : null,
  });
  const text = `${content.heading}\n\n${content.body}\n\n${content.ctaLabel}: ${cta}` +
    (unsubscribeUrl ? `\n\nUnsubscribe: ${unsubscribeUrl}` : "");
  return { subject: content.subject, html, text };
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
}): Promise<number> {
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
    let queued = 0;
    for (const r of opts.recipients) {
      if (!r.email || !r.email.includes("@")) continue;
      if (!opts.transactional) {
        if (stopped.has(r.email.trim().toLowerCase())) continue;
        if (nonMandatoryCapReached(capCount)) break;
      }
      const { prefs, token } = await ensurePrefs(r.user_id);
      if (!prefsAllow(prefs, opts.category, opts.transactional)) continue;
      const unsub = opts.transactional ? null
        : `${origin}${COMMUNITY_PATH}/unsubscribe?token=${token}&category=${opts.category}`;
      const rendered = renderEmail(opts.content, origin, unsub, brand, brandInfo.logo, brandInfo.accent);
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
  } catch { return 0; }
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
  email?: { subject: string; body: string; ctaLabel?: string; ctaPath?: string; bodyPt?: string };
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
      subject: `[${brand}] ${opts.email.subject}`,
      heading: opts.email.subject,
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
  const queued = await notifyEvent({
    kind: "announcement", actorId: opts.authorId, recipients,
    text: opts.title,
    href: `${COMMUNITY_PATH}/feed/${opts.slug}`,
    email: {
      subject: opts.title,
      body: opts.body.slice(0, 2000) || "A new announcement was posted in the community.",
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
    content: {
      subject: `Welcome to ${brand}`,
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
      const expiry = longDate(String(r.tier_expires_at));
      const after = r.pending_tier
        ? ` Your scheduled ${r.pending_tier} plan then starts automatically.`
        : " After that you keep read-only access for 3 days, then return to Standard. Renewing extends from your current expiry — no paid time is lost.";
      n += await notifyEvent({
        kind: "plan", actorId: "system",
        recipients: [{ user_id: r.user_id, email: r.email }],
        text: `Your ${r.tier} plan ends on ${expiry}.`,
        href: `${COMMUNITY_PATH}/plans`,
        // H-7: bell only, summary carries it. H-1: mandatory email.
        lane: days === 1 ? "mandatory" : "summary",
        email: {
          subject: `Your ${r.tier} plan ends in 1 day`,
          body: `Your ${r.tier} plan ends on ${expiry}.${after}`,
          ctaLabel: "See plans", ctaPath: `${COMMUNITY_PATH}/plans`,
        },
        emailKind: "tier-expiring",
        dedupeKey: `tier-expiring:${days}:${r.user_id}:${expiry}`,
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
      const when = new Date(e.starts_at).toLocaleString("en-GB",
        { timeZone: e.timezone || "Asia/Makassar", dateStyle: "medium", timeStyle: "short" });
      n += await notifyEvent({
        kind: "event", actorId: "system", recipients,
        text: `${e.title} starts ${window === "1h" ? "within the hour" : "within a day"} (${when})`,
        href: `${COMMUNITY_PATH}/calendar`,
        email: {
          subject: `Tomorrow: ${e.title}`,
          body: `${e.title} starts within a day.`,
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
  let queued = 0;
  for (const member of members.results ?? []) {
    const items = await db.prepare(
      `SELECT id, text, actor_count FROM community_notifications
        WHERE community_id = ? AND user_id = ? AND read_at IS NULL
          AND emailed_at IS NULL AND created_at >= ? AND kind IN (${kinds})
        ORDER BY created_at DESC LIMIT 21`,
    ).bind(COMMUNITY_ID, member.user_id, since, ...SUMMARY_KINDS)
      .all<{ id: string; text: string; actor_count: number }>();
    const rows = items.results ?? [];
    if (!rows.length) continue;
    const shown = rows.slice(0, 20);
    const lines = shown.map((r) =>
      `• ${r.text}${r.actor_count > 1 ? ` (${r.actor_count})` : ""}`);
    if (rows.length > shown.length) lines.push("• …and more waiting for you.");
    const sent = await enqueueEmails({
      kind: "daily_summary", category: "daily_summary",
      recipients: [member],
      content: {
        subject: `Your ${brand} summary`,
        heading: "While you were away",
        body: lines.join("\n\n"),
        ctaLabel: "Open notifications",
        ctaPath: `${COMMUNITY_PATH}/notifications`,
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
