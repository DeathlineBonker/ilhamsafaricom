// In-app notifications + member reports (P2). One table each, created in
// schema v6. Notifications are best-effort: a failed insert never breaks
// the action that triggered it.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { canRoleNumber } from "./capability";
import { getDb, assertActiveMember, logAdmin, type DeferFn } from "./store";

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

export type NotificationKind = "system" | "comment" | "like" | "mention" | "quest_review" | "report" | "moderation" | "plan" | "event" | "level_up";

export async function notify(
  userId: string, actorId: string, kind: NotificationKind,
  text: string, href: string,
  opts: { dedupeKey?: string } = {},
): Promise<void> {
  if (!userId || userId === actorId) return;
  try {
    const db = await getDb();
    // Optional dedupeKey: retry-safe callers (payment fulfillment,
    // refund, proof-reject) pass a stable key per event; the partial
    // unique index (community_id, user_id, dedupe_key) makes a replay
    // a no-op instead of a second bell entry. No key = always insert.
    await db.prepare(
      `INSERT OR IGNORE INTO community_notifications
         (id, community_id, user_id, actor_id, kind, text, href, read_at, created_at, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).bind(uid(), COMMUNITY_ID, userId, actorId, kind, text.slice(0, 300), href, now(),
      opts.dedupeKey?.slice(0, 200) || null).run();
  } catch { /* best effort */ }
}

export interface NotificationRow {
  id: string; kind: string; text: string; href: string;
  read_at: string | null; created_at: string;
  actor_name?: string; actor_avatar_url?: string;
}

export const NOTIFICATIONS_PER_PAGE = 30;
type Db = Awaited<ReturnType<typeof getDb>>;
async function notificationRows(db: Db, userId: string, limit: number, offset: number) {
  const rows = await db.prepare(
    `SELECT n.id, n.kind, n.text, n.href, n.read_at, n.created_at,
            COALESCE(p.display_name, '') AS actor_name,
            COALESCE(p.avatar_url, '') AS actor_avatar_url
     FROM community_notifications n
     LEFT JOIN community_profiles p ON p.user_id = n.actor_id
     WHERE n.community_id = ? AND n.user_id = ? ORDER BY n.created_at DESC, n.id DESC LIMIT ? OFFSET ?`,
  ).bind(COMMUNITY_ID, userId, limit, offset).all<NotificationRow>();
  return rows.results ?? [];
}
/** Bell dropdown door (LT-13): newest 12 only, NO COUNT — the count
 *  query is page furniture (/notifications + MCP), not bell latency. */
export async function bellNotifications(userId: string, limit = 12): Promise<NotificationRow[]> {
  const db = await getDb();
  return notificationRows(db, userId, Math.min(12, Math.max(1, limit)), 0);
}
export async function listNotifications(userId: string, page = 1): Promise<{ items: NotificationRow[]; total: number; page: number; pages: number }> {
  const db = await getDb();
  const totalRow = await db.prepare(
    "SELECT COUNT(*) AS n FROM community_notifications WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  const pages = Math.max(1, Math.ceil(total / NOTIFICATIONS_PER_PAGE));
  const p = Math.min(Math.max(1, page), pages);
  const items = await notificationRows(db, userId, NOTIFICATIONS_PER_PAGE, (p - 1) * NOTIFICATIONS_PER_PAGE);
  return { items, total, page: p, pages };
}

export async function unreadCount(userId: string): Promise<number> {
  try {
    const db = await getDb();
    const row = await db.prepare(
      "SELECT COUNT(*) AS n FROM community_notifications WHERE community_id = ? AND user_id = ? AND read_at IS NULL",
    ).bind(COMMUNITY_ID, userId).first<{ n: number }>();
    return row?.n ?? 0;
  } catch { return 0; }
}

export async function markAllRead(userId: string): Promise<{ ok: true }> {
  const db = await getDb();
  await db.prepare(
    "UPDATE community_notifications SET read_at = ? WHERE community_id = ? AND user_id = ? AND read_at IS NULL",
  ).bind(now(), COMMUNITY_ID, userId).run();
  return { ok: true };
}

export const REPORT_REASONS = [
  "spam", "harassment", "hate", "sexual", "violence", "misinformation", "other",
] as const;
export const AUTO_HIDE_WEIGHT = 5;

/** Pure: reporter weight. Staff report alone can auto-hide; trusted and
 *  established members count more; a fresh account counts least. */
export function reportWeight(input: { role?: number; trusted?: boolean; points?: number }): number {
  if (canRoleNumber(input.role, "gate.view")) return AUTO_HIDE_WEIGHT;
  if (input.trusted) return 3;
  if ((input.points ?? 0) >= 100) return 2;
  return 1;
}
export function shouldAutoHide(totalWeight: number): boolean {
  return totalWeight >= AUTO_HIDE_WEIGHT;
}

/** Member report -> moderation queue. Deduped per reporter+target while
 *  open. Weighted: crossing AUTO_HIDE_WEIGHT hides the content pending
 *  review (hold_reason='reported') and notifies the author. */
export async function reportContent(
  reporter: { id: string; role?: number },
  targetType: "post" | "comment", targetId: string, reason: string,
  opts: { defer?: DeferFn } = {},
): Promise<{ ok: true; already?: boolean; auto_hidden?: boolean }> {
  const db = await getDb();
  const cleanReason = (REPORT_REASONS as readonly string[]).includes(reason) ? reason : "other";
  // Stage D wave: active assert, target, dedupe, and reporter weight
  // inputs are independent reads; throws keep original order.
  const activeP = assertActiveMember(reporter);
  const targetP = targetType === "post"
    ? db.prepare("SELECT author_id, status, slug, category_id FROM community_posts WHERE id = ? AND community_id = ? AND deleted_at IS NULL")
        .bind(targetId, COMMUNITY_ID).first<{ author_id: string; status: string; slug: string | null }>()
    : db.prepare("SELECT c.author_id, c.post_id, c.status, p.category_id FROM community_comments c LEFT JOIN community_posts p ON p.id = c.post_id WHERE c.id = ? AND c.community_id = ? AND c.deleted_at IS NULL")
        .bind(targetId, COMMUNITY_ID).first<{ author_id: string; post_id: string; status: string }>();
  const existingP = db.prepare(
    `SELECT id FROM community_reports WHERE community_id = ? AND reporter_id = ?
       AND target_type = ? AND target_id = ? AND status = 'open'`,
  ).bind(COMMUNITY_ID, reporter.id, targetType, targetId).first<{ id: string }>();
  const meP = db.prepare(
    "SELECT trusted, points_total FROM community_memberships WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, reporter.id).first<{ trusted: number; points_total: number }>();
  for (const p of [targetP, existingP, meP]) p.catch(() => {});
  await activeP;
  const target = await targetP;
  if (!target) throw new Error("Content not found");
  if (target.author_id === reporter.id) throw new Error("You cannot report your own content");
  const [existing, me] = await Promise.all([existingP, meP]);
  if (existing) return { ok: true, already: true };
  // Kontrak D: live reporter role only — never max() with a
  // mirror (a downgraded staff kept auto-hide weight).
  const weight = reportWeight({
    role: reporter.role ?? 0,
    trusted: me?.trusted === 1, points: me?.points_total ?? 0,
  });
  await db.prepare(
    `INSERT INTO community_reports
       (id, community_id, reporter_id, target_type, target_id, reason, status, weight, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
  ).bind(uid(), COMMUNITY_ID, reporter.id, targetType, targetId, cleanReason, weight, now()).run();
  const total = await db.prepare(
    `SELECT COALESCE(SUM(weight), 0) AS w FROM community_reports
     WHERE community_id = ? AND target_type = ? AND target_id = ? AND status = 'open'`,
  ).bind(COMMUNITY_ID, targetType, targetId).first<{ w: number }>();
  let autoHidden = false;
  if (shouldAutoHide(total?.w ?? 0) && target.status === "published") {
    const table = targetType === "post" ? "community_posts" : "community_comments";
    await db.prepare(`UPDATE ${table} SET status = 'hidden', hold_reason = 'reported' WHERE id = ?`)
      .bind(targetId).run();
    autoHidden = true;
    await logAdmin("system", "moderation.auto-hide", `${targetType}:${targetId}`,
      `weight ${total?.w ?? 0}`, cleanReason);
    const href = targetType === "post"
      ? `${COMMUNITY_PATH}/feed/${(target as { slug?: string | null }).slug ?? targetId}`
      : `${COMMUNITY_PATH}/feed/${(target as { post_id?: string }).post_id ?? ""}?comment=${targetId}`;
    const note = notify(target.author_id, reporter.id, "moderation",
      `Your ${targetType} was hidden after member reports and is waiting for moderator review.`, href);
    if (opts.defer) opts.defer(note); else await note;
  }
  // Alert staff on the first open report and again if it auto-hides;
  // intermediate reports just join the queue (no email flood).
  if ((total?.w ?? 0) === weight || autoHidden) {
    const alert = import("./email").then((m) => m.notifyReport({
      reportKey: `${targetType}:${targetId}:${autoHidden ? "hidden" : "open"}:${now().slice(0, 10)}`,
      targetType, reporterId: reporter.id,
      categoryId: (target as { category_id?: string | null }).category_id ?? null,
    }));
    if (opts.defer) opts.defer(alert);
    else void alert.catch(() => {});
  }
  return { ok: true, auto_hidden: autoHidden };
}

