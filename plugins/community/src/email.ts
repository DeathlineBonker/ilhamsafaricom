import { longDate } from "./dates";
// Email notifications Phase 1+2: one dispatch door + outbox queue.
// Mailketing sends ONE recipient per API call, so every email is enqueued
// (one row per recipient) and drained in bounded batches by the EmDash
// cron hook. Nothing here sends synchronously inside a member request.
import { COMMUNITY_ID, COMMUNITY_NAME, COMMUNITY_PATH } from "./constants";
import { currentOwnerId, getDb, getLevelConfig } from "./store";
import { membershipStaffPersonIds } from "./identity";
import { effectiveTierSql } from "./schema";
import { effectiveGateAllows, gateForResource, levelForPoints, levelTitle } from "./rules";
import { parsePortableText, renderPortableEmailHtml, truncatePortable } from "./portable";
import {
  OUTBOX_DRAIN_BATCH, OUTBOX_DRAIN_BUDGET_MS, OUTBOX_MAX_ATTEMPTS,
  OUTBOX_RECLAIM_MINUTES as ENGINE_RECLAIM_MINUTES, OUTBOX_SEND_TIMEOUT_MS,
  OUTBOX_STALE_AFTER_MS, backoffMinutes, classifyEmailError, drainOutboxRows,
  enqueueOutboxRow, escapeHtml, extractMessageId, outboxStatus,
  renderEmailTemplate, requeueOutboxRows,
  type DrainResult, type EmailErrorClass, type EmailOutboxConfig,
  type EmailSendFn, type OutboxStatus,
} from "../../../src/lib/email-outbox";

export type EmailCategory = "announcements" | "quests" | "events" | "comments" | "level_up" | "admin_alerts" | "welcome" | "transactional";
export const EMAIL_CATEGORIES: EmailCategory[] = ["announcements", "quests", "events", "comments", "level_up", "admin_alerts", "welcome"];
export type AdminAlertType = "reports" | "queue" | "payments" | "quests" | "system";

export interface NotificationPrefs {
  announcements: boolean;
  quests: boolean;
  events: boolean;
  comments: boolean;
  level_up: boolean;
  admin_alerts: boolean;
  admin_reports: boolean;
  admin_queue: boolean;
  admin_payments: boolean;
  admin_quests: boolean;
  admin_system: boolean;
  welcome: boolean;
  /** Master switch for all non-transactional email. */
  email_all: boolean;
  /** Category slugs member subscribed to for new-post email. */
  category_subs: string[];
}

export const DEFAULT_PREFS: NotificationPrefs = {
  announcements: true, quests: true, events: true, comments: true, level_up: true,
  admin_alerts: true, admin_reports: true, admin_queue: true, admin_payments: true,
  admin_quests: true, admin_system: true, welcome: true, email_all: true, category_subs: [],
};

/** Pure opt-out decision (unit-tested). Transactional always sends. */
export function prefsAllow(prefs: NotificationPrefs, category: EmailCategory, transactional = false): boolean {
  if (transactional || category === "transactional") return true;
  return prefs.email_all && prefs[category as keyof NotificationPrefs] === true;
}

/** Queue priority (notification contract 1): transactional first,
 *  admin alerts, social, broadcast last — a broadcast can never
 *  block a ban/plan/moderation email behind it. FIFO inside a tier. */
export function emailPriority(category: EmailCategory, kind: string): number {
  if (category === "transactional") return 0;
  if (category === "admin_alerts") return 1;
  if (kind === "announcement" || kind === "category_post") return 3;
  return 2;
}

// Queue mechanics (backoff, classify, claim/retry/reclaim, status,
// requeue, template, escape) live in the ONE shared engine,
// src/lib/email-outbox.ts. Community keeps its table, kinds, copy
// and recipients; these re-exports keep existing callers working.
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

interface PrefsRow { [k: string]: number | string | null | undefined;
  email_all: number; unsubscribe_token_hash: string; category_subs?: string | null;
  unsubscribe_token?: string | null;
}
const PREF_COLS = "announcements, quests, events, comments, level_up, admin_alerts, admin_reports, admin_queue, admin_payments, admin_quests, admin_system, welcome, email_all, unsubscribe_token_hash, unsubscribe_token, category_subs";
const boolCol = (r: PrefsRow, k: string) => r[k] === undefined || r[k] === null ? true : r[k] === 1;
const toPrefs = (r: PrefsRow | null): NotificationPrefs => r ? {
  announcements: boolCol(r,"announcements"), quests: boolCol(r,"quests"), events: boolCol(r,"events"),
  comments: boolCol(r,"comments"), level_up: boolCol(r,"level_up"),
  admin_alerts: boolCol(r,"admin_alerts"), admin_reports: boolCol(r,"admin_reports"),
  admin_queue: boolCol(r,"admin_queue"), admin_payments: boolCol(r,"admin_payments"),
  admin_quests: boolCol(r,"admin_quests"), admin_system: boolCol(r,"admin_system"),
  welcome: boolCol(r,"welcome"), email_all: r.email_all === 1,
  category_subs: (() => { try { const v = JSON.parse(r.category_subs ?? "[]"); return Array.isArray(v) ? v.filter((x: unknown) => typeof x === "string") : []; } catch { return []; } })(),
} : { ...DEFAULT_PREFS };

/** Prefs row is created lazily. The unsubscribe token is STABLE per
 *  member (v35 stores it beside its hash; it only flips email prefs):
 *  every email ever sent carries a working no-login unsubscribe link,
 *  not just the newest one. Legacy rows get a token once, then keep it. */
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
      // Legacy row: claim a stable token only if still unset, so two
      // concurrent enqueues cannot rotate each other's link.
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

export async function updatePrefs(userId: string, patch: Partial<NotificationPrefs>): Promise<NotificationPrefs> {
  await ensurePrefs(userId);
  const db = await getDb();
  const sets: string[] = []; const binds: unknown[] = [];
  for (const key of [...EMAIL_CATEGORIES, "admin_reports", "admin_queue", "admin_payments", "admin_quests", "admin_system", "email_all"] as const) {
    const v = (patch as Record<string, unknown>)[key]; if (typeof v === "boolean") { sets.push(`${key} = ?`); binds.push(v ? 1 : 0); }
  }
  if (Array.isArray(patch.category_subs)) {
    sets.push("category_subs = ?");
    binds.push(JSON.stringify([...new Set(patch.category_subs.filter((x) => typeof x === "string" && /^[a-z0-9-]{1,64}$/.test(x)))].slice(0, 50)));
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

export interface EmailContent {
  subject: string; heading: string; body: string; ctaLabel: string; ctaPath: string;
  /** ED-33: announcement PT for rich HTML; text version stays plain. */
  bodyPt?: string;
}

/** One warm-paper layout for every kind; footer carries unsubscribe for
 *  non-transactional mail. Plain body is always escaped; announcement
 *  PT (ED-33) renders simple rich HTML with real link anchors, while
 *  the text version keeps the plain projection with full URLs. */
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

interface Recipient { user_id: string; email: string }

/** Community's parameters for the shared engine: own table, scope,
 *  stale gate (transactional exempt), bell alert on failure. The
 *  table itself is schema.ts v43 — no runtime DDL here anymore. */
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

/** Enqueue one row per recipient (Mailketing: 1 recipient/call), honoring
 *  prefs + active membership. Dedupe key makes replays no-ops.
 *  Best-effort: never breaks the action that triggered it. */
export async function enqueueEmails(opts: {
  kind: string; category: EmailCategory; recipients: Recipient[];
  content: EmailContent; origin?: string; transactional?: boolean;
  dedupePrefix: string; adminType?: AdminAlertType;
}): Promise<number> {
  try {
    const origin = await resolveOrigin(opts.origin);
    const db = await getDb();
    let queued = 0;
    for (const r of opts.recipients) {
      if (!r.email || !r.email.includes("@")) continue;
      const { prefs, token } = await ensurePrefs(r.user_id);
      if (!prefsAllow(prefs, opts.category, opts.transactional)) continue;
      if (opts.category === "admin_alerts" && opts.adminType
        && prefs[`admin_${opts.adminType}` as keyof NotificationPrefs] !== true) continue;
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

async function activeMembers(excludeUserId?: string): Promise<Recipient[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT user_id, email FROM community_memberships
     WHERE community_id = ? AND status = 'active' AND email <> ''`,
  ).bind(COMMUNITY_ID).all<Recipient>();
  return (rows.results ?? []).filter((r) => r.user_id !== excludeUserId);
}

/** One inbox, one alert: membershipStaffPersonIds returns BOTH the EmDash
 *  id and the linked person_id for one human, and each can hold an
 *  active membership with the same email — without this, the owner
 *  got the proof email twice (Stage 4 live, 15:35 + 15:38) and the
 *  bell on both persons. The explicit owner's row wins so bell +
 *  prefs land on the owner person. */
export function dedupeStaffRecipients(
  rows: Recipient[], ownerId?: string | null,
): Recipient[] {
  const byEmail = new Map<string, Recipient>();
  for (const r of rows) {
    const key = r.email.trim().toLowerCase();
    if (!key) continue;
    const kept = byEmail.get(key);
    if (!kept || (ownerId && r.user_id === ownerId)) byEmail.set(key, r);
  }
  return [...byEmail.values()];
}

async function staffMembers(excludeUserId?: string): Promise<Recipient[]> {
  const db = await getDb();
  // Kontrak D: recipients by LIVE EmDash role (+ explicit owner,
  // who may hold no staff role), never a mirror — a
  // downgraded staff stops receiving admin alerts at once.
  const ids = new Set(await membershipStaffPersonIds(db));
  const ownerId = await currentOwnerId(db).catch(() => null);
  if (ownerId) ids.add(ownerId);
  const list = [...ids].filter((id) => id !== excludeUserId);
  const out: Recipient[] = [];
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50);
    const rows = await db.prepare(
      `SELECT user_id, email FROM community_memberships
        WHERE community_id = ? AND status = 'active' AND email <> ''
          AND user_id IN (${part.map(() => "?").join(",")})`,
    ).bind(COMMUNITY_ID, ...part).all<Recipient>();
    out.push(...(rows.results ?? []));
  }
  return dedupeStaffRecipients(out, ownerId);
}

/** Email audience = the gate owner's answer for an active member
 *  (Kontrak E; no staff/override bypass here — stricter, kept). */
export function emailGateAllows(
  gateTier: string | null | undefined, gateLevel: number,
  memberTier: string, memberLevel: number,
): boolean {
  return effectiveGateAllows(
    gateForResource({ gate_tier: gateTier, gate_level: gateLevel }),
    { tier: memberTier, level: memberLevel, activeMember: true });
}
/** Members whose tier+level pass a post gate (announcement/category mail
 *  must never leak gated content to members without access). */
async function gatedMembers(excludeUserId: string | undefined, gateTier?: string | null, gateLevel = 0): Promise<Recipient[]> {
  const gate = gateForResource({ gate_tier: gateTier, gate_level: gateLevel });
  if (gate.tier !== "premium" && gate.tier !== "vip" && gate.level === 0)
    return activeMembers(excludeUserId);
  const db = await getDb();
  // Effective tier, never the raw column: an expired/pending/grace plan
  // must not receive gated content (announcement, category mail, event
  // reminder join_url) just because m.tier still says premium/vip.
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

export async function notifyModerationDecision(opts: { userId: string; email: string; decision: string; origin?: string; eventKey?: string }) {
  if (!opts.email) return 0;
  return enqueueEmails({
    kind: "moderation_decision", category: "transactional", transactional: true,
    recipients: [{ user_id: opts.userId, email: opts.email }],
    content: { subject: `[${COMMUNITY_NAME}] Moderation update`,
      heading: "Moderation update", body: opts.decision,
      ctaLabel: "Open the community", ctaPath: COMMUNITY_PATH },
    origin: opts.origin, dedupePrefix: `moderation:${opts.userId}:${opts.eventKey ?? opts.decision}`,
  });
}

export async function notifyQuestDecision(opts: { userId: string; email: string; approved: boolean; points: number; origin?: string; submissionId?: string }) {
  if (!opts.email) return 0;
  return enqueueEmails({
    kind: "quest_decision", category: "quests",
    recipients: [{ user_id: opts.userId, email: opts.email }],
    content: { subject: opts.approved ? "Quest approved" : "Quest sent back for revision",
      heading: opts.approved ? `Quest approved (+${opts.points} pts)` : "Quest sent back for revision",
      body: opts.approved ? "Your quest submission was approved and points were added." : "Your quest submission needs another pass. Open Quests to see the review.",
      ctaLabel: "Open Quests", ctaPath: `${COMMUNITY_PATH}/quests` },
    origin: opts.origin, dedupePrefix: `quest-decision:${opts.submissionId ?? opts.userId}`,
  });
}

/** New-post email to members subscribed to that category (gate-checked). */
export async function notifyCategorySubscribers(opts: {
  postId: string; slug: string; title: string; categorySlug: string; authorId: string;
  gateTier?: string | null; gateLevel?: number; origin?: string;
}) {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT m.user_id, m.email, p.category_subs FROM community_memberships m
     JOIN community_notification_prefs p ON p.user_id = m.user_id AND p.community_id = m.community_id
     WHERE m.community_id = ? AND m.status = 'active' AND m.email <> ''`,
  ).bind(COMMUNITY_ID).all<Recipient & { category_subs: string | null }>().catch(() => ({ results: [] as any[] }));
  const subs = (rows.results ?? []).filter((r: any) => {
    try { return JSON.parse(r.category_subs ?? "[]").includes(opts.categorySlug); } catch { return false; }
  });
  if (!subs.length) return 0;
  const allowed = new Set((await gatedMembers(opts.authorId, opts.gateTier, opts.gateLevel)).map((r) => r.user_id));
  return enqueueEmails({
    kind: "category_post", category: "announcements",
    recipients: subs.filter((r: any) => allowed.has(r.user_id)),
    content: { subject: `[${COMMUNITY_NAME}] New post: ${opts.title}`, heading: opts.title,
      body: "A new post was published in a category you follow.",
      ctaLabel: "Read the post", ctaPath: `${COMMUNITY_PATH}/feed/${opts.slug}` },
    origin: opts.origin, dedupePrefix: `category-post:${opts.postId}`,
  });
}

// ---------- Phase 2 events ----------

export interface BroadcastOpts {
  postId: string; slug: string; title: string; body: string; bodyPt?: string; authorId: string; origin?: string;
  gateTier?: string | null; gateLevel?: number;
}

/** Stage D split: the brake claim is two cheap queries and stays in
 *  the response path (the poster must learn "blocked by frequency
 *  limit" synchronously); recipient resolution + per-recipient
 *  outbox inserts are the expensive part and move behind waitUntil
 *  via enqueueBroadcast. Returns false when the brake blocks. */
/** Read-only brake check (no claim): ms until a broadcast may send,
 *  0 when clear. MCP preview uses it so a blocked broadcast fails
 *  before a confirmation token is issued or consumed. */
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
  // Claim the brake first so two staff posts cannot both broadcast.
  const claim = await db.prepare(
    `UPDATE community SET last_broadcast_at = ? WHERE id = ?
       AND (last_broadcast_at IS NULL OR last_broadcast_at <= ?)`,
  ).bind(nowIso(), COMMUNITY_ID, new Date(Date.now() - intervalMs).toISOString())
    .run() as { meta?: { changes?: number } };
  return !!claim.meta?.changes;
}

/** Enqueue a claimed broadcast. Call only after claimBroadcast(). */
export async function enqueueBroadcast(opts: BroadcastOpts): Promise<number> {
  return enqueueEmails({
    kind: "announcement", category: "announcements",
    recipients: await gatedMembers(opts.authorId, opts.gateTier, opts.gateLevel),
    content: {
      subject: `[${COMMUNITY_NAME}] ${opts.title}`,
      heading: opts.title,
      body: opts.body.slice(0, 2000) || "A new announcement was posted in the community.",
      bodyPt: opts.bodyPt,
      ctaLabel: "Read the announcement",
      ctaPath: `${COMMUNITY_PATH}/feed/${opts.slug}`,
    },
    origin: opts.origin, dedupePrefix: `announcement:${opts.postId}`,
  });
}

/** Admin announcement broadcast with frequency brake (Skool: 72h default,
 *  admin-configurable via community.broadcast_min_interval_hours).
 *  Returns queued count, or -1 when the brake blocks it. Synchronous
 *  claim+enqueue for callers without a defer context. */
export async function broadcastAnnouncement(opts: BroadcastOpts): Promise<number> {
  if (!(await claimBroadcast())) return -1;
  return enqueueBroadcast(opts);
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
    kind: "quest_submission", category: "admin_alerts", adminType: "quests",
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

export async function staffRecipients(excludeUserId?: string): Promise<Recipient[]> {
  return staffMembers(excludeUserId);
}

/** Declarative recipient list for payment's money alerts: staff who
 *  opted in via admin_payments (and the admin/master switches).
 *  Community answers WHO; payment sends — no money email from here. */
export async function paymentAlertRecipients(): Promise<Recipient[]> {
  const staff = await staffMembers();
  const out: Recipient[] = [];
  for (const r of staff) {
    const prefs = await getPrefs(r.user_id);
    if (prefs.email_all && prefs.admin_alerts && prefs.admin_payments) out.push(r);
  }
  return out;
}

export async function notifyReport(opts: {
  reportKey: string; targetType: string; reporterId: string; origin?: string; categoryId?: string | null;
}) {
  return enqueueEmails({
    kind: "report", category: "admin_alerts", adminType: "reports",
    recipients: await moderatorRecipients(opts.categoryId, opts.reporterId),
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

export type SendFn = EmailSendFn;

/** Alert gagal lewat bell + log, BUKAN email yang sama-sama macet
 *  (kontrak §3.5). Best-effort: bell gagal tidak menggagalkan drain. */
async function alertOutboxFailed(row: { id: string; kind: string }, message: string): Promise<void> {
  console.error(JSON.stringify({ event: "email_outbox_failed", scope: "community",
    outbox_id: row.id, kind: row.kind, error: message }));
  try {
    const recipients = await staffMembers();
    const { notify } = await import("./notifications");
    for (const r of recipients)
      await notify(r.user_id, "system", "system",
        `Email delivery failing (${row.kind}): ${message}`.slice(0, 300),
        `${COMMUNITY_PATH}/manage#overview`,
        { dedupeKey: `outbox-failed:${row.id}` });
  } catch { /* log di atas tetap jadi bukti */ }
}

/** Drain the community outbox through the shared engine: stale
 *  gate >48h for non-transactional mail, priority order
 *  (transactional > admin > social > broadcast), claim/retry/
 *  reclaim, drain log. Capacity/timeout math lives in the engine. */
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

/** Requeue owner: baris failed/stale kembali pending, attempts nol,
 *  created_at segar (loop stale mati). id kosong = semua. */
export async function requeueCommunityOutbox(
  opts: { db?: any; id?: string } = {},
): Promise<number> {
  const db = opts.db ?? await getDb();
  return requeueOutboxRows(db, communityOutbox(), opts.id);
}

/** Status outbox community untuk permukaan owner di Manage. */
export async function communityOutboxStatus(dbArg?: any): Promise<OutboxStatus> {
  const db = dbArg ?? await getDb();
  return outboxStatus(db, communityOutbox());
}

/** H-7 / H-1 plan expiry reminders (one active plan): remind on the
 *  membership plan expiry, naming the scheduled pending plan or the
 *  3-day read-only grace honestly. Dedupe per member+expiry+window. */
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
      n += await enqueueEmails({
        kind: "tier-expiring", category: "transactional", transactional: true,
        recipients: [{ user_id: r.user_id, email: r.email }],
        content: {
          subject: `Your ${r.tier} plan ends in ${days} day${days > 1 ? "s" : ""}`,
          heading: "Your plan is ending soon",
          body: `Your ${r.tier} plan ends on ${expiry}.${after}`,
          ctaLabel: "See plans", ctaPath: `${COMMUNITY_PATH}/plans`,
        },
        dedupePrefix: `tier-expiring:${days}:${r.user_id}:${expiry}`,
      });
    }
  }
  return n;
}

/** Event reminders: RSVP 'going' members, ~24h and ~1h before start.
 *  Cron runs every minute; outbox dedupe makes each window send once.
 *  Optional category (announcements) — members can unsubscribe. */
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
      const queued = await enqueueEmails({
        kind: "event_reminder", category: "events", recipients,
        content: { subject: `[${COMMUNITY_NAME}] ${window === "1h" ? "Starting soon" : "Tomorrow"}: ${e.title}`,
          heading: e.title,
          body: `Starts ${when} (${e.timezone || "Asia/Makassar"}).${e.location ? ` Location: ${e.location}.` : ""}${e.join_url ? ` Join: ${e.join_url}` : ""}`,
          ctaLabel: "Open calendar", ctaPath: `${COMMUNITY_PATH}/calendar` },
        dedupePrefix: `event-reminder:${window}:${eventId}`,
      });
      n += queued;
      // Bell is its own channel: it must not depend on the email pref
      // or on whether this sweep queued new mail, and the dedupe key
      // makes re-sweeps / late RSVPs bell each member exactly once.
      { const { notify } = await import("./notifications");
        for (const m of recipients)
          await notify(m.user_id, "system", "event",
            `${e.title} starts ${window === "1h" ? "within the hour" : "within a day"}`,
            `${COMMUNITY_PATH}/calendar`,
            { dedupeKey: `event-reminder:${window}:${eventId}` }); }
    }
  }
  return n;
}

// ---------- Mandatory / admin / level-up (notifications-complete) ----------
export async function emailForUser(userId: string): Promise<string> {
  const db = await getDb();
  const row = await db.prepare("SELECT email FROM community_memberships WHERE community_id = ? AND user_id = ?")
    .bind(COMMUNITY_ID, userId).first<{ email: string }>().catch(() => null);
  return row?.email ?? "";
}
/** Transactional email to one member (ban, sanction, access change,
 *  moderator/ownership). Bypasses checklist. Cashier/order email is
 *  payment's, never sent from here. */
export async function notifyMemberMandatory(opts: {
  userId: string; email?: string; kind: string; subject: string; body: string;
  ctaLabel?: string; ctaPath?: string; dedupeKey?: string;
}) {
  const email = opts.email || await emailForUser(opts.userId);
  if (!email) return 0;
  return enqueueEmails({ kind: opts.kind, category: "transactional", transactional: true,
    recipients: [{ user_id: opts.userId, email }],
    content: { subject: `[${COMMUNITY_NAME}] ${opts.subject}`, heading: opts.subject, body: opts.body,
      ctaLabel: opts.ctaLabel ?? "Open the community", ctaPath: opts.ctaPath ?? COMMUNITY_PATH },
    dedupePrefix: opts.dedupeKey ?? `${opts.kind}:${opts.userId}:${crypto.randomUUID()}` });
}
/** Staff + assigned moderators (global, or scoped to categoryId). */
export async function moderatorRecipients(categoryId?: string | null, excludeUserId?: string): Promise<Recipient[]> {
  const staff = await staffMembers(excludeUserId);
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT DISTINCT m.user_id, mem.email FROM community_moderators m
     JOIN community_memberships mem ON mem.community_id = m.community_id
       AND mem.user_id = m.user_id AND mem.status = 'active' AND mem.email <> ''
     WHERE m.community_id = ? AND (m.category_id = '' OR m.category_id = ?)`,
  ).bind(COMMUNITY_ID, categoryId ?? "").all<Recipient>().catch(() => ({ results: [] as Recipient[] }));
  const seen = new Set(staff.map((r) => r.user_id));
  return [...staff, ...(rows.results ?? []).filter((r) => !seen.has(r.user_id) && r.user_id !== excludeUserId)];
}
export async function notifyAdminAlert(opts: {
  type: AdminAlertType; kind: string; subject: string; body: string;
  categoryId?: string | null; excludeUserId?: string; dedupeKey?: string;
}) {
  return enqueueEmails({ kind: opts.kind, category: "admin_alerts", adminType: opts.type,
    recipients: await moderatorRecipients(opts.categoryId, opts.excludeUserId),
    content: { subject: `[${COMMUNITY_NAME}] ${opts.subject}`, heading: opts.subject, body: opts.body,
      ctaLabel: "Open Manage", ctaPath: `${COMMUNITY_PATH}/manage#overview` },
    dedupePrefix: opts.dedupeKey ?? `${opts.kind}:${crypto.randomUUID()}` });
}
export async function notifyLevelUp(userId: string, level: number) {
  const [email, levelConfig] = await Promise.all([emailForUser(userId), getLevelConfig()]);
  if (!email) return 0;
  const title = levelTitle(level, levelConfig);
  return enqueueEmails({ kind: "level_up", category: "level_up",
    recipients: [{ user_id: userId, email }],
    content: { subject: `You reached Level ${level} in ${COMMUNITY_NAME}`,
      heading: `Level ${level} - ${title} unlocked`,
      body: `You reached Level ${level} - ${title}. Anything gated at this level is now open to you. Keep creating — progress here is earned, never bought.`,
      ctaLabel: "Open the community", ctaPath: COMMUNITY_PATH },
    dedupePrefix: `level-up:${userId}:${level}` });
}

