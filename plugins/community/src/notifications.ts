// In-app notifications + member reports (P2). One table each, created in
// schema v6. Notifications are best-effort: a failed insert never breaks
// the action that triggered it.
import { COMMUNITY_ID } from "./constants";
import { getDb, assertActiveMember } from "./store";

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

export type NotificationKind = "comment" | "like" | "quest_review" | "report";

export async function notify(
  userId: string, actorId: string, kind: NotificationKind,
  text: string, href: string,
): Promise<void> {
  if (!userId || userId === actorId) return;
  try {
    const db = await getDb();
    await db.prepare(
      `INSERT INTO community_notifications
         (id, community_id, user_id, actor_id, kind, text, href, read_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).bind(uid(), COMMUNITY_ID, userId, actorId, kind, text.slice(0, 300), href, now()).run();
  } catch { /* best effort */ }
}

export interface NotificationRow {
  id: string; kind: string; text: string; href: string;
  read_at: string | null; created_at: string;
  actor_name?: string; actor_avatar_url?: string;
}

export const NOTIFICATIONS_PER_PAGE = 30;
export async function listNotifications(userId: string, page = 1): Promise<{ items: NotificationRow[]; total: number; page: number; pages: number }> {
  const db = await getDb();
  const totalRow = await db.prepare(
    "SELECT COUNT(*) AS n FROM community_notifications WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  const pages = Math.max(1, Math.ceil(total / NOTIFICATIONS_PER_PAGE));
  const p = Math.min(Math.max(1, page), pages);
  const rows = await db.prepare(
    `SELECT n.id, n.kind, n.text, n.href, n.read_at, n.created_at,
            COALESCE(p.display_name, '') AS actor_name,
            COALESCE(p.avatar_url, '') AS actor_avatar_url
     FROM community_notifications n
     LEFT JOIN community_profiles p ON p.user_id = n.actor_id
     WHERE n.community_id = ? AND n.user_id = ? ORDER BY n.created_at DESC, n.id DESC LIMIT ? OFFSET ?`,
  ).bind(COMMUNITY_ID, userId, NOTIFICATIONS_PER_PAGE, (p - 1) * NOTIFICATIONS_PER_PAGE).all<NotificationRow>();
  return { items: rows.results ?? [], total, page: p, pages };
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

/** Member report -> moderation. Deduped per reporter+target while open. */
export async function reportContent(
  reporter: { id: string; role?: number },
  targetType: "post" | "comment", targetId: string, reason: string,
): Promise<{ ok: true; already?: boolean }> {
  await assertActiveMember(reporter);
  const db = await getDb();
  const target = targetType === "post"
    ? await db.prepare("SELECT author_id FROM community_posts WHERE id = ? AND community_id = ? AND deleted_at IS NULL")
        .bind(targetId, COMMUNITY_ID).first<{ author_id: string }>()
    : await db.prepare("SELECT author_id, post_id FROM community_comments WHERE id = ? AND community_id = ? AND deleted_at IS NULL")
        .bind(targetId, COMMUNITY_ID).first<{ author_id: string; post_id: string }>();
  if (!target) throw new Error("Content not found");
  if (target.author_id === reporter.id) throw new Error("You cannot report your own content");
  const existing = await db.prepare(
    `SELECT id FROM community_reports WHERE community_id = ? AND reporter_id = ?
       AND target_type = ? AND target_id = ? AND status = 'open'`,
  ).bind(COMMUNITY_ID, reporter.id, targetType, targetId).first<{ id: string }>();
  if (existing) return { ok: true, already: true };
  await db.prepare(
    `INSERT INTO community_reports
       (id, community_id, reporter_id, target_type, target_id, reason, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
  ).bind(uid(), COMMUNITY_ID, reporter.id, targetType, targetId, reason.slice(0, 500), now()).run();
  // Phase 2: admin alert (queued email + in-app kind 'report' now used).
  void import("./email").then((m) => m.notifyReport({
    reportKey: `${targetType}:${targetId}`, targetType, reporterId: reporter.id,
  })).catch(() => {});
  return { ok: true };
}

export async function openReportCount(): Promise<number> {
  try {
    const db = await getDb();
    const row = await db.prepare(
      "SELECT COUNT(*) AS n FROM community_reports WHERE community_id = ? AND status = 'open'",
    ).bind(COMMUNITY_ID).first<{ n: number }>();
    return row?.n ?? 0;
  } catch { return 0; }
}
