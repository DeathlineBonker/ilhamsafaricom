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

/** Retry backoff minutes by attempt count (unit-tested). */
export function backoffMinutes(attempts: number): number {
  return Math.min(60, 5 * 2 ** Math.max(0, attempts - 1));
}
export const MAX_ATTEMPTS = 5;
/** Slice B (kontrak tulang §3.3): timeout berjenjang di bawah hook
 *  cron EmDash 5 detik. Latensi Mailketing belum terukur live, jadi
 *  batch kecil terukur-aman dulu: 5/menit = 300/jam, naikkan hanya
 *  sesudah latensi nyata terbukti. Kiriman baru tidak dimulai lewat
 *  deadline drain; satu kiriman dibatasi SEND_TIMEOUT_MS, jadi drain
 *  berhenti sebelum hook membunuhnya di tengah claim. */
export const DRAIN_BATCH = 5;
export const SEND_TIMEOUT_MS = 2000;
export const DRAIN_BUDGET_MS = 2500;
/** Gerbang antrean lama (keputusan Henry §8): non-transaksional
 *  >48 jam ditandai 'stale', tidak dikirim membabi buta pada drain
 *  pertama. Transaksional (plan/moderasi) + payment tetap relevan. */
export const STALE_AFTER_MS = 48 * 3600 * 1000;

export type EmailErrorClass = "permanent" | "transient";
/** Permanen = retry tidak akan menolong sampai sebab diperbaiki
 *  owner (token salah, alamat invalid, belum dikonfigurasi): parkir
 *  'failed' sekali, jangan bakar retry. Transien (timeout, jaringan,
 *  408/429/5xx, tak dikenal) retry backoff, tidak langsung failed. */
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
/** messageId apa adanya dari hasil transport (mailer mengembalikan
 *  { messageId } bila Mailketing memberi message_id). Pipeline
 *  ctx.email yang tidak mengembalikan apa-apa = null, tidak dikarang. */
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
class SendTimeoutError extends Error {
  constructor(ms: number) { super(`send timed out after ${ms}ms; delivery unknown`); }
}
/** Balapan timeout: hasil akhir kiriman tak diketahui, jadi pemanggil
 *  TIDAK retry seketika (anti duplikasi) — baris tetap 'sending' dan
 *  reclaim basi yang menaikkan attempts. */
async function sendWithTimeout<T>(send: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      send(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SendTimeoutError(ms)), ms); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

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
    await ensureCommunityOutboxColumns(db);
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
            status, attempts, dedupe_key, scheduled_at, created_at, priority)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
      ).bind(crypto.randomUUID(), COMMUNITY_ID, r.user_id, r.email, opts.kind, opts.category,
        rendered.subject, rendered.html, rendered.text,
        `${opts.dedupePrefix}:${r.user_id}`, nowIso(), nowIso(),
        emailPriority(opts.category, opts.kind)).run() as { meta?: { changes?: number } };
      if (res.meta?.changes) { queued += res.meta.changes; continue; }
      // Dedupe tidak mengunci selamanya (kontrak §3.6): pemicu yang
      // sama sesudah baris parkir failed/stale menghidupkan baris itu
      // dengan isi segar, bukan tertelan INSERT OR IGNORE. Baris
      // pending/sending/sent tetap no-op (anti duplikasi).
      const revived = await db.prepare(
        `UPDATE community_email_outbox
            SET status = 'pending', attempts = 0, scheduled_at = ?, claimed_at = NULL,
                last_error = NULL, email = ?, subject = ?, html = ?, text = ?, priority = ?
          WHERE community_id = ? AND dedupe_key = ? AND status IN ('failed', 'stale')`,
      ).bind(nowIso(), r.email, rendered.subject, rendered.html, rendered.text,
        emailPriority(opts.category, opts.kind),
        COMMUNITY_ID, `${opts.dedupePrefix}:${r.user_id}`).run() as { meta?: { changes?: number } };
      queued += revived.meta?.changes ?? 0;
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

export type SendFn = (msg: { to: string; subject: string; html: string; text: string }) => Promise<unknown>;
export interface DrainResult { sent: number; failed: number; retried: number; stale: number; timedOut: number }

/** Migrasi aditif aman slice B: message_id per baris + log drain
 *  terakhir. Idempoten (cek pragma), tanpa bump schema version —
 *  kolom baru nullable, baris lama tidak disentuh. */
export async function ensureCommunityOutboxColumns(db: any): Promise<void> {
  const cols = await db.prepare("PRAGMA table_info(community_email_outbox)").all()
    .catch(() => ({ results: [] as any[] }));
  const names = new Set((cols.results ?? []).map((c: any) => String(c.name)));
  if (names.size && !names.has("message_id"))
    await db.prepare("ALTER TABLE community_email_outbox ADD COLUMN message_id TEXT").run();
  if (names.size && !names.has("priority")) {
    await db.prepare("ALTER TABLE community_email_outbox ADD COLUMN priority INTEGER").run();
    // Backfill pending rows from category/kind (same rule as enqueue).
    await db.prepare(
      `UPDATE community_email_outbox SET priority = CASE
         WHEN category = 'transactional' THEN 0
         WHEN category = 'admin_alerts' THEN 1
         WHEN kind IN ('announcement', 'category_post') THEN 3
         ELSE 2 END
       WHERE status = 'pending' AND priority IS NULL`,
    ).run();
  }
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS community_email_drain_log (
       id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
       sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
       retried INTEGER NOT NULL DEFAULT 0, stale INTEGER NOT NULL DEFAULT 0)`,
  ).run();
}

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

/** Send a bounded batch, one recipient per call. Each row is claimed
 *  atomically (pending -> sending) so overlapping cron runs never
 *  double-send; failures retry with backoff, then park as failed.
 *  Slice B: gerbang basi >48 jam sebelum kirim apa pun, deadline
 *  drain + timeout per kiriman di bawah hook 5 detik, error permanen
 *  parkir sekali, timeout tak-diketahui tidak di-retry seketika. */
export const OUTBOX_RECLAIM_MINUTES = 15;
export async function drainOutbox(
  send: SendFn, limit = DRAIN_BATCH,
  opts: { db?: any; now?: Date; sendTimeoutMs?: number; budgetMs?: number } = {},
): Promise<DrainResult> {
  const db = opts.db ?? await getDb();
  const startedAt = opts.now ?? new Date();
  const sendTimeoutMs = opts.sendTimeoutMs ?? SEND_TIMEOUT_MS;
  const budgetMs = opts.budgetMs ?? DRAIN_BUDGET_MS;
  await ensureCommunityOutboxColumns(db);
  // Gerbang §8 SEBELUM drain pertama/kiriman mana pun: antrean
  // non-transaksional >48 jam ditandai basi (terlihat di status,
  // bisa di-requeue owner), bukan dikirim membabi buta. Daftar
  // persisnya dibaca owner lewat emailStatus() sebelum drain jalan.
  const staleCutoff = new Date(startedAt.getTime() - STALE_AFTER_MS).toISOString();
  const staleRes = await db.prepare(
    `UPDATE community_email_outbox
        SET status = 'stale', last_error = 'stale >48h; held by first-drain gate'
      WHERE community_id = ? AND status = 'pending' AND category <> 'transactional'
        AND created_at <= ?`,
  ).bind(COMMUNITY_ID, staleCutoff).run() as { meta?: { changes?: number } };
  const stale = staleRes.meta?.changes ?? 0;
  if (stale) console.log(JSON.stringify({ event: "email_outbox_stale_held", scope: "community", stale }));
  // Reclaim rows stuck in 'sending' (isolate died / send timed out
  // with unknown outcome): attempts naik, jadi baris beracun tetap
  // parkir failed sesudah MAX_ATTEMPTS, tidak berputar selamanya.
  const staleBefore = new Date(startedAt.getTime() - OUTBOX_RECLAIM_MINUTES * 60000).toISOString();
  const reclaimedFailed = await db.prepare(
    `UPDATE community_email_outbox SET status = 'failed', attempts = attempts + 1,
        last_error = 'stuck in sending; reclaimed as failed'
      WHERE community_id = ? AND status = 'sending' AND attempts + 1 >= ?
        AND COALESCE(claimed_at, scheduled_at) <= ? RETURNING id, kind`,
  ).bind(COMMUNITY_ID, MAX_ATTEMPTS, staleBefore).all().catch(() => ({ results: [] as any[] }));
  await db.prepare(
    `UPDATE community_email_outbox SET status = 'pending', attempts = attempts + 1,
        last_error = 'stuck in sending; reclaimed', scheduled_at = ?, claimed_at = NULL
      WHERE community_id = ? AND status = 'sending'
        AND COALESCE(claimed_at, scheduled_at) <= ?`,
  ).bind(startedAt.toISOString(), COMMUNITY_ID, staleBefore).run().catch(() => {});
  let sent = 0, failed = 0, retried = 0, timedOut = 0;
  for (const row of reclaimedFailed.results ?? []) {
    failed++;
    await alertOutboxFailed(row, "stuck in sending; reclaimed as failed");
  }
  const rows = await db.prepare(
    `SELECT id, email, subject, html, text, attempts, kind FROM community_email_outbox
     WHERE community_id = ? AND status = 'pending' AND scheduled_at <= ?
     ORDER BY COALESCE(priority, 2) ASC, created_at ASC LIMIT ?`,
  ).bind(COMMUNITY_ID, startedAt.toISOString(),
    Math.min(DRAIN_BATCH, Math.max(1, limit)))
    .all();
  for (const row of rows.results ?? []) {
    // Deadline: jangan mulai kiriman yang tidak muat di hook.
    if (Date.now() - startedAt.getTime() > budgetMs) break;
    const claim = await db.prepare(
      "UPDATE community_email_outbox SET status = 'sending', claimed_at = ? WHERE id = ? AND status = 'pending'",
    ).bind(new Date().toISOString(), row.id).run() as { meta?: { changes?: number } };
    if (!claim.meta?.changes) continue;
    try {
      const result = await sendWithTimeout(
        () => send({ to: row.email, subject: row.subject, html: row.html, text: row.text }),
        sendTimeoutMs);
      await db.prepare(
        `UPDATE community_email_outbox
            SET status = 'sent', sent_at = ?, message_id = ?, last_error = NULL
          WHERE id = ? AND status = 'sending'`,
      ).bind(new Date().toISOString(), extractMessageId(result), row.id).run();
      sent++;
    } catch (e) {
      const message = e instanceof Error ? e.message.slice(0, 300) : "send failed";
      if (e instanceof SendTimeoutError) {
        // Hasil tak diketahui: biarkan 'sending', reclaim basi yang
        // menaikkan attempts. Retry seketika = risiko duplikat.
        timedOut++; retried++;
        console.error(JSON.stringify({ event: "email_send_timeout_unknown", scope: "community",
          outbox_id: row.id, kind: row.kind }));
        continue;
      }
      const attempts = row.attempts + 1;
      if (classifyEmailError(e) === "permanent" || attempts >= MAX_ATTEMPTS) {
        await db.prepare(
          "UPDATE community_email_outbox SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?",
        ).bind(attempts, message, row.id).run();
        failed++;
        await alertOutboxFailed(row, message);
      } else {
        await db.prepare(
          `UPDATE community_email_outbox SET status = 'pending', attempts = ?,
             last_error = ?, scheduled_at = ?, claimed_at = NULL WHERE id = ?`,
        ).bind(attempts, message,
          new Date(Date.now() + backoffMinutes(attempts) * 60000).toISOString(), row.id).run();
        retried++;
      }
    }
  }
  const result = { sent, failed, retried, stale, timedOut };
  await db.prepare(
    `INSERT INTO community_email_drain_log (id, started_at, finished_at, sent, failed, retried, stale)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), startedAt.toISOString(), new Date().toISOString(),
    sent, failed, retried, stale).run().catch(() => {});
  return result;
}

/** Requeue owner: baris failed/stale kembali pending, attempts nol.
 *  id kosong = semua failed+stale community. Dedupe_key tetap —
 *  baris yang sama hidup lagi, tidak ada baris ganda. */
export async function requeueCommunityOutbox(
  opts: { db?: any; id?: string } = {},
): Promise<number> {
  const db = opts.db ?? await getDb();
  await ensureCommunityOutboxColumns(db);
  const res = opts.id
    ? await db.prepare(
        `UPDATE community_email_outbox
            SET status = 'pending', attempts = 0, scheduled_at = ?,
                claimed_at = NULL, last_error = NULL
          WHERE community_id = ? AND id = ? AND status IN ('failed', 'stale')`,
      ).bind(nowIso(), COMMUNITY_ID, opts.id).run()
    : await db.prepare(
        `UPDATE community_email_outbox
            SET status = 'pending', attempts = 0, scheduled_at = ?,
                claimed_at = NULL, last_error = NULL
          WHERE community_id = ? AND status IN ('failed', 'stale')`,
      ).bind(nowIso(), COMMUNITY_ID).run();
  return (res as { meta?: { changes?: number } }).meta?.changes ?? 0;
}

export interface OutboxStatus {
  counts: Record<string, number>;
  oldestPendingAt: string | null;
  oldestPendingAgeHours: number | null;
  lastDrain: { started_at: string; sent: number; failed: number; retried: number; stale: number } | null;
  /** Daftar persis gerbang §8: baris basi + failed, cap 50. */
  held: { id: string; kind: string; email: string; status: string; attempts: number; created_at: string; last_error: string | null }[];
  /** Baris pending >48 jam yang MASIH relevan (transaksional) dan
   *  akan terkirim drain berikutnya — daftar persis sebelum drain. */
  relevantOld: { id: string; kind: string; email: string; created_at: string }[];
  /** Sent in the last 7 days per kind — where the credit goes. */
  sentLast7Days: { kind: string; n: number }[];
}

/** Status outbox community untuk permukaan owner di Manage. */
export async function communityOutboxStatus(dbArg?: any): Promise<OutboxStatus> {
  const db = dbArg ?? await getDb();
  await ensureCommunityOutboxColumns(db);
  const countRows = await db.prepare(
    `SELECT status, COUNT(*) AS n, MIN(created_at) AS oldest
       FROM community_email_outbox WHERE community_id = ? GROUP BY status`,
  ).bind(COMMUNITY_ID).all();
  const counts: Record<string, number> = { pending: 0, sending: 0, sent: 0, failed: 0, stale: 0 };
  let oldestPendingAt: string | null = null;
  for (const r of countRows.results ?? []) {
    counts[r.status] = Number(r.n);
    if (r.status === "pending") oldestPendingAt = r.oldest;
  }
  const lastDrain = await db.prepare(
    `SELECT started_at, sent, failed, retried, stale FROM community_email_drain_log
      ORDER BY started_at DESC LIMIT 1`,
  ).first().catch(() => null);
  const held = await db.prepare(
    `SELECT id, kind, email, status, attempts, created_at, last_error
       FROM community_email_outbox
      WHERE community_id = ? AND status IN ('failed', 'stale')
      ORDER BY created_at ASC LIMIT 50`,
   ).bind(COMMUNITY_ID).all();
  const relevantOld = await db.prepare(
    `SELECT id, kind, email, created_at FROM community_email_outbox
      WHERE community_id = ? AND status = 'pending' AND category = 'transactional'
        AND created_at <= ? ORDER BY created_at ASC LIMIT 50`,
  ).bind(COMMUNITY_ID, new Date(Date.now() - STALE_AFTER_MS).toISOString())
    .all();
  const sent7 = await db.prepare(
    `SELECT kind, COUNT(*) AS n FROM community_email_outbox
      WHERE community_id = ? AND status = 'sent'
        AND sent_at IS NOT NULL AND sent_at >= ?
      GROUP BY kind ORDER BY n DESC, kind ASC`,
  ).bind(COMMUNITY_ID, new Date(Date.now() - 7 * 86400000).toISOString()).all()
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

