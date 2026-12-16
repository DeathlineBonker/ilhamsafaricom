import { longDate } from "./dates";
// Email notifications Phase 1+2: one dispatch door + outbox queue.
// Mailketing sends ONE recipient per API call, so every email is enqueued
// (one row per recipient) and drained in bounded batches by the EmDash
// cron hook. Nothing here sends synchronously inside a member request.
import { COMMUNITY_ID, COMMUNITY_NAME, COMMUNITY_PATH, staffRoleSql } from "./constants";
import { getDb } from "./store";
import { effectiveTierSql } from "./schema";
import { parsePortableText, renderPortableEmailHtml, truncatePortable } from "./portable";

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
  const html = `<!doctype html><html><body style="margin:0;background:#f4f0e8;font-family:Georgia,serif;color:#1c1a18">
<div style="max-width:560px;margin:0 auto;padding:32px 24px">
<p style="letter-spacing:.14em;font-size:12px;text-transform:uppercase;color:#5e5953">${escapeHtml(COMMUNITY_NAME)}</p>
<h1 style="font-size:26px;line-height:1.25;margin:8px 0 16px">${escapeHtml(content.heading)}</h1>
${richHtml || paragraphs.map((p) => `<p style="font-size:16px;line-height:1.6">${escapeHtml(p)}</p>`).join("")}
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
    // Owner included explicitly: explicit owner may have staff_role 0,
    // and proof/admin alerts must reach them (E2E defect).
    `SELECT m.user_id, m.email FROM community_memberships m
     LEFT JOIN community c ON c.id = m.community_id
     WHERE m.community_id = ? AND m.status = 'active' AND m.email <> ''
       AND (${staffRoleSql("m.staff_role")} OR m.user_id = c.owner_user_id)`,
  ).bind(COMMUNITY_ID).all<Recipient>();
  return (rows.results ?? []).filter((r) => r.user_id !== excludeUserId);
}

const TIER_RANK: Record<string, number> = { free: 0, standard: 0, premium: 1, vip: 2 };
/** Members whose tier+level pass a post gate (announcement/category mail
 *  must never leak gated content to members without access). */
async function gatedMembers(excludeUserId: string | undefined, gateTier?: string | null, gateLevel = 0): Promise<Recipient[]> {
  const need = TIER_RANK[gateTier ?? "free"] ?? 0;
  if (need === 0 && !gateLevel) return activeMembers(excludeUserId);
  const db = await getDb();
  // Effective tier, never the raw column: an expired/pending/grace plan
  // must not receive gated content (announcement, category mail, event
  // reminder join_url) just because m.tier still says premium/vip.
  const rows = await db.prepare(
    `SELECT m.user_id, m.email, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier,
            m.points_total
     FROM community_memberships m
     WHERE m.community_id = ? AND m.status = 'active' AND m.email <> ''`,
  ).bind(COMMUNITY_ID).all<Recipient & { tier: string; points_total: number }>();
  const { levelForPoints } = await import("./rules").catch(() => ({ levelForPoints: (_p: number) => 1 }));
  return (rows.results ?? []).filter((r) => r.user_id !== excludeUserId
    && (TIER_RANK[r.tier] ?? 0) >= need
    && (!gateLevel || levelForPoints(r.points_total ?? 0) >= gateLevel));
}

export async function notifyPaymentProof(opts: { orderId: string; buyerName: string; totalLabel: string; origin?: string; eventKey?: string }) {
  return enqueueEmails({
    kind: "payment_proof", category: "admin_alerts", adminType: "payments",
    recipients: await staffMembers(),
    content: { subject: `[${COMMUNITY_NAME}] Payment proof submitted`,
      heading: "Payment proof waiting for confirmation",
      body: `${opts.buyerName || "A member"} submitted transfer proof for ${opts.totalLabel}. Open the payment dashboard, check the proof against your bank, then confirm.`,
      ctaLabel: "Open payment dashboard", ctaPath: "/_emdash/admin/plugins/payment/payment" },
    origin: opts.origin, dedupePrefix: `payment-proof:${opts.orderId}:${opts.eventKey ?? "submitted"}`,
  });
}

export async function notifyPlanActive(opts: { userId: string; email: string; tierLabel: string; orderId?: string; origin?: string; scheduled?: boolean }) {
  if (!opts.email) return 0;
  return enqueueEmails({
    kind: "plan_active", category: "transactional", transactional: true,
    recipients: [{ user_id: opts.userId, email: opts.email }],
    content: opts.scheduled
      ? { subject: `Your ${opts.tierLabel} plan is scheduled`,
          heading: `${opts.tierLabel} is scheduled`,
          body: "Payment confirmed. Your current plan continues until it ends, then this plan starts automatically — no paid time is lost.",
          ctaLabel: "Open the community", ctaPath: COMMUNITY_PATH }
      : { subject: `Your ${opts.tierLabel} plan is active`,
          heading: `${opts.tierLabel} is active`,
          body: "Payment confirmed. Your plan is active now — everything included in it is unlocked.",
      ctaLabel: "Open the community", ctaPath: COMMUNITY_PATH },
    origin: opts.origin, dedupePrefix: `plan-active:${opts.orderId ?? `${opts.userId}:${opts.tierLabel}`}`,
  });
}

export async function notifyProofRejected(opts: { userId: string; email: string; orderId: string; eventKey?: string }) {
  if (!opts.email) return 0;
  return enqueueEmails({ kind: "proof_rejected", category: "transactional", transactional: true,
    recipients: [{ user_id: opts.userId, email: opts.email }],
    content: { subject: `[${COMMUNITY_NAME}] Transfer proof not accepted`,
      heading: "We could not accept that proof",
      body: "Your transfer proof did not match our bank record. Your order is still open — upload a clearer proof, or contact the admin. Do not transfer again unless the admin asks.",
      ctaLabel: "Open checkout", ctaPath: `${COMMUNITY_PATH}/checkout?order=${opts.orderId}` },
    dedupePrefix: `proof-rejected:${opts.orderId}:${opts.eventKey ?? "rejected"}` });
}
export async function notifyRefund(opts: { userId: string; email: string; orderId: string; kept?: string }) {
  if (!opts.email) return 0;
  return enqueueEmails({ kind: "refund", category: "transactional", transactional: true,
    recipients: [{ user_id: opts.userId, email: opts.email }],
    content: { subject: `[${COMMUNITY_NAME}] Order refunded`,
      heading: "Your order was refunded",
      body: `This order was refunded and the access it granted has been removed.${opts.kept ?? ""} The admin sends the money back to you directly.`,
      ctaLabel: "See plans", ctaPath: `${COMMUNITY_PATH}/plans` },
    dedupePrefix: `refund:${opts.orderId}` });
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

export type SendFn = (msg: { to: string; subject: string; html: string; text: string }) => Promise<unknown>;

/** Send a bounded batch, one recipient per call. Each row is claimed
 *  atomically (pending -> sending) so overlapping cron runs never
 *  double-send; failures retry with backoff, then park as failed. */
export const OUTBOX_RECLAIM_MINUTES = 15;
export async function drainOutbox(send: SendFn, limit = DRAIN_BATCH): Promise<{ sent: number; failed: number; retried: number }> {
  const db = await getDb();
  // Reclaim rows stuck in 'sending' (isolate died mid-send): without
  // this they never send and never fail. A send that actually landed
  // before the crash may duplicate once — the honest tradeoff vs
  // silently losing transactional mail forever.
  const staleBefore = new Date(Date.now() - OUTBOX_RECLAIM_MINUTES * 60000).toISOString();
  await db.prepare(
    `UPDATE community_email_outbox SET status = 'failed', attempts = attempts + 1,
        last_error = 'stuck in sending; reclaimed as failed'
      WHERE community_id = ? AND status = 'sending' AND attempts + 1 >= ?
        AND COALESCE(claimed_at, scheduled_at) <= ?`,
  ).bind(COMMUNITY_ID, MAX_ATTEMPTS, staleBefore).run().catch(() => {});
  await db.prepare(
    `UPDATE community_email_outbox SET status = 'pending', attempts = attempts + 1,
        last_error = 'stuck in sending; reclaimed', scheduled_at = ?, claimed_at = NULL
      WHERE community_id = ? AND status = 'sending'
        AND COALESCE(claimed_at, scheduled_at) <= ?`,
  ).bind(nowIso(), COMMUNITY_ID, staleBefore).run().catch(() => {});
  const rows = await db.prepare(
    `SELECT id, email, subject, html, text, attempts, kind FROM community_email_outbox
     WHERE community_id = ? AND status = 'pending' AND scheduled_at <= ?
     ORDER BY created_at ASC LIMIT ?`,
  ).bind(COMMUNITY_ID, nowIso(), limit)
    .all<{ id: string; email: string; subject: string; html: string; text: string; attempts: number; kind: string }>();
  let sent = 0, failed = 0, retried = 0;
  for (const row of rows.results ?? []) {
    const claim = await db.prepare(
      "UPDATE community_email_outbox SET status = 'sending', claimed_at = ? WHERE id = ? AND status = 'pending'",
    ).bind(nowIso(), row.id).run() as { meta?: { changes?: number } };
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
        if (row.kind !== "system_alert")
          void notifyAdminAlert({ type: "system", kind: "system_alert",
            subject: "Email delivery failing",
            body: `An email (${row.kind}) failed after ${MAX_ATTEMPTS} attempts: ${message}. Check the Mailketing token/settings.`,
            dedupeKey: `outbox-failed:${row.id}` }).catch(() => {});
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
 *  order instructions, moderator/ownership). Bypasses checklist. */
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
  const email = await emailForUser(userId);
  if (!email) return 0;
  return enqueueEmails({ kind: "level_up", category: "level_up",
    recipients: [{ user_id: userId, email }],
    content: { subject: `You reached Level ${level} in ${COMMUNITY_NAME}`,
      heading: `Level ${level} unlocked`,
      body: `You reached Level ${level}. Anything gated at this level is now open to you. Keep creating — progress here is earned, never bought.`,
      ctaLabel: "Open the community", ctaPath: COMMUNITY_PATH },
    dedupePrefix: `level-up:${userId}:${level}` });
}

/** Cron sweep: order expired/cancelled + fulfillment-failed alerts.
 *  Dedupe per order makes each send once. Payment table may not exist
 *  on a fresh install — fail open. */
export async function sweepOrderAlerts(): Promise<number> {
  const db = await getDb(); let n = 0;
  const rows = await db.prepare(
    `SELECT id, user_id, email, status, fulfillment_status, total FROM payment_orders
     WHERE created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-7 days')
       AND (status IN ('expired','cancelled') OR fulfillment_status = 'failed') LIMIT 200`,
  ).all<any>().catch(() => ({ results: [] as any[] }));
  for (const r of rows.results ?? []) {
    if (r.fulfillment_status === "failed") {
      n += await notifyAdminAlert({ type: "system", kind: "fulfillment_failed",
        subject: "Paid order fulfillment failed",
        body: `Order ${r.id} was paid but granting access failed. Open the payment dashboard and retry fulfillment.`,
        dedupeKey: `fulfillment-failed:${r.id}` });
    } else if (r.user_id && r.email) {
      n += await notifyMemberMandatory({ userId: r.user_id, email: r.email, kind: `order_${r.status}`,
        subject: r.status === "expired" ? "Your order expired" : "Your order was cancelled",
        body: r.status === "expired"
          ? "Your payment order expired. If you already transferred, open checkout and submit your proof on the same order — do not transfer again. Otherwise start a new order from Plans."
          : "Your payment order was cancelled. You can start a new order from Plans anytime.",
        ctaLabel: "Open checkout", ctaPath: `${COMMUNITY_PATH}/checkout?order=${r.id}`,
        dedupeKey: `order-${r.status}:${r.id}` });
    }
  }
  return n;
}
