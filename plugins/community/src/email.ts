// Email notifications Phase 1+2: one dispatch door + outbox queue.
// Mailketing sends ONE recipient per API call, so every email is enqueued
// (one row per recipient) and drained in bounded batches by the EmDash
// cron hook. Nothing here sends synchronously inside a member request.
import { COMMUNITY_ID, COMMUNITY_NAME, COMMUNITY_PATH } from "./constants";
import { getDb } from "./store";

export type EmailCategory = "announcements" | "quests" | "admin_alerts" | "welcome";
export const EMAIL_CATEGORIES: EmailCategory[] = ["announcements", "quests", "admin_alerts", "welcome"];

export interface NotificationPrefs {
  announcements: boolean;
  quests: boolean;
  admin_alerts: boolean;
  welcome: boolean;
  /** Master switch for all non-transactional email. */
  email_all: boolean;
}

export const DEFAULT_PREFS: NotificationPrefs = {
  announcements: true, quests: true, admin_alerts: true, welcome: true, email_all: true,
};

/** Pure opt-out decision (unit-tested). Transactional always sends. */
export function prefsAllow(prefs: NotificationPrefs, category: EmailCategory, transactional = false): boolean {
  if (transactional) return true;
  return prefs.email_all && prefs[category];
}

/** Retry backoff minutes by attempt count (unit-tested). */
export function backoffMinutes(attempts: number): number {
  return Math.min(60, 5 * 2 ** Math.max(0, attempts - 1));
}
export const MAX_ATTEMPTS = 5;
export const DRAIN_BATCH = 50;

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const sha256 = async (text: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const randomToken = () =>
  [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
const nowIso = () => new Date().toISOString();

/** Absolute-link origin: caller-supplied wins, then the last origin a
 *  member request taught us, then production. Staging emails therefore
 *  link to staging once any member has visited staging. */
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
  announcements: number; quests: number; admin_alerts: number; welcome: number;
  email_all: number; unsubscribe_token_hash: string;
}
const toPrefs = (r: PrefsRow | null): NotificationPrefs => r ? {
  announcements: r.announcements === 1, quests: r.quests === 1,
  admin_alerts: r.admin_alerts === 1, welcome: r.welcome === 1, email_all: r.email_all === 1,
} : { ...DEFAULT_PREFS };

/** Prefs row is created lazily. The unsubscribe token rotates on every
 *  enqueue (only its hash is stored), so every email carries a working
 *  no-login unsubscribe link and the newest link wins. */
async function ensurePrefs(userId: string): Promise<{ prefs: NotificationPrefs; token: string }> {
  const db = await getDb();
  const token = randomToken();
  const hash = await sha256(token);
  await db.prepare(
    `INSERT INTO community_notification_prefs
       (community_id, user_id, unsubscribe_token_hash, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(community_id, user_id) DO UPDATE SET unsubscribe_token_hash = excluded.unsubscribe_token_hash`,
  ).bind(COMMUNITY_ID, userId, hash, nowIso()).run();
  const row = await db.prepare(
    "SELECT announcements, quests, admin_alerts, welcome, email_all, unsubscribe_token_hash FROM community_notification_prefs WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).first<PrefsRow>();
  return { prefs: toPrefs(row), token };
}

export async function getPrefs(userId: string): Promise<NotificationPrefs> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT announcements, quests, admin_alerts, welcome, email_all, unsubscribe_token_hash FROM community_notification_prefs WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).first<PrefsRow>();
  return toPrefs(row);
}

export async function updatePrefs(userId: string, patch: Partial<NotificationPrefs>): Promise<NotificationPrefs> {
  await ensurePrefs(userId);
  const db = await getDb();
  const sets: string[] = []; const binds: unknown[] = [];
  for (const key of [...EMAIL_CATEGORIES, "email_all"] as const) {
    if (typeof patch[key] === "boolean") { sets.push(`${key} = ?`); binds.push(patch[key] ? 1 : 0); }
  }
  if (sets.length) {
    await db.prepare(
      `UPDATE community_notification_prefs SET ${sets.join(", ")}, updated_at = ? WHERE community_id = ? AND user_id = ?`,
    ).bind(...binds, nowIso(), COMMUNITY_ID, userId).run();
  }
  return getPrefs(userId);
}

/** Unsubscribe without login. Token is hashed at rest; category "all"
 *  flips the master switch, otherwise just that category. */
export async function unsubscribeByToken(token: string, category: string): Promise<boolean> {
  if (!token || token.length < 32) return false;
  const db = await getDb();
  const column = category === "all" ? "email_all"
    : (EMAIL_CATEGORIES as string[]).includes(category) ? category : null;
  if (!column) return false;
  const res = await db.prepare(
    `UPDATE community_notification_prefs SET ${column} = 0, updated_at = ?
     WHERE community_id = ? AND unsubscribe_token_hash = ?`,
  ).bind(nowIso(), COMMUNITY_ID, await sha256(token)).run() as { meta?: { changes?: number } };
  return !!res.meta?.changes;
}

export interface EmailContent { subject: string; heading: string; body: string; ctaLabel: string; ctaPath: string }

/** One warm-paper layout for every kind; footer carries unsubscribe for
 *  non-transactional mail. Body is plain text, always escaped. */
export function renderEmail(content: EmailContent, origin: string, unsubscribeUrl: string | null) {
  const cta = `${origin}${content.ctaPath}`;
  const paragraphs = content.body.split(/\n{2,}/).filter(Boolean);
  const html = `<!doctype html><html><body style="margin:0;background:#f4f0e8;font-family:Georgia,serif;color:#1c1a18">
<div style="max-width:560px;margin:0 auto;padding:32px 24px">
<p style="letter-spacing:.14em;font-size:12px;text-transform:uppercase;color:#5e5953">${escapeHtml(COMMUNITY_NAME)}</p>
<h1 style="font-size:26px;line-height:1.25;margin:8px 0 16px">${escapeHtml(content.heading)}</h1>
${paragraphs.map((p) => `<p style="font-size:16px;line-height:1.6">${escapeHtml(p)}</p>`).join("")}
<p style="margin:28px 0"><a href="${escapeHtml(cta)}" style="background:#3f5244;color:#fbf9f5;padding:12px 22px;border-radius:4px;text-decoration:none;font-family:Helvetica,Arial,sans-serif;font-size:15px">${escapeHtml(content.ctaLabel)}</a></p>
<p style="font-size:13px;color:#5e5953">Or open: ${escapeHtml(cta)}</p>
${unsubscribeUrl ? `<p style="font-size:12px;color:#5e5953;border-top:1px solid #e3ddd3;padding-top:14px">You receive this because you are a member of ${escapeHtml(COMMUNITY_NAME)}. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#5e5953">Unsubscribe</a></p>` : ""}
</div></body></html>`;
  const text = `${content.heading}\n\n${content.body}\n\n${content.ctaLabel}: ${cta}` +
    (unsubscribeUrl ? `\n\nUnsubscribe: ${unsubscribeUrl}` : "");
  return { subject: content.subject, html, text };
}

interface Recipient { user_id: string; email: string }

/** Enqueue one row per recipient (Mailketing: 1 recipient/call), honoring
 *  prefs + active membership. Dedupe key makes replays no-ops.
 *  Best-effort: never breaks the action that triggered it. */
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
      const res = await db.prepare(
        `INSERT OR IGNORE INTO community_email_outbox
           (id, community_id, user_id, email, kind, category, subject, html, text,
            status, attempts, dedupe_key, scheduled_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
      ).bind(crypto.randomUUID(), COMMUNITY_ID, r.user_id, r.email, opts.kind, opts.category,
        rendered.subject, rendered.html, rendered.text,
        `${opts.dedupePrefix}:${r.user_id}`, nowIso(), nowIso()).run() as { meta?: { changes?: number } };
      queued += res.meta?.changes ?? 0;
    }
    return queued;
  } catch { return 0; }
}

async function activeMembers(excludeUserId?: string): Promise<Recipient[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT user_id, email FROM community_memberships
     WHERE community_id = ? AND status = 'active' AND email <> ''`,
  ).bind(COMMUNITY_ID).all<Recipient>();
  return (rows.results ?? []).filter((r) => r.user_id !== excludeUserId);
}

async function staffMembers(excludeUserId?: string): Promise<Recipient[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT user_id, email FROM community_memberships
     WHERE community_id = ? AND status = 'active' AND staff_role >= 20 AND email <> ''`,
  ).bind(COMMUNITY_ID).all<Recipient>();
  return (rows.results ?? []).filter((r) => r.user_id !== excludeUserId);
}

// ---------- Phase 2 events ----------

/** Admin announcement broadcast with frequency brake (Skool: 72h default,
 *  admin-configurable via community.broadcast_min_interval_hours).
 *  Returns queued count, or -1 when the brake blocks it. */
export async function broadcastAnnouncement(opts: {
  postId: string; slug: string; title: string; body: string; authorId: string; origin?: string;
}): Promise<number> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT broadcast_min_interval_hours, last_broadcast_at FROM community WHERE id = ?",
  ).bind(COMMUNITY_ID).first<{ broadcast_min_interval_hours: number; last_broadcast_at: string | null }>();
  const intervalMs = (row?.broadcast_min_interval_hours ?? 72) * 3600 * 1000;
  if (row?.last_broadcast_at && Date.now() - new Date(row.last_broadcast_at).getTime() < intervalMs)
    return -1;
  // Claim the brake first so two staff posts cannot both broadcast.
  const claim = await db.prepare(
    `UPDATE community SET last_broadcast_at = ? WHERE id = ?
       AND (last_broadcast_at IS NULL OR last_broadcast_at <= ?)`,
  ).bind(nowIso(), COMMUNITY_ID, new Date(Date.now() - intervalMs).toISOString())
    .run() as { meta?: { changes?: number } };
  if (!claim.meta?.changes) return -1;
  return enqueueEmails({
    kind: "announcement", category: "announcements",
    recipients: await activeMembers(opts.authorId),
    content: {
      subject: `[${COMMUNITY_NAME}] ${opts.title}`,
      heading: opts.title,
      body: opts.body.slice(0, 2000) || "A new announcement was posted in the community.",
      ctaLabel: "Read the announcement",
      ctaPath: `${COMMUNITY_PATH}/feed/${opts.slug}`,
    },
    origin: opts.origin, dedupePrefix: `announcement:${opts.postId}`,
  });
}

export async function sendWelcome(user: { id: string; email?: string | null; name?: string | null }, origin?: string) {
  if (!user.email) return 0;
  return enqueueEmails({
    kind: "welcome", category: "welcome",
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

export async function notifyQuestSubmission(opts: {
  submissionId: string; questTitle: string; memberName: string; submitterId: string; origin?: string;
}) {
  return enqueueEmails({
    kind: "quest_submission", category: "admin_alerts",
    recipients: await staffMembers(opts.submitterId),
    content: {
      subject: `[${COMMUNITY_NAME}] Quest submission waiting for review`,
      heading: "Quest submission waiting for review",
      body: `${opts.memberName || "A member"} submitted work for "${opts.questTitle}". Review it in Manage or the Quests tab.`,
      ctaLabel: "Review submissions", ctaPath: `${COMMUNITY_PATH}/quests`,
    },
    origin: opts.origin, dedupePrefix: `quest-submission:${opts.submissionId}`,
  });
}

export async function notifyReport(opts: {
  reportKey: string; targetType: string; reporterId: string; origin?: string;
}) {
  return enqueueEmails({
    kind: "report", category: "admin_alerts",
    recipients: await staffMembers(opts.reporterId),
    content: {
      subject: `[${COMMUNITY_NAME}] Content reported`,
      heading: "Content reported",
      body: `A member reported a ${opts.targetType}. Open the moderation queue to review it.`,
      ctaLabel: "Open moderation", ctaPath: `${COMMUNITY_PATH}/manage#overview`,
    },
    origin: opts.origin, dedupePrefix: `report:${opts.reportKey}`,
  });
}

// ---------- Drain (cron) ----------

export type SendFn = (msg: { to: string; subject: string; html: string; text: string }) => Promise<unknown>;

/** Send a bounded batch, one recipient per call. Each row is claimed
 *  atomically (pending -> sending) so overlapping cron runs never
 *  double-send; failures retry with backoff, then park as failed. */
export async function drainOutbox(send: SendFn, limit = DRAIN_BATCH): Promise<{ sent: number; failed: number; retried: number }> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT id, email, subject, html, text, attempts FROM community_email_outbox
     WHERE community_id = ? AND status = 'pending' AND scheduled_at <= ?
     ORDER BY created_at ASC LIMIT ?`,
  ).bind(COMMUNITY_ID, nowIso(), limit)
    .all<{ id: string; email: string; subject: string; html: string; text: string; attempts: number }>();
  let sent = 0, failed = 0, retried = 0;
  for (const row of rows.results ?? []) {
    const claim = await db.prepare(
      "UPDATE community_email_outbox SET status = 'sending' WHERE id = ? AND status = 'pending'",
    ).bind(row.id).run() as { meta?: { changes?: number } };
    if (!claim.meta?.changes) continue;
    try {
      await send({ to: row.email, subject: row.subject, html: row.html, text: row.text });
      await db.prepare(
        "UPDATE community_email_outbox SET status = 'sent', sent_at = ? WHERE id = ?",
      ).bind(nowIso(), row.id).run();
      sent++;
    } catch (e) {
      const attempts = row.attempts + 1;
      const message = e instanceof Error ? e.message.slice(0, 300) : "send failed";
      if (attempts >= MAX_ATTEMPTS) {
        await db.prepare(
          "UPDATE community_email_outbox SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?",
        ).bind(attempts, message, row.id).run();
        failed++;
      } else {
        await db.prepare(
          `UPDATE community_email_outbox SET status = 'pending', attempts = ?,
             last_error = ?, scheduled_at = ? WHERE id = ?`,
        ).bind(attempts, message,
          new Date(Date.now() + backoffMinutes(attempts) * 60000).toISOString(), row.id).run();
        retried++;
      }
    }
  }
  return { sent, failed, retried };
}

export async function outboxStats() {
  const db = await getDb();
  const rows = await db.prepare(
    "SELECT status, COUNT(*) AS n FROM community_email_outbox WHERE community_id = ? GROUP BY status",
  ).bind(COMMUNITY_ID).all<{ status: string; n: number }>();
  return Object.fromEntries((rows.results ?? []).map((r) => [r.status, r.n]));
}

export async function sweepTierExpiryReminders(): Promise<number> {
  const db = await getDb(); let n = 0;
  for (const days of [7, 1]) {
    // Entitlement-aware (A2): remind only when the expiring grant is the
    // member's effective tier and no same/higher grant covers beyond it.
    // A lower fallback grant (e.g. lifetime Premium under timed VIP) is
    // named honestly instead of implying a drop to Standard.
    const rows = await db.prepare(
      `SELECT g.id AS grant_id, g.user_id, m.email, g.tier, g.expires_at AS tier_expires_at,
         (SELECT g2.tier FROM community_entitlement_grants g2
           WHERE g2.community_id = g.community_id AND g2.user_id = g.user_id
             AND g2.revoked_at IS NULL AND g2.id != g.id
             AND (CASE g2.tier WHEN 'vip' THEN 2 WHEN 'premium' THEN 1 ELSE 0 END)
               < (CASE g.tier WHEN 'vip' THEN 2 WHEN 'premium' THEN 1 ELSE 0 END)
             AND (g2.expires_at IS NULL OR g2.expires_at > g.expires_at)
           ORDER BY CASE g2.tier WHEN 'vip' THEN 2 WHEN 'premium' THEN 1 ELSE 0 END DESC
           LIMIT 1) AS fallback_tier
       FROM community_entitlement_grants g
       JOIN community_memberships m
         ON m.community_id = g.community_id AND m.user_id = g.user_id AND m.status = 'active'
       WHERE g.community_id = ? AND g.revoked_at IS NULL AND g.expires_at IS NOT NULL
         AND g.expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)
         AND g.expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)
         AND NOT EXISTS (SELECT 1 FROM community_entitlement_grants g3
           WHERE g3.community_id = g.community_id AND g3.user_id = g.user_id
             AND g3.revoked_at IS NULL AND g3.id != g.id
             AND (CASE g3.tier WHEN 'vip' THEN 2 WHEN 'premium' THEN 1 ELSE 0 END)
               >= (CASE g.tier WHEN 'vip' THEN 2 WHEN 'premium' THEN 1 ELSE 0 END)
             AND (g3.expires_at IS NULL OR g3.expires_at > g.expires_at))`)
      .bind(COMMUNITY_ID, `+${days - 1} days`, `+${days} days`).all<any>();
    for (const r of rows.results ?? []) n += await enqueueEmails({
      kind: "tier-expiring", category: "welcome", transactional: true,
      recipients: [{ user_id: r.user_id, email: r.email }],
      content: { subject: `Your ${r.tier} access ends in ${days} day${days > 1 ? "s" : ""}`,
        heading: "Your access is ending soon",
        body: `Your ${r.tier} access ends on ${String(r.tier_expires_at).slice(0, 10)}.` +
          (r.fallback_tier
            ? ` You will return to your ${r.fallback_tier} access — renew ${r.tier} to keep it.`
            : " Renew to keep it — buying again stacks on your remaining time."),
        ctaLabel: "Renew access", ctaPath: `${COMMUNITY_PATH}/plans` },
      dedupePrefix: `tier-expiring:${days}:${r.grant_id}:${String(r.tier_expires_at).slice(0, 10)}`,
    });
  }
  return n;
}
