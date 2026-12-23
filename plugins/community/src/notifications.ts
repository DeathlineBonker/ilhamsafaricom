// In-app notifications (bell) + the ONE notification registry
// (Batch 2 kontrak notifikasi/email). Every kind has exactly one
// declarative row: bell, email lane, audience. Producers call
// notify()/notifyEvent (email.ts); a kind without a registry row
// is a red guard test. Reports/moderation live in reports.ts.
import { COMMUNITY_ID } from "./constants";
import { getDb, currentOwnerId } from "./store";
import {
  cursorAfterDesc, decodeCursor, encodeCursor,
} from "../../../src/lib/pagination";
import { canRoleNumber } from "./capability";
import { membershipStaffPersonIds, membershipStaffRoles } from "./identity";

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

export type NotificationKind =
  | "system" | "comment" | "like" | "mention" | "quest_review"
  | "moderation" | "plan" | "event" | "level_up" | "team" | "announcement";

export type EmailLane = "mandatory" | "summary" | "broadcast" | "none";
export type AudienceScope = "self" | "team" | "moderators" | "owner";

/** The one rule table. mandatory = realtime email, locked, never
 *  batched; summary = daily-summary lane (Batch 3 engine; until
 *  then gated by the daily_summary toggle); broadcast = manual
 *  announcement with the 72h brake; none = bell only. */
export const NOTIFICATION_REGISTRY: Record<NotificationKind, {
  bell: true; lane: EmailLane; audience: AudienceScope;
}> = {
  system: { bell: true, lane: "none", audience: "self" },
  comment: { bell: true, lane: "summary", audience: "self" },
  like: { bell: true, lane: "summary", audience: "self" },
  mention: { bell: true, lane: "summary", audience: "self" },
  quest_review: { bell: true, lane: "summary", audience: "self" },
  moderation: { bell: true, lane: "mandatory", audience: "self" },
  plan: { bell: true, lane: "mandatory", audience: "self" },
  event: { bell: true, lane: "summary", audience: "self" },
  level_up: { bell: true, lane: "summary", audience: "self" },
  team: { bell: true, lane: "summary", audience: "team" },
  announcement: { bell: true, lane: "broadcast", audience: "self" },
};

export interface Recipient { user_id: string; email: string }

/** Actor display name for notification/email copy (subject/body name
 *  the actor; bell text is a fragment the UI/summary prefixes with
 *  this name). Lives here with the other actor/summary data. */
export async function displayNameOf(userId: string): Promise<string> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT display_name FROM community_profiles WHERE user_id = ?",
  ).bind(userId).first<{ display_name: string }>().catch(() => null);
  return row?.display_name?.trim() || "A member";
}

/** One inbox, one alert: dedupe recipients by email, owner row wins. */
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

async function recipientsForIds(ids: string[]): Promise<Recipient[]> {
  const db = await getDb();
  const out: Recipient[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    if (!part.length) continue;
    const rows = await db.prepare(
      `SELECT user_id, email FROM community_memberships
        WHERE community_id = ? AND status = 'active' AND email <> ''
          AND user_id IN (${part.map(() => "?").join(",")})`,
    ).bind(COMMUNITY_ID, ...part).all<Recipient>();
    out.push(...(rows.results ?? []));
  }
  return out;
}

/** THE audience definition, read from the capability table (the one
 *  rights source) instead of a copied role list:
 *  - moderators = everyone who may work the moderation queue for
 *    this category: owner/editor/global moderator (capability
 *    "moderation.queue", global by canModerateCategory) plus
 *    category-assigned moderators of exactly this category (or a
 *    global '' assignment). A moderator of another category is
 *    never alerted.
 *  - team = staff who may act on team alerts: quest.review or
 *    payment.markPaid (owner/editor/global moderator today).
 *    Category-assigned moderators are not global team and stay out.
 *  - owner = the explicit owner only.
 *  Always deduped by email, owner row wins. */
export async function audience(
  scope: Exclude<AudienceScope, "self">,
  opts: { categoryId?: string | null; excludeUserId?: string } = {},
): Promise<Recipient[]> {
  const db = await getDb();
  const ownerId = await currentOwnerId(db).catch(() => null);
  if (scope === "owner") {
    if (!ownerId || ownerId === opts.excludeUserId) return [];
    return dedupeStaffRecipients(await recipientsForIds([ownerId]), ownerId);
  }
  // Roster from the one staff definition (identity.ts): ids from
  // membershipStaffPersonIds, the role number per id from
  // membershipStaffRoles, capability filter per role. The owner is
  // added explicitly — ownership is community.owner_user_id, never
  // inferred from a role row.
  const [staffIds, staffRoles] = await Promise.all([
    membershipStaffPersonIds(db),
    membershipStaffRoles(db),
  ]);
  const ids = new Set(staffIds.filter((id) => {
    const roleNumber = staffRoles.get(id) ?? 0;
    const isOwner = id === ownerId;
    return scope === "moderators"
      ? canRoleNumber(roleNumber, "moderation.queue", { isOwner })
      : canRoleNumber(roleNumber, "quest.review", { isOwner })
        || canRoleNumber(roleNumber, "payment.markPaid", { isOwner });
  }));
  if (ownerId) ids.add(ownerId);
  let rows: Recipient[] = await recipientsForIds([...ids]);
  if (scope === "moderators") {
    const mods = await db.prepare(
      `SELECT DISTINCT m.user_id, mem.email FROM community_moderators m
       JOIN community_memberships mem ON mem.community_id = m.community_id
         AND mem.user_id = m.user_id AND mem.status = 'active' AND mem.email <> ''
       WHERE m.community_id = ? AND (m.category_id = '' OR m.category_id = ?)`,
    ).bind(COMMUNITY_ID, opts.categoryId ?? "").all<Recipient>()
      .catch(() => ({ results: [] as Recipient[] }));
    rows = [...rows, ...(mods.results ?? [])];
  }
  return dedupeStaffRecipients(
    rows.filter((r) => r.user_id !== opts.excludeUserId), ownerId);
}

export interface SummaryItem {
  id: string; kind: string; text: string; href: string;
  created_at: string; actor_count: number;
  /** Display name of the actor; "" for system rows. */
  actor_name: string;
  /** Title of the post the href points at, when it resolves. */
  title: string;
}

/** Daily-summary data door: exact total plus the newest `limit`
 *  unread, not-yet-emailed summary-lane items WITH the actor name,
 *  target post title, href, kind and time the bell row already
 *  knows — the summary email renders these, never bare bell
 *  fragments. Total is a real COUNT so "…and N more" is exact. */
export async function summaryNotificationItems(
  userId: string, sinceIso: string, kinds: readonly string[], limit = 20,
): Promise<{ total: number; items: SummaryItem[] }> {
  const db = await getDb();
  const marks = kinds.map(() => "?").join(",");
  const binds = [COMMUNITY_ID, userId, sinceIso, ...kinds];
  const count = await db.prepare(
    `SELECT COUNT(*) AS n FROM community_notifications
      WHERE community_id = ? AND user_id = ? AND read_at IS NULL
        AND emailed_at IS NULL AND created_at >= ? AND kind IN (${marks})`,
  ).bind(...binds).first<{ n: number }>().catch(() => null);
  const rows = await db.prepare(
    `SELECT n.id, n.kind, n.text, n.href, n.created_at, n.actor_count,
            COALESCE(p.display_name, '') AS actor_name
       FROM community_notifications n
       LEFT JOIN community_profiles p ON p.user_id = n.actor_id
      WHERE n.community_id = ? AND n.user_id = ? AND n.read_at IS NULL
        AND n.emailed_at IS NULL AND n.created_at >= ?
        AND n.kind IN (${marks})
      ORDER BY n.created_at DESC, n.id DESC LIMIT ?`,
  ).bind(...binds, Math.max(1, limit))
    .all<Omit<SummaryItem, "title">>()
    .catch(() => ({ results: [] as Omit<SummaryItem, "title">[] }));
  const items: SummaryItem[] = (rows.results ?? []).map((r) => ({ ...r, title: "" }));
  // Resolve post titles for feed hrefs in one bounded query.
  const slugs = [...new Set(items.flatMap((i) => {
    const m = i.href.match(/\/feed\/([^/?#]+)/);
    if (!m) return [];
    try { return [decodeURIComponent(m[1])]; } catch { return [m[1]]; }
  }))].slice(0, 50);
  if (slugs.length) {
    const posts = await db.prepare(
      `SELECT id, slug, title FROM community_posts
        WHERE community_id = ? AND (slug IN (${slugs.map(() => "?").join(",")})
          OR id IN (${slugs.map(() => "?").join(",")}))`,
    ).bind(COMMUNITY_ID, ...slugs, ...slugs)
      .all<{ id: string; slug: string; title: string }>()
      .catch(() => ({ results: [] as { id: string; slug: string; title: string }[] }));
    const byKey = new Map<string, string>();
    for (const post of posts.results ?? []) {
      if (post.title) { byKey.set(post.slug, post.title); byKey.set(post.id, post.title); }
    }
    for (const item of items) {
      const m = item.href.match(/\/feed\/([^/?#]+)/);
      if (!m) continue;
      let key = m[1];
      try { key = decodeURIComponent(key); } catch { /* raw key */ }
      item.title = byKey.get(key) ?? "";
    }
  }
  return { total: Number(count?.n ?? items.length), items };
}

/** Bell insert. dedupeKey: replay = no-op. groupKey: aggregate into
 *  the unread row for that group (100 likes = 1 row, actor_count). */
export async function notify(
  userId: string, actorId: string, kind: NotificationKind,
  text: string, href: string,
  opts: { dedupeKey?: string; groupKey?: string } = {},
): Promise<void> {
  if (!userId || userId === actorId) return;
  try {
    const db = await getDb();
    if (opts.groupKey) {
      const updated = await db.prepare(
        `UPDATE community_notifications
           SET actor_id = ?, text = ?, href = ?, actor_count = actor_count + 1,
               created_at = ?
         WHERE community_id = ? AND user_id = ? AND group_key = ? AND read_at IS NULL`,
      ).bind(actorId, text.slice(0, 300), href, now(), COMMUNITY_ID, userId,
        opts.groupKey.slice(0, 200)).run() as { meta?: { changes?: number } };
      if (updated.meta?.changes) return;
    }
    await db.prepare(
      `INSERT OR IGNORE INTO community_notifications
         (id, community_id, user_id, actor_id, kind, text, href, read_at, created_at, dedupe_key, group_key, actor_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 1)`,
    ).bind(uid(), COMMUNITY_ID, userId, actorId, kind, text.slice(0, 300), href, now(),
      opts.dedupeKey?.slice(0, 200) || null,
      opts.groupKey?.slice(0, 200) || null).run();
  } catch { /* best effort: bell never breaks the action */ }
}

export interface NotificationRow {
  id: string; kind: string; text: string; href: string;
  read_at: string | null; created_at: string; actor_count: number;
  actor_name?: string; actor_avatar_url?: string;
}

export const NOTIFICATIONS_PER_PAGE = 30;
/** Retention cap: only the newest 1,000 notifications are kept per
 *  user, so cursor paging stops there too — explained in the page
 *  ("Showing newest 1,000 kept notifications."), never silent. */
export const NOTIFICATIONS_MAX_LIMIT = 1000;
type Db = Awaited<ReturnType<typeof getDb>>;
async function notificationRows(
  db: Db, userId: string, limit: number, offset: number, unreadOnly = false,
  cursor?: { sql: string; binds: (string | number)[] },
) {
  const rows = await db.prepare(
    `SELECT n.id, n.kind, n.text, n.href, n.read_at, n.created_at, n.actor_count,
            COALESCE(p.display_name, '') AS actor_name,
            COALESCE(p.avatar_url, '') AS actor_avatar_url
     FROM community_notifications n
     LEFT JOIN community_profiles p ON p.user_id = n.actor_id
     WHERE n.community_id = ? AND n.user_id = ?${unreadOnly ? " AND n.read_at IS NULL" : ""}${cursor?.sql ? ` AND ${cursor.sql}` : ""}
     ORDER BY n.created_at DESC, n.id DESC LIMIT ? OFFSET ?`,
  ).bind(COMMUNITY_ID, userId, ...(cursor?.binds ?? []), limit, offset)
    .all<NotificationRow>();
  return rows.results ?? [];
}
/** Bell dropdown door (LT-13): newest 12 only, NO COUNT. */
export async function bellNotifications(userId: string, limit = 12): Promise<NotificationRow[]> {
  const db = await getDb();
  return notificationRows(db, userId, Math.min(12, Math.max(1, limit)), 0);
}
export interface NotificationPage {
  items: NotificationRow[]; total: number; page: number; pages: number;
  limit: number; hasMore: boolean; nextCursor: string | null;
  /** True when cursor paging stopped at the 1,000-row retention cap
   *  while older rows still exist (total > cap). */
  capReached: boolean;
  /** Rows already shown before this slice (cursor door; 0 otherwise
   *  offset of the page) so "Showing X of Y" stays exact. */
  shownBefore: number;
}

/** Two doors, one order (created_at DESC, id DESC):
 *  - cursor door (notifications page "Load older"): pass
 *    `cursor: null` for the newest 30, then the returned
 *    nextCursor for each older slice. Append-only — rows already
 *    on screen are never re-fetched, and new arrivals at the top
 *    cannot shift the slice (no duplicates/skips). Stops at the
 *    1,000-row retention cap; capReached says so honestly.
 *  - page door (MCP list_notifications): offset page of 30,
 *    clamped, exact total/pages. Unchanged shape plus hasMore. */
export async function listNotifications(
  userId: string, page = 1,
  opts: { unreadOnly?: boolean; cursor?: string | null } = {},
): Promise<NotificationPage> {
  const db = await getDb();
  // Unread filter is server-side: total/pages follow the filter,
  // never the whole inbox, so "Showing X of Y" cannot lie.
  const totalRow = await db.prepare(
    `SELECT COUNT(*) AS n FROM community_notifications
      WHERE community_id = ? AND user_id = ?${opts.unreadOnly ? " AND read_at IS NULL" : ""}`,
  ).bind(COMMUNITY_ID, userId).first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  const pages = Math.max(1, Math.ceil(total / NOTIFICATIONS_PER_PAGE));
  if (opts.cursor !== undefined) {
    // Broken/foreign cursor = first page, never a 500 (helper rule).
    const key = decodeCursor(opts.cursor);
    const validKey = key && typeof key.t === "string"
      && typeof key.id === "string" ? key : null;
    const shownBefore = validKey && typeof validKey.n === "number"
      ? Math.min(NOTIFICATIONS_MAX_LIMIT, Math.max(0, Math.floor(validKey.n)))
      : 0;
    const size = Math.min(NOTIFICATIONS_PER_PAGE,
      NOTIFICATIONS_MAX_LIMIT - shownBefore);
    if (size <= 0) {
      return { items: [], total, page: pages, pages,
        limit: NOTIFICATIONS_PER_PAGE, hasMore: false, nextCursor: null,
        capReached: total > NOTIFICATIONS_MAX_LIMIT, shownBefore };
    }
    const after = cursorAfterDesc(["n.created_at", "n.id"],
      [validKey?.t as string | undefined,
       validKey?.id as string | undefined]);
    // Fetch one extra row: hasMore is measured, never guessed.
    const fetched = await notificationRows(
      db, userId, size + 1, 0, !!opts.unreadOnly, after);
    const items = fetched.slice(0, size);
    const shown = shownBefore + items.length;
    const hasMore = fetched.length > size && shown < NOTIFICATIONS_MAX_LIMIT;
    const last = items[items.length - 1];
    return { items, total,
      page: Math.max(1, Math.ceil(shown / NOTIFICATIONS_PER_PAGE)), pages,
      limit: NOTIFICATIONS_PER_PAGE, hasMore,
      nextCursor: hasMore && last
        ? encodeCursor({ t: last.created_at, id: last.id, n: shown })
        : null,
      capReached: total > NOTIFICATIONS_MAX_LIMIT
        && shown >= NOTIFICATIONS_MAX_LIMIT,
      shownBefore };
  }
  // Paged door (MCP list_notifications): one page of 30, unchanged.
  const p = Math.min(Math.max(1, page), pages);
  const items = await notificationRows(db, userId, NOTIFICATIONS_PER_PAGE, (p - 1) * NOTIFICATIONS_PER_PAGE, !!opts.unreadOnly);
  const last = items[items.length - 1];
  const hasMore = p < pages;
  return { items, total, page: p, pages, limit: NOTIFICATIONS_PER_PAGE,
    hasMore,
    nextCursor: hasMore && last
      ? encodeCursor({ t: last.created_at, id: last.id, n: p * NOTIFICATIONS_PER_PAGE })
      : null,
    capReached: false, shownBefore: (p - 1) * NOTIFICATIONS_PER_PAGE };
}

/** The one unread count. */
export async function unreadCount(userId: string): Promise<number> {
  try {
    const db = await getDb();
    const row = await db.prepare(
      "SELECT COUNT(*) AS n FROM community_notifications WHERE community_id = ? AND user_id = ? AND read_at IS NULL",
    ).bind(COMMUNITY_ID, userId).first<{ n: number }>();
    return row?.n ?? 0;
  } catch { return 0; }
}

export async function markOneRead(userId: string, id: string): Promise<{ ok: true }> {
  const db = await getDb();
  await db.prepare(
    "UPDATE community_notifications SET read_at = ? WHERE community_id = ? AND user_id = ? AND id = ? AND read_at IS NULL",
  ).bind(now(), COMMUNITY_ID, userId, id).run();
  return { ok: true };
}

export async function markAllRead(userId: string): Promise<{ ok: true }> {
  const db = await getDb();
  await db.prepare(
    "UPDATE community_notifications SET read_at = ? WHERE community_id = ? AND user_id = ? AND read_at IS NULL",
  ).bind(now(), COMMUNITY_ID, userId).run();
  return { ok: true };
}

/** Email prefs door (Batch D): the two optional toggles
 *  (daily_summary, announcements) read/write through here so
 *  notification surfaces have one named door. The implementation
 *  stays in email.ts (the one prefs owner — token rotation,
 *  mandatory-mail rules); dynamic import because email.ts reads
 *  the registry above, so a static import back would cycle.
 *  Mandatory email has no toggle anywhere. */
export interface NotificationPrefs {
  daily_summary: boolean;
  announcements: boolean;
}
export async function getNotificationPrefs(
  userId: string,
): Promise<NotificationPrefs> {
  const { getPrefs } = await import("./email");
  return getPrefs(userId);
}
export async function updateNotificationPrefs(
  userId: string, patch: Partial<NotificationPrefs>,
): Promise<NotificationPrefs> {
  const { updatePrefs } = await import("./email");
  return updatePrefs(userId, patch);
}

// Reports moved to reports.ts (Batch 2); re-exported so existing
// importers outside this batch keep working.
export {
  REPORT_REASONS, AUTO_HIDE_WEIGHT, reportWeight, shouldAutoHide, reportContent,
} from "./reports";
