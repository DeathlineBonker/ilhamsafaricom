import { longDate } from "./dates";
// Email notifications: one dispatch door (notifyEvent) + outbox queue.
// Batch 2 kontrak notifikasi/email: registry in notifications.ts
// decides bell + email lane; prefs are TWO toggles; mandatory email
// has no toggle. Mailketing sends ONE recipient per API call, so
// every email is enqueued and drained by the cron hook.
import { COMMUNITY_ID, COMMUNITY_NAME, COMMUNITY_PATH } from "./constants";
import { getDb, getLevelConfig } from "./store";
import { effectiveTierSql } from "./schema";
import { effectiveGateAllows, gateForResource, levelForPoints } from "./rules";
import { parsePortableText, renderPortableEmailHtml, truncatePortable } from "./portable";
import {
  NOTIFICATION_REGISTRY, audience, notify,
  type NotificationKind, type Recipient,
} from "./notifications";
import {
  OUTBOX_DRAIN_BATCH, OUTBOX_DRAIN_BUDGET_MS, OUTBOX_MAX_ATTEMPTS,
  OUTBOX_RECLAIM_MINUTES as ENGINE_RECLAIM_MINUTES, OUTBOX_SEND_TIMEOUT_MS,
  OUTBOX_STALE_AFTER_MS, backoffMinutes, classifyEmailError, drainOutboxRows,
  enqueueOutboxRow, escapeHtml, extractMessageId, outboxStatus,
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

export {
  backoffMinutes, classifyEmailError, escapeHtml, extractMessageId,
};
export type { DrainResult, EmailErrorClass, OutboxStatus };
export const MAX_ATTEMPTS = OUTBOX_MAX_ATTEMPTS;
export const DRAIN_BATCH = OUTBOX_DRAIN_BATCH;
export const SEND_TIMEOUT_MS = OUTBOX_SEND_TIMEOUT_MS;
export const DRAIN_BUDGET_MS = OUTBOX_DRAIN_BUDGET_MS;
export const STALE_AFTER_MS = OUTBOX_STALE_AFTER_MS;
export const OUTBOX_RECLAIM_MINUTES = ENGINE_RECLAIM_MINUTES;

const sha256 = async (text: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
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
  return row?.site_origin || "https://ilhamsafari.com";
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

export function renderEmail(content: EmailContent, origin: string, unsubscribeUrl: string | null) {
  const cta = `${origin}${content.ctaPath}`;
  const paragraphs = content.body.split(/\n{2,}/).filter(Boolean);
  const pt = content.bodyPt ? parsePortableText(content.bodyPt) : null;
  const richHtml = pt?.length
    ? renderPortableEmailHtml(truncatePortable(pt, 2000), origin)
    : "";
  const html = renderEmailTemplate({
    brand: COMMUNITY_NAME,
    heading: content.heading,
    bodyHtml: richHtml || paragraphs
      .map((p) => `<p style="font-size:16px;line-height:1.6">${escapeHtml(p)}</p>`).join(""),
    ctaLabel: content.ctaLabel,
    ctaUrl: cta,
    footerHtml: unsubscribeUrl
      ? `<p style="font-size:12px;color:#5e5953;border-top:1px solid #e3ddd3;padding-top:14px">You receive this because you are a member of ${escapeHtml(COMMUNITY_NAME)}. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#5e5953">Unsubscribe</a></p>`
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

/** Enqueue one row per recipient, honoring the two toggles.
 *  Dedupe key makes replays no-ops. Best-effort. */
export async function enqueueEmails(opts: {
  kind: string; category: EmailCategory; recipients: Recipient[];
  content: EmailContent; origin?: string; transactional?: boolean;
  dedupePrefix: string;
}): Promise<number> {
  try {
    const origin = await resolveOrigin(opts.origin);
    const db = await getDb();
    let queued = 0;
    for (const r of opts.recipients) {
      if (!r.email || !r.email.includes("@")) continue;
      const { prefs, token } = await ensurePrefs(r.user_id);
      if (!prefsAllow(prefs, opts.category, opts.transactional)) continue;
      const unsub = opts.transactional ? null
        : `${origin}${COMMUNITY_PATH}/unsubscribe?token=${token}&category=${opts.category}`;
      const rendered = renderEmail(opts.content, origin, unsub);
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
      if (queuedRow) queued++;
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
  if (!opts.email || rule.lane === "none") return 0;
  const category: EmailCategory = rule.lane === "mandatory"
    ? "transactional"
    : rule.lane === "broadcast" ? "announcements" : "daily_summary";
  return enqueueEmails({
    kind: opts.emailKind ?? opts.kind,
    category,
    transactional: rule.lane === "mandatory",
    recipients,
    content: {
      subject: `[${COMMUNITY_NAME}] ${opts.email.subject}`,
      heading: opts.email.subject,
      body: opts.email.body,
      bodyPt: opts.email.bodyPt,
      ctaLabel: opts.email.ctaLabel ?? "Open the community",
      ctaPath: opts.email.ctaPath ?? opts.href,
    },
    origin: opts.origin,
    dedupePrefix: opts.dedupeKey,
  });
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

export async function claimBroadcast(): Promise<boolean> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT broadcast_min_interval_hours, last_broadcast_at FROM community WHERE id = ?",
  ).bind(COMMUNITY_ID).first<{ broadcast_min_interval_hours: number; last_broadcast_at: string | null }>();
  const intervalMs = (row?.broadcast_min_interval_hours ?? 72) * 3600 * 1000;
  if (row?.last_broadcast_at && Date.now() - new Date(row.last_broadcast_at).getTime() < intervalMs)
    return false;
  const claim = await db.prepare(
    `UPDATE community SET last_broadcast_at = ? WHERE id = ?
       AND (last_broadcast_at IS NULL OR last_broadcast_at <= ?)`,
  ).bind(nowIso(), COMMUNITY_ID, new Date(Date.now() - intervalMs).toISOString())
    .run() as { meta?: { changes?: number } };
  return !!claim.meta?.changes;
}

/** Enqueue a claimed broadcast: bell + email, gate-checked. */
export async function enqueueBroadcast(opts: BroadcastOpts): Promise<number> {
  const recipients = await gatedMembers(opts.authorId, opts.gateTier, opts.gateLevel);
  return notifyEvent({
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
}

export async function broadcastAnnouncement(opts: BroadcastOpts): Promise<number> {
  if (!(await claimBroadcast())) return -1;
  return enqueueBroadcast(opts);
}

/** Welcome: one realtime email once per member (matrix footnote). */
export async function sendWelcome(user: { id: string; email?: string | null; name?: string | null }, origin?: string) {
  if (!user.email) return 0;
  await notify(user.id, "system", "system",
    `Welcome to ${COMMUNITY_NAME}`, COMMUNITY_PATH, { dedupeKey: "welcome" });
  return enqueueEmails({
    kind: "welcome", category: "transactional", transactional: true,
    recipients: [{ user_id: user.id, email: user.email }],
    content: {
      subject: `Welcome to ${COMMUNITY_NAME}`,
      heading: `Welcome${user.name ? `, ${user.name.split(" ")[0]}` : ""}`,
      body: "You are in. Start with the feed, pick a course in the Classroom, and take your first Quest when you are ready.\n\nYour progress, points and level grow as you create — not just consume.",
      ctaLabel: "Open the community", ctaPath: COMMUNITY_PATH,
    },
    origin, dedupePrefix: "welcome",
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
  send: SendFn, limit = DRAIN_BATCH,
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

export async function communityOutboxStatus(dbArg?: any): Promise<OutboxStatus> {
  const db = dbArg ?? await getDb();
  return outboxStatus(db, communityOutbox());
}

/** Plan expiry: H-7 bell + summary lane, H-1 bell + mandatory email
 *  (matrix). Dedupe per member+expiry+window. */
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
         AND m.tier_expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)`,
    ).bind(COMMUNITY_ID, `+${days - 1} days`, `+${days} days`).all<any>();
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
        email: days === 1 ? {
          subject: `Your ${r.tier} plan ends in 1 day`,
          body: `Your ${r.tier} plan ends on ${expiry}.${after}`,
          ctaLabel: "See plans", ctaPath: `${COMMUNITY_PATH}/plans`,
        } : undefined,
        emailKind: "tier-expiring",
        dedupeKey: `tier-expiring:${days}:${r.user_id}:${expiry}`,
      });
      if (days === 7) {
        // Summary lane until Batch 3 engine: gated email, deduped.
        n += await enqueueEmails({
          kind: "tier-expiring", category: "daily_summary",
          recipients: [{ user_id: r.user_id, email: r.email }],
          content: {
            subject: `Your ${r.tier} plan ends in 7 days`,
            heading: "Your plan is ending soon",
            body: `Your ${r.tier} plan ends on ${expiry}.${after}`,
            ctaLabel: "See plans", ctaPath: `${COMMUNITY_PATH}/plans`,
          },
          dedupePrefix: `tier-expiring:7:${r.user_id}:${expiry}`,
        });
      }
    }
  }
  return n;
}

/** Event reminders: bell + summary lane, 24h window (matrix: one
 *  reminder, in the summary; 1h bell only). Dedupe per event. */
export async function sweepEventReminders(nowMs = Date.now()): Promise<number> {
  const db = await getDb(); let n = 0;
  for (const [window, fromH, toH] of [["24h", 1, 24], ["1h", 0, 1]] as const) {
    const rows = await db.prepare(
      `SELECT e.id, e.title, e.starts_at, e.timezone, e.location, e.join_url,
              e.gate_tier, e.gate_level, m.user_id, m.email
       FROM community_events e
       JOIN community_rsvps r ON r.event_id = e.id AND r.status = 'going'
       JOIN community_memberships m ON m.user_id = r.user_id
         AND m.community_id = e.community_id AND m.status = 'active' AND m.email <> ''
       WHERE e.community_id = ? AND e.status = 'published'
         AND e.starts_at > ? AND e.starts_at <= ? LIMIT 500`,
    ).bind(COMMUNITY_ID, new Date(nowMs + fromH * 3600000).toISOString(),
      new Date(nowMs + toH * 3600000).toISOString()).all<any>().catch(() => ({ results: [] as any[] }));
    const byEvent = new Map<string, any[]>();
    for (const r of rows.results ?? []) byEvent.set(r.id, [...(byEvent.get(r.id) ?? []), r]);
    for (const [eventId, members] of byEvent) {
      const e = members[0];
      const allowed = new Set((await gatedMembers(undefined, e.gate_tier, e.gate_level)).map((x) => x.user_id));
      const recipients = members.filter((m: any) => allowed.has(m.user_id));
      if (!recipients.length) continue;
      const when = new Date(e.starts_at).toLocaleString("en-GB",
        { timeZone: e.timezone || "Asia/Makassar", dateStyle: "medium", timeStyle: "short" });
      n += await notifyEvent({
        kind: "event", actorId: "system", recipients,
        text: `${e.title} starts ${window === "1h" ? "within the hour" : "within a day"}`,
        href: `${COMMUNITY_PATH}/calendar`,
        email: window === "24h" ? {
          subject: `Tomorrow: ${e.title}`,
          body: `Starts ${when} (${e.timezone || "Asia/Makassar"}).${e.location ? ` Location: ${e.location}.` : ""}${e.join_url ? ` Join: ${e.join_url}` : ""}`,
          ctaLabel: "Open calendar", ctaPath: `${COMMUNITY_PATH}/calendar`,
        } : undefined,
        emailKind: "event_reminder",
        dedupeKey: `event-reminder:${window}:${eventId}`,
      });
    }
  }
  return n;
}
