// Gamification (Slice 7): points, levels, directory, leaderboard, quests.
// Points sources: like received (+1, Skool), lesson done (+2), quest
// approved by a human mentor (+quest.points, the differentiation).
// Every award is deduped by dedupe_key; un-like/un-done removes the event.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { canRoleNumber } from "./capability";
import { membershipStaffRoles } from "./identity";
import { effectiveTierSql, ownerUserIdSql } from "./schema";
import { bodyExcerpt, normalizeRichBody } from "./portable";
import {
  gateForResource, normalizeBloom,
  isSafeUrl,
  levelForPoints,
  levelTitle,
  resolveEffectiveGate,
  levelProgress,
  summarizeUnlocks,
  type DirectoryMember,
  type LeaderboardRow,
  type QuestInput,
  type QuestRow,
  type SubmissionRow, type TopicRef,
  type UnlockRow,
} from "./rules";
// levelForPoints (rules.ts, pure) is the single level source; re-exported
// here so gamification surfaces import level math from one door.
export { levelForPoints, levelProgress, levelTitle, pointsToNextLevel } from "./rules";
import { assertActiveMember, currentOwnerId, getDb, getLevelConfig } from "./store";
import { assertPlanCanWrite, gateContext, listOffers, listTiers } from "./tiers";
import { emailForUser, notifyEvent } from "./email";
import { sharedCached } from "./shared-cache";
import { mentionNamesRecord } from "./member-mentions";
import {
  clampLimit, decodeCursor, encodeCursor, pageMeta,
} from "../../../src/lib/pagination";

const now = () => new Date().toISOString();

// Batch M gate honesty: a paid tier is buyable only while its tier
// row is active AND an active priced offer exists. Active alone
// (soldPlanSlots) promoted tiers nobody could buy. One truth for
// every gate/rail/profile CTA; Plans sold-definition cleanup is
// Batch I, which moves this definition to the rules owner.
export interface GateOfferTruth {
  freeJoin: boolean;
  buyable: ("premium" | "vip")[];
  cheapestBuyable: "premium" | "vip" | null;
}
export function gateOfferTruthFrom(
  tiers: { slot: string; active: number }[],
  offers: { tier: string; price_idr: number; active: number }[],
): GateOfferTruth {
  const buyable = (["premium", "vip"] as const).filter((slot) =>
    tiers.find((t) => t.slot === slot)?.active === 1
    && offers.some((o) => o.tier === slot && o.active === 1 && o.price_idr > 0));
  return {
    freeJoin: tiers.find((t) => t.slot === "standard")?.active === 1,
    buyable: [...buyable],
    cheapestBuyable: buyable[0] ?? null,
  };
}
export async function gateOfferTruth(): Promise<GateOfferTruth> {
  const [tiers, offers] = await Promise.all([listTiers(), listOffers(true)]);
  return gateOfferTruthFrom(tiers, offers);
}
/** Next buyable tier above current, or null: never promote a tier
 *  with no priced offer. Standard may skip an unsold Premium. */
export function upgradeTargetTier(
  current: string, truth: GateOfferTruth,
): "premium" | "vip" | null {
  if (current === "standard") return truth.cheapestBuyable;
  if (current === "premium") return truth.buyable.includes("vip") ? "vip" : null;
  return null;
}
/** Locked quest = title only (Henry 2026-12-23): description never
 *  reaches a viewer who has not passed the gate. */
export function questForViewer<T extends { description: string; description_pt?: string | null }>(
  quest: T, unlocked: boolean,
): T {
  return unlocked ? quest : { ...quest, description: "", description_pt: null };
}

export async function awardPoints(
  userId: string, source: string, points: number, dedupeKey: string,
): Promise<void> {
  const db = await getDb();
  const res = await db.prepare(
    `INSERT OR IGNORE INTO community_point_events
       (id, community_id, user_id, source, points, dedupe_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, userId, source, points, dedupeKey, now()).run();
  if ((res as { meta?: { changes?: number } }).meta?.changes) {
    const before = await db.prepare("SELECT points_total FROM community_memberships WHERE community_id = ? AND user_id = ?")
      .bind(COMMUNITY_ID, userId).first<{ points_total: number }>().catch(() => null);
    await db.prepare(
      "UPDATE community_memberships SET points_total = points_total + ? WHERE community_id = ? AND user_id = ?",
    ).bind(points, COMMUNITY_ID, userId).run();
    const levelConfig = await getLevelConfig();
    const oldLevel = levelForPoints(before?.points_total ?? 0, levelConfig);
    const newLevel = levelForPoints((before?.points_total ?? 0) + points, levelConfig);
    if (newLevel > oldLevel) {
      const title = levelTitle(newLevel, levelConfig);
      const totalPoints = (before?.points_total ?? 0) + points;
      // Accurate claim only: the level check now passes for content
      // gated at this level; a plan gate on the same content still
      // applies. Name the actual unlocks when there are any.
      const unlocks = (await levelUnlocks().catch(() => ({} as Record<number, string[]>)))
        [newLevel] ?? [];
      const unlockLine = unlocks.length
        ? ` That includes ${unlocks.join(", ")} gated at Level ${newLevel}.`
        : "";
      const body = `You reached Level ${newLevel} - ${title}, with ${totalPoints} points. Content gated at Level ${newLevel} or below now passes the level check for you (a plan gate on the same content still applies).${unlockLine} Keep creating — progress here is earned, never bought.`;
      await notifyEvent({
        kind: "level_up", actorId: "system",
        recipients: [{ user_id: userId, email: await emailForUser(userId).catch(() => "") }],
        text: `You reached Level ${newLevel} - ${title} (${totalPoints} points).${unlockLine}`,
        href: `${COMMUNITY_PATH}/leaderboard`,
        email: {
          subject: `You reached Level ${newLevel} - ${title}`,
          body,
          ctaLabel: "See the leaderboard", ctaPath: `${COMMUNITY_PATH}/leaderboard`,
        },
        emailKind: "level_up",
        dedupeKey: `level-up:${userId}:${newLevel}`,
      }).catch(() => {});
    }
  }
}

export async function revokePoints(dedupeKey: string): Promise<void> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT user_id, points FROM community_point_events WHERE dedupe_key = ?",
  ).bind(dedupeKey).first<{ user_id: string; points: number }>();
  if (!row) return;
  await db.prepare("DELETE FROM community_point_events WHERE dedupe_key = ?").bind(dedupeKey).run();
  await db.prepare(
    "UPDATE community_memberships SET points_total = MAX(0, points_total - ?) WHERE community_id = ? AND user_id = ?",
  ).bind(row.points, COMMUNITY_ID, row.user_id).run();
}

/** Like toggle hook: author earns +1, never for self-likes. */
export async function onLikeToggled(
  likerId: string, targetType: "post" | "comment", targetId: string, liked: boolean,
): Promise<void> {
  const key = `like_${targetType}:${likerId}:${targetId}`;
  if (!liked) return revokePoints(key);
  const db = await getDb();
  const table = targetType === "post" ? "community_posts" : "community_comments";
  const row = await db.prepare(
    `SELECT author_id FROM ${table} WHERE id = ? AND status = 'published' AND deleted_at IS NULL`,
  ).bind(targetId).first<{ author_id: string }>();
  if (!row || row.author_id === likerId) return;
  await awardPoints(row.author_id, `like_${targetType}`, 1, key);
}

export async function onLessonToggled(userId: string, lessonId: string, done: boolean): Promise<void> {
  const key = `lesson:${userId}:${lessonId}`;
  if (done) await awardPoints(userId, "lesson", 2, key);
  else await revokePoints(key);
}

// Explicit owner (v14), earliest-active fallback only while unset.
const OWNER = ownerUserIdSql("m.community_id");

export type DirectoryFilter = "members" | "team";

/** Live admin roster (Kontrak D): personId -> live role, plus the
 *  explicit owner; returned rows carry the live role as label. */
async function liveAdminRoles(db: Awaited<ReturnType<typeof getDb>>) {
  const roles = await membershipStaffRoles(db).catch(() => new Map<string, number>());
  const ownerId = await currentOwnerId(db).catch(() => null);
  if (ownerId && !roles.has(ownerId)) roles.set(ownerId, 0);
  return roles;
}

export async function directoryCounts(): Promise<{ members: number; team: number }> {
  const db = await getDb();
  const [row, roles] = await Promise.all([
    db.prepare(
      `SELECT COUNT(*) AS members FROM community_memberships m
        WHERE m.community_id = ? AND m.status = 'active'`,
    ).bind(COMMUNITY_ID).first<{ members: number }>(),
    liveAdminRoles(db),
  ]);
  let admins = 0;
  const ids = [...roles.keys()];
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    const r = await db.prepare(
      `SELECT COUNT(*) AS n FROM community_memberships
        WHERE community_id = ? AND status = 'active'
          AND user_id IN (${part.map(() => "?").join(",")})`,
    ).bind(COMMUNITY_ID, ...part).first<{ n: number }>();
    admins += r?.n ?? 0;
  }
  return { members: row?.members ?? 0, team: admins };
}

export const DIRECTORY_PAGE = 50;
// Paginated directory. Points come from one grouped aggregate (indexed),
// and post/comment/lesson counts are computed only for the page's rows —
// previously 4 correlated subqueries ran for every member before LIMIT.
export async function listDirectory(
  search = "", filter: DirectoryFilter = "members", page = 1, perPage = DIRECTORY_PAGE,
): Promise<{ members: DirectoryMember[]; total: number; page: number; pages: number; hasMore: boolean }> {
  const db = await getDb();
  const like = `%${search.replace(/[%_]/g, "")}%`;
  const size = clampLimit(perPage, { default: DIRECTORY_PAGE, max: 100 });
  // Admins filter + label by LIVE role (Kontrak D), not the mirror.
  const roles = await liveAdminRoles(db);
  const adminIds = [...roles.keys()];
  const adminClause = filter === "team"
    ? (adminIds.length
      ? `AND m.user_id IN (${adminIds.map(() => "?").join(",")})`
      : "AND 1 = 0")
    : "";
  const where = `m.community_id = ? AND m.status = 'active'
       ${adminClause}
       AND (? = '' OR COALESCE(pr.display_name, '') LIKE ?)`;
  const binds = [COMMUNITY_ID, ...(filter === "team" ? adminIds : []), search, like];
  // Pagination phase 1: exact COUNT + clamped page. total/pages were
  // lower bounds and MCP dropped hasMore, so agents could not tell
  // whether another page existed.
  const countRow = await db.prepare(
    `SELECT COUNT(*) AS n FROM community_memberships m
      LEFT JOIN community_profiles pr ON pr.user_id = m.user_id
      WHERE ${where}`,
  ).bind(...binds).first<{ n: number }>();
  const meta = pageMeta(countRow?.n ?? 0, page, size);
  const current = meta.page;
  const rows = await db.prepare(
    `SELECT page.user_id, page.display_name, page.avatar_url, page.bio, page.tier, page.joined_at,
            page.points, page.is_owner,
            page.post_count AS post_count,
            page.comment_count AS comment_count,
            (SELECT COUNT(*) FROM community_progress pg WHERE pg.user_id = page.user_id) AS lessons_done
     FROM (
       SELECT m.user_id, COALESCE(pr.display_name, '') AS display_name,
              COALESCE(pr.avatar_url, '') AS avatar_url,
              COALESCE(pr.bio, '') AS bio, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier, m.joined_at,
              m.points_total AS points, m.post_count, m.comment_count,
              (m.user_id = ${OWNER}) AS is_owner
       FROM community_memberships m
       LEFT JOIN community_profiles pr ON pr.user_id = m.user_id
       WHERE ${where}
       ORDER BY points DESC, m.joined_at ASC, m.user_id ASC LIMIT ? OFFSET ?
     ) page`,
  ).bind(...binds, meta.perPage, meta.offset).all<DirectoryMember>();
  const members = rows.results ?? [];
  for (const m of members) m.live_role = roles.get(m.user_id) ?? 0;
  return { members, total: meta.total, page: current,
    pages: meta.pages, hasMore: meta.hasNext };
}

export type LeaderboardPeriod = "7d" | "30d" | "all";
// Rail + leaderboard page render the same boards for every viewer:
// shared cache TTL 300s (Kontrak B) with single-flight, replacing
// the per-isolate 60s map every isolate re-warmed from D1.
export async function leaderboard(period: LeaderboardPeriod, limit = 50): Promise<LeaderboardRow[]> {
  const size = clampLimit(limit, { default: 10, max: 50 });
  return sharedCached(`board:${period}:${size}`,
    () => loadLeaderboard(period, size));
}
async function loadLeaderboard(period: LeaderboardPeriod, limit = 50): Promise<LeaderboardRow[]> {
  const db = await getDb();
  if (period === "all") {
    // All-time reads stored points_total via index, no event aggregation.
    const rows = await db.prepare(
      `SELECT m.user_id, COALESCE(pr.display_name, '') AS display_name,
              COALESCE(pr.avatar_url, '') AS avatar_url, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier,
              m.points_total AS points, m.points_total AS total_points,
              (m.user_id = ${OWNER}) AS is_owner
       FROM community_memberships m
       LEFT JOIN community_profiles pr ON pr.user_id = m.user_id
       WHERE m.community_id = ? AND m.status = 'active'
       ORDER BY m.points_total DESC, m.joined_at ASC, m.user_id ASC LIMIT ?`,
    ).bind(COMMUNITY_ID, limit).all<LeaderboardRow>();
    return rows.results ?? [];
  }
  const since = new Date(Date.now() - (period === "7d" ? 7 : 30) * 86400000).toISOString();
  const rows = await db.prepare(
    `SELECT m.user_id, COALESCE(pr.display_name, '') AS display_name,
            COALESCE(pr.avatar_url, '') AS avatar_url, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier,
            COALESCE(pe.points, 0) AS points,
            m.points_total AS total_points,
            (m.user_id = ${OWNER}) AS is_owner
     FROM community_memberships m
     LEFT JOIN community_profiles pr ON pr.user_id = m.user_id
     LEFT JOIN (SELECT user_id, SUM(points) AS points FROM community_point_events
                WHERE community_id = ? AND created_at >= ? GROUP BY user_id) pe
       ON pe.user_id = m.user_id
     WHERE m.community_id = ? AND m.status = 'active'
     ORDER BY points DESC, total_points DESC, m.joined_at ASC, m.user_id ASC LIMIT ?`,
  ).bind(COMMUNITY_ID, since, COMMUNITY_ID, limit).all<LeaderboardRow>();
  return rows.results ?? [];
}

/** The viewer's own honest rank (pagination phase 2): 1 + the count
 *  of active members strictly ahead under the exact board ordering
 *  (all: points_total, joined, user_id; 7/30d: period points,
 *  points_total, joined, user_id). Null when the user is not an
 *  active member — never an invented rank. Not shared-cached: it is
 *  per-viewer and must agree with the member's own points. */
export async function leaderboardRank(
  period: LeaderboardPeriod, userId: string,
): Promise<{ rank: number; points: number; total: number } | null> {
  const db = await getDb();
  const since = new Date(Date.now() - (period === "7d" ? 7 : 30) * 86400000).toISOString();
  const me = await db.prepare(
    `SELECT m.points_total, m.joined_at,
            (SELECT COALESCE(SUM(points), 0) FROM community_point_events
              WHERE community_id = ? AND user_id = m.user_id AND created_at >= ?)
              AS period_points
     FROM community_memberships m
     WHERE m.community_id = ? AND m.status = 'active' AND m.user_id = ?`,
  ).bind(COMMUNITY_ID, since, COMMUNITY_ID, userId)
    .first<{ points_total: number; joined_at: string; period_points: number }>();
  if (!me) return null;
  const totalRow = db.prepare(
    `SELECT COUNT(*) AS n FROM community_memberships
      WHERE community_id = ? AND status = 'active'`,
  ).bind(COMMUNITY_ID).first<{ n: number }>();
  const aheadRow = period === "all"
    ? db.prepare(
        `SELECT COUNT(*) AS n FROM community_memberships m
          WHERE m.community_id = ? AND m.status = 'active' AND m.user_id <> ?
            AND (m.points_total > ?
              OR (m.points_total = ? AND m.joined_at < ?)
              OR (m.points_total = ? AND m.joined_at = ? AND m.user_id < ?))`,
      ).bind(COMMUNITY_ID, userId,
        me.points_total, me.points_total, me.joined_at,
        me.points_total, me.joined_at, userId).first<{ n: number }>()
    : db.prepare(
        `SELECT COUNT(*) AS n FROM community_memberships m
          LEFT JOIN (SELECT user_id, SUM(points) AS points FROM community_point_events
                     WHERE community_id = ? AND created_at >= ? GROUP BY user_id) pe
            ON pe.user_id = m.user_id
          WHERE m.community_id = ? AND m.status = 'active' AND m.user_id <> ?
            AND (COALESCE(pe.points, 0) > ?
              OR (COALESCE(pe.points, 0) = ? AND m.points_total > ?)
              OR (COALESCE(pe.points, 0) = ? AND m.points_total = ? AND m.joined_at < ?)
              OR (COALESCE(pe.points, 0) = ? AND m.points_total = ?
                  AND m.joined_at = ? AND m.user_id < ?))`,
      ).bind(COMMUNITY_ID, since, COMMUNITY_ID, userId,
        me.period_points,
        me.period_points, me.points_total,
        me.period_points, me.points_total, me.joined_at,
        me.period_points, me.points_total, me.joined_at, userId)
        .first<{ n: number }>();
  const [total, ahead] = await Promise.all([totalRow, aheadRow]);
  return {
    rank: (ahead?.n ?? 0) + 1,
    points: period === "all" ? me.points_total : me.period_points,
    total: total?.n ?? 0,
  };
}

// ---------- Quests ----------

const QUEST_SELECT = `SELECT q.id, q.title, q.description, q.description_pt, q.points, q.gate_tier, q.gate_level,
  q.sort_order, q.related_course_id, q.bloom, q.status, q.created_at,
  (SELECT c.title FROM community_courses c
    WHERE c.id = q.related_course_id AND c.status = 'published') AS related_course_title,
  (SELECT COUNT(*) FROM community_quest_submissions s WHERE s.quest_id = q.id) AS submission_count,
  (SELECT COUNT(*) FROM community_quest_submissions s WHERE s.quest_id = q.id AND s.status = 'approved') AS approved_count,
  (SELECT s.status FROM community_quest_submissions s
    WHERE s.quest_id = q.id AND s.user_id = ? ORDER BY s.created_at DESC LIMIT 1) AS my_status,
  (SELECT s.review_note FROM community_quest_submissions s
    WHERE s.quest_id = q.id AND s.user_id = ? ORDER BY s.created_at DESC LIMIT 1) AS my_note,
  (SELECT s.id FROM community_quest_submissions s
    WHERE s.quest_id = q.id AND s.user_id = ? ORDER BY s.created_at DESC LIMIT 1) AS my_submission_id,
  (SELECT s.body FROM community_quest_submissions s
    WHERE s.quest_id = q.id AND s.user_id = ? ORDER BY s.created_at DESC LIMIT 1) AS my_body,
  (SELECT s.body_pt FROM community_quest_submissions s
    WHERE s.quest_id = q.id AND s.user_id = ? ORDER BY s.created_at DESC LIMIT 1) AS my_body_pt,
  (SELECT s.link_url FROM community_quest_submissions s
    WHERE s.quest_id = q.id AND s.user_id = ? ORDER BY s.created_at DESC LIMIT 1) AS my_link_url
  FROM community_quests q`;

/** Curated quest order (phase B): team sort_order first, newest
 *  inside one order value, id tie-breaker. One definition for the
 *  member cursor list and the Manage list. */
export const QUEST_ORDER = "q.sort_order ASC, q.created_at DESC, q.id DESC";
/** Keyset fragment matching QUEST_ORDER (mixed ASC/DESC, so the
 *  generic desc helper cannot express it). Pure. Unit-tested. */
export function questCursorAfter(
  cur: { s?: unknown; t?: unknown; id?: unknown } | null,
): { sql: string; binds: (string | number)[] } {
  if (!cur || typeof cur.s !== "number" || typeof cur.t !== "string" || typeof cur.id !== "string")
    return { sql: "", binds: [] };
  return {
    sql: "(q.sort_order > ? OR (q.sort_order = ? AND (q.created_at < ? OR (q.created_at = ? AND q.id < ?))))",
    binds: [cur.s, cur.s, cur.t, cur.t, cur.id],
  };
}

async function attachQuestTopics<T extends QuestRow>(rows: T[]): Promise<T[]> {
  if (!rows.length) return rows;
  const db = await getDb();
  const ids = rows.map((r) => r.id);
  const found = await db.prepare(
    `SELECT a.target_id, c.id, c.slug, c.label FROM community_category_assignments a
       JOIN community_categories c ON c.id = a.category_id AND c.kind = 'quest'
      WHERE a.community_id = ? AND a.target_kind = 'quest'
        AND a.target_id IN (${ids.map(() => "?").join(",")})
      ORDER BY c.sort_order, c.label, c.id`,
  ).bind(COMMUNITY_ID, ...ids).all<{ target_id: string } & TopicRef>();
  const byQuest = new Map<string, TopicRef[]>();
  for (const r of found.results ?? []) {
    const list = byQuest.get(r.target_id) ?? [];
    list.push({ id: r.id, slug: r.slug, label: r.label });
    byQuest.set(r.target_id, list);
  }
  return rows.map((r) => ({ ...r, topics: byQuest.get(r.id) ?? [] }));
}

async function setQuestTopics(questId: string, categoryIds: string[] | undefined): Promise<void> {
  if (categoryIds === undefined) return;
  const db = await getDb();
  const ids = [...new Set(categoryIds)];
  if (ids.length) {
    const rows = await db.prepare(
      `SELECT id FROM community_categories WHERE community_id = ? AND kind = 'quest'
        AND id IN (${ids.map(() => "?").join(",")})`,
    ).bind(COMMUNITY_ID, ...ids).all<{ id: string }>();
    if ((rows.results ?? []).length !== ids.length) throw new Error("Topic not found");
  }
  await db.prepare(
    "DELETE FROM community_category_assignments WHERE community_id = ? AND target_kind = 'quest' AND target_id = ?",
  ).bind(COMMUNITY_ID, questId).run();
  for (const categoryId of ids)
    await db.prepare(
      "INSERT OR IGNORE INTO community_category_assignments (community_id, category_id, target_kind, target_id) VALUES (?, ?, 'quest', ?)",
    ).bind(COMMUNITY_ID, categoryId, questId).run();
}

/** Member quest row: related course title derived in the same
 *  select (published only — a draft course title never leaks). */
export type MemberQuest = QuestRow & { related_course_title: string | null };
export type QuestStatusFilter = "all" | "todo" | "pending" | "approved" | "rejected";
const QUEST_STATUS_FILTERS: QuestStatusFilter[] = ["all", "todo", "pending", "approved", "rejected"];
export function normalizeQuestStatusFilter(raw: string | null | undefined): QuestStatusFilter {
  return QUEST_STATUS_FILTERS.includes(raw as QuestStatusFilter)
    ? raw as QuestStatusFilter : "all";
}

/** Member quests, cursor-paged (pagination phase 2): stable
 *  curated keyset, exact total, one extra row fetched so
 *  hasMore/nextCursor are honest. A broken cursor = first page.
 *  Phase H1: topic filter (one taxonomy, kind='quest') + my-status
 *  filter; both narrow count and rows identically. */
export async function listQuestsPage(
  userId: string | null, cursor?: string | null, limit = 20,
  opts: { topicSlug?: string | null; status?: string | null } = {},
): Promise<{ quests: MemberQuest[]; total: number; hasMore: boolean; nextCursor: string | null }> {
  const db = await getDb();
  const size = clampLimit(limit, { default: 20, max: 100 });
  const frag = questCursorAfter(decodeCursor(cursor));
  const uid = userId ?? "";
  const status = normalizeQuestStatusFilter(opts.status);
  const filters: string[] = [];
  const filterBinds: unknown[] = [];
  if (opts.topicSlug) {
    filters.push(`EXISTS (SELECT 1 FROM community_category_assignments a
       JOIN community_categories cat ON cat.id = a.category_id AND cat.kind = 'quest'
      WHERE a.community_id = q.community_id AND a.target_kind = 'quest'
        AND a.target_id = q.id AND cat.slug = ?)`);
    filterBinds.push(opts.topicSlug);
  }
  if (status !== "all") {
    const latest = `(SELECT s.status FROM community_quest_submissions s
        WHERE s.quest_id = q.id AND s.user_id = ? ORDER BY s.created_at DESC LIMIT 1)`;
    filters.push(status === "todo" ? `${latest} IS NULL` : `${latest} = ?`);
    filterBinds.push(uid, ...(status === "todo" ? [] : [status]));
  }
  const filterSql = filters.length ? ` AND ${filters.join(" AND ")}` : "";
  const [countRow, rows] = await Promise.all([
    db.prepare(
      `SELECT COUNT(*) AS n FROM community_quests q
        WHERE q.community_id = ? AND q.status = 'published'${filterSql}`,
    ).bind(COMMUNITY_ID, ...filterBinds).first<{ n: number }>(),
    db.prepare(
      `${QUEST_SELECT} WHERE q.community_id = ? AND q.status = 'published'${filterSql}
       ${frag.sql ? `AND ${frag.sql}` : ""}
       ORDER BY ${QUEST_ORDER} LIMIT ?`,
    ).bind(uid, uid, uid, uid, uid, uid, COMMUNITY_ID, ...filterBinds, ...frag.binds, size + 1)
      .all<MemberQuest>(),
  ]);
  const fetched = rows.results ?? [];
  const hasMore = fetched.length > size;
  const quests = await attachQuestTopics(hasMore ? fetched.slice(0, size) : fetched);
  const last = quests[quests.length - 1];
  return {
    quests,
    total: countRow?.n ?? 0,
    hasMore,
    nextCursor: hasMore && last
      ? encodeCursor({ s: last.sort_order ?? 0, t: last.created_at, id: last.id }) : null,
  };
}

/** Quest topics that actually label a published quest. */
export async function listQuestTopics(): Promise<(TopicRef & { quest_count: number })[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT cat.id, cat.slug, cat.label, COUNT(DISTINCT q.id) AS quest_count
       FROM community_categories cat
       JOIN community_category_assignments a
         ON a.category_id = cat.id AND a.target_kind = 'quest'
       JOIN community_quests q ON q.id = a.target_id AND q.status = 'published'
      WHERE cat.community_id = ? AND cat.kind = 'quest'
      GROUP BY cat.id, cat.slug, cat.label, cat.sort_order
      ORDER BY cat.sort_order, cat.label, cat.id`,
  ).bind(COMMUNITY_ID).all<TopicRef & { quest_count: number }>();
  return rows.results ?? [];
}

/** Array shape kept for the MCP list_quests caller: first 100
 *  published quests, same ordering. The member Quests page pages
 *  with listQuestsPage instead, so quest 101+ stays reachable. */
export async function listQuests(userId: string | null): Promise<QuestRow[]> {
  return (await listQuestsPage(userId, null, 100)).quests;
}

/** Manage quests, honestly paged (pagination phase 1). */
export async function listQuestsAdmin(page = 1, perPage = 25): Promise<{
  quests: QuestRow[]; total: number; page: number; pages: number;
}> {
  const db = await getDb();
  const size = clampLimit(perPage, { default: 25, max: 100 });
  const countRow = await db.prepare(
    "SELECT COUNT(*) AS n FROM community_quests WHERE community_id = ?",
  ).bind(COMMUNITY_ID).first<{ n: number }>();
  const meta = pageMeta(countRow?.n ?? 0, page, size);
  const rows = await db.prepare(
    `${QUEST_SELECT} WHERE q.community_id = ?
      ORDER BY ${QUEST_ORDER} LIMIT ? OFFSET ?`,
  ).bind("", "", "", "", "", "", COMMUNITY_ID, meta.perPage, meta.offset).all<QuestRow>();
  return { quests: await attachQuestTopics(rows.results ?? []), total: meta.total,
    page: meta.page, pages: meta.pages };
}

export async function getQuestAdmin(id: string): Promise<QuestRow | null> {
  const db = await getDb();
  const row = await db.prepare(`${QUEST_SELECT} WHERE q.community_id = ? AND q.id = ?`)
    .bind("", "", "", "", "", "", COMMUNITY_ID, id).first<QuestRow>();
  return row ? (await attachQuestTopics([row]))[0] : null;
}

/** Quest review queue, honestly paged (pagination phase 1): exact
 *  total, FIFO stable (created_at, id). Callers that only need the
 *  first page keep the array shape via listSubmissions below. */
export async function listSubmissionsPage(
  status = "pending", page = 1, perPage = 25,
): Promise<{ submissions: (SubmissionRow & { mention_names: Record<string, string | null> })[];
  total: number; page: number; pages: number }> {
  const db = await getDb();
  const size = clampLimit(perPage, { default: 25, max: 100 });
  const countRow = await db.prepare(
    `SELECT COUNT(*) AS n FROM community_quest_submissions s
      WHERE s.community_id = ? AND (? = 'all' OR s.status = ?)`,
  ).bind(COMMUNITY_ID, status, status).first<{ n: number }>();
  const meta = pageMeta(countRow?.n ?? 0, page, size);
  const rows = await db.prepare(
    `SELECT s.id, s.quest_id, q.title AS quest_title,
            COALESCE(s.points_snapshot, q.points) AS quest_points,
            s.user_id, COALESCE(pr.display_name, '') AS display_name,
            s.body, s.body_pt, s.link_url, s.status, s.review_note, s.created_at, s.reviewed_at
     FROM community_quest_submissions s
     JOIN community_quests q ON q.id = s.quest_id
     LEFT JOIN community_profiles pr ON pr.user_id = s.user_id
     WHERE s.community_id = ? AND (? = 'all' OR s.status = ?)
     ORDER BY s.created_at ASC, s.id ASC LIMIT ? OFFSET ?`,
  ).bind(COMMUNITY_ID, status, status, meta.perPage, meta.offset).all<SubmissionRow>();
  const subs = rows.results ?? [];
  const names = await mentionNamesRecord(subs.map((s) => s.body_pt)).catch(() => ({}));
  return { submissions: subs.map((s) => ({ ...s, mention_names: names })),
    total: meta.total, page: meta.page, pages: meta.pages };
}

export async function listSubmissions(status = "pending"):
  Promise<(SubmissionRow & { mention_names: Record<string, string | null> })[]> {
  return (await listSubmissionsPage(status, 1, 100)).submissions;
}

function checkedQuest(input: QuestInput) {
  if (!input.title) throw new Error("Title is required");
  return {
    title: input.title,
    ...(() => { const rich = normalizeRichBody(input.description ?? "", input.description_pt, "admin");
      return { description: rich.body, description_pt: rich.body_pt }; })(),
    points: input.points ?? 10,
    gate_tier: input.gate_tier ?? "member",
    gate_level: input.gate_level ?? 0,
    status: input.status ?? "draft",
    bloom: normalizeBloom(input.bloom),
  };
}

async function checkedRelatedCourse(id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const db = await getDb();
  const row = await db.prepare(
    "SELECT id FROM community_courses WHERE id = ? AND community_id = ?",
  ).bind(id, COMMUNITY_ID).first<{ id: string }>();
  if (!row) throw new Error("Course not found");
  return id;
}

export async function createQuest(input: QuestInput): Promise<{ id: string }> {
  const v = checkedQuest(input);
  const db = await getDb();
  const id = crypto.randomUUID();
  const related = await checkedRelatedCourse(input.related_course_id);
  await db.prepare(
    `INSERT INTO community_quests (id, community_id, title, description, description_pt, points, gate_tier, gate_level, status, created_at, updated_at, sort_order, related_course_id, bloom)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       COALESCE(?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM community_quests WHERE community_id = ?)), ?, ?)`,
  ).bind(id, COMMUNITY_ID, v.title, v.description, v.description_pt, v.points, v.gate_tier, v.gate_level, v.status, now(), now(),
    input.sort_order ?? null, COMMUNITY_ID, related, v.bloom).run();
  await setQuestTopics(id, input.category_ids);
  return { id };
}

export async function updateQuest(id: string, input: QuestInput): Promise<{ id: string }> {
  const v = checkedQuest(input);
  const db = await getDb();
  // Taxonomy fields: undefined keeps, explicit null clears — a form
  // that does not know them yet never wipes owner data by saving.
  const related = input.related_course_id === undefined
    ? undefined : await checkedRelatedCourse(input.related_course_id);
  await db.prepare(
    `UPDATE community_quests SET title = ?, description = ?, description_pt = ?, points = ?,
       gate_tier = ?, gate_level = ?, status = ?, updated_at = ?,
       sort_order = COALESCE(?, sort_order),
       related_course_id = CASE WHEN ? THEN ? ELSE related_course_id END,
       bloom = CASE WHEN ? THEN ? ELSE bloom END
     WHERE id = ? AND community_id = ?`,
  ).bind(v.title, v.description, v.description_pt, v.points, v.gate_tier, v.gate_level, v.status, now(),
    input.sort_order ?? null,
    related === undefined ? 0 : 1, related ?? null,
    input.bloom === undefined ? 0 : 1, v.bloom,
    id, COMMUNITY_ID).run();
  await setQuestTopics(id, input.category_ids);
  return { id };
}

export async function deleteQuest(id: string): Promise<{ id: string; deleted: true }> {
  const db = await getDb();
  await db.prepare("DELETE FROM community_quest_submissions WHERE quest_id = ?").bind(id).run();
  await db.prepare(
    "DELETE FROM community_category_assignments WHERE target_kind = 'quest' AND target_id = ?",
  ).bind(id).run();
  await db.prepare("DELETE FROM community_quests WHERE id = ? AND community_id = ?")
    .bind(id, COMMUNITY_ID).run();
  return { id, deleted: true };
}

/** Member submits work for mentor review. One live submission per quest:
 *  a pending one is replaced, an approved one locks the quest. */
export async function submitQuest(
  user: { id: string; role: number }, questId: string, body: string, linkUrl: string, body_pt?: string,
): Promise<{ id: string; status: string }> {
  await assertActiveMember(user);
  await assertPlanCanWrite(user.id, user.role);
  if (!body.trim() && !linkUrl.trim()) throw new Error("Write your submission or add a link");
  const rich = normalizeRichBody(body, body_pt, "member"); body = rich.body;
  if (body.length > 5000 || linkUrl.length > 500) throw new Error("Submission is too long");
  if (linkUrl && !isSafeUrl(linkUrl, { httpsOnly: true })) throw new Error("Link must start with https://");
  const db = await getDb();
  const quest = await db.prepare(
    "SELECT title, gate_tier, gate_level, status, points FROM community_quests WHERE id = ? AND community_id = ?",
  ).bind(questId, COMMUNITY_ID).first<{ title: string; gate_tier: string | null; gate_level: number; status: string; points: number }>();
  if (!quest || quest.status !== "published") throw new Error("Quest not found");
  if (!canRoleNumber(user.role, "gate.view")) {
    const ctx = await gateContext(user.id);
    const result = resolveEffectiveGate(gateForResource(quest),
      { loggedIn: true, activeMember: ctx.activeMember, tier: ctx.tier, level: ctx.level,
        override: ctx.overrides.has(`quest:${questId}`) });
    if (!result.allowed) throw new Error("This quest is for a higher tier");
  }
  const existing = await db.prepare(
    `SELECT id, status FROM community_quest_submissions
     WHERE quest_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1`,
  ).bind(questId, user.id).first<{ id: string; status: string }>();
  if (existing?.status === "approved") throw new Error("Quest already approved — points earned");
  if (existing?.status === "pending") {
    // P1-9: updating a pending submission re-snapshots the points on
    // offer, so the member always knows what approval will award.
    await db.prepare(
      "UPDATE community_quest_submissions SET body = ?, body_pt = ?, link_url = ?, points_snapshot = ?, created_at = ? WHERE id = ? AND status = 'pending'",
    ).bind(body.trim(), rich.body_pt, linkUrl.trim(), quest.points, now(), existing.id).run();
    return { id: existing.id, status: "pending" };
  }
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO community_quest_submissions
       (id, community_id, quest_id, user_id, body, body_pt, link_url, status, points_snapshot, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
  ).bind(id, COMMUNITY_ID, questId, user.id, body.trim(), rich.body_pt, linkUrl.trim(), quest.points, now()).run();
  // Team bell + summary-lane email (deduped per submission).
  const profile = await db.prepare(
    "SELECT display_name FROM community_profiles WHERE user_id = ?",
  ).bind(user.id).first<{ display_name: string }>().catch(() => null);
  const memberName = profile?.display_name ?? "";
  const questTitle = quest.title.replace(/https?:\/\/\S+/g, "").trim() || "Untitled quest";
  const excerpt = bodyExcerpt(body, rich.body_pt, 180)
    .replace(/https?:\/\/\S+/g, "[link]");
  const submissionBody = `${memberName || "A member"} submitted work for the quest "${questTitle}" (${quest.points} points on approval).${excerpt ? `\n\n"${excerpt}"` : ""}${linkUrl.trim() ? "\n\nThe submission includes a link." : ""}\n\nReview it in Manage or the Quests tab.`;
  await notifyEvent({
    kind: "team", actorId: user.id, audience: "team", excludeUserId: user.id,
    // Fragment: bell UI/summary prefixes the actor name.
    text: `submitted work for "${questTitle}" (${quest.points} points) — quest submission waiting for review${excerpt ? `: "${excerpt}"` : ""}`,
    href: `${COMMUNITY_PATH}/quests`,
    email: {
      subject: `Quest submission to review: "${questTitle}" by ${memberName || "a member"}`,
      body: submissionBody,
      ctaLabel: "Review submissions", ctaPath: `${COMMUNITY_PATH}/quests`,
    },
    emailKind: "quest_submission",
    dedupeKey: `quest-submission:${id}`,
  }).catch(() => {});
  return { id, status: "pending" };
}

/** Member withdraws their own pending submission (P1-9): one atomic
 *  DELETE guarded by owner + pending, so a submission under review or
 *  already decided can never vanish. Resubmitting afterwards is fresh. */
export async function withdrawQuest(
  user: { id: string; role: number }, submissionId: string,
): Promise<{ id: string; withdrawn: true }> {
  await assertActiveMember(user);
  const db = await getDb();
  const res = await db.prepare(
    "DELETE FROM community_quest_submissions WHERE id = ? AND user_id = ? AND community_id = ? AND status = 'pending'",
  ).bind(submissionId, user.id, COMMUNITY_ID).run() as { meta?: { changes?: number } };
  if (!res.meta?.changes) throw new Error("Only a pending submission can be withdrawn");
  return { id: submissionId, withdrawn: true };
}

/** Mentor review: approve grants points exactly once (dedupe per quest+user). */
export async function reviewSubmission(
  reviewerId: string, submissionId: string,
  decision: "approved" | "rejected", note: string,
): Promise<{ id: string; status: string }> {
  const db = await getDb();
  const sub = await db.prepare(
    `SELECT s.quest_id, s.user_id, s.status, q.title AS quest_title,
            COALESCE(s.points_snapshot, q.points) AS points
       FROM community_quest_submissions s
     JOIN community_quests q ON q.id = s.quest_id WHERE s.id = ? AND s.community_id = ?`,
  ).bind(submissionId, COMMUNITY_ID)
    .first<{ quest_id: string; user_id: string; status: string; quest_title: string; points: number }>();
  if (!sub) throw new Error("Submission not found");
  // Stage 7: nobody reviews their own submission — a staff/mentor
  // member must not approve themself and mint quest points. Checked
  // here, the one door both review routes (Manage + feed API) call,
  // before the atomic claim so no status/points/email move.
  if (reviewerId && reviewerId === sub.user_id)
    throw new Error("You cannot review your own quest submission; ask another mentor.");
  if (sub.status !== "pending") throw new Error("Submission already reviewed");
  // P1-9 atomic claim: the pending guard lives in the UPDATE, so two
  // mentors deciding at once cannot both win — the loser gets a clear
  // error and no points move. Award uses the submission-time snapshot.
  const claim = await db.prepare(
    `UPDATE community_quest_submissions
     SET status = ?, review_note = ?, reviewed_at = ?, reviewed_by = ?
     WHERE id = ? AND status = 'pending'`,
  ).bind(decision, note, now(), reviewerId, submissionId).run() as { meta?: { changes?: number } };
  if (!claim.meta?.changes) throw new Error("Submission already reviewed");
  if (decision === "approved")
    await awardPoints(sub.user_id, "quest", sub.points, `quest:${sub.quest_id}:${sub.user_id}`);
  const reviewer = reviewerId ? await db.prepare(
    "SELECT display_name FROM community_profiles WHERE user_id = ?",
  ).bind(reviewerId).first<{ display_name: string }>().catch(() => null) : null;
  const mentorName = reviewer?.display_name?.trim();
  const questTitle = (sub.quest_title ?? "").replace(/https?:\/\/\S+/g, "").trim() || "your quest";
  const noteLine = note.trim()
    ? `\n\n${mentorName ? `${mentorName}'s note` : "Mentor note"}: "${note.trim()}"`
    : "";
  const decisionBody = decision === "approved"
    ? `Your submission for "${questTitle}" was approved${mentorName ? ` by ${mentorName}` : ""}. ${sub.points} ${sub.points === 1 ? "point was" : "points were"} added to your total.${noteLine}`
    : `Your submission for "${questTitle}" was sent back for revision${mentorName ? ` by ${mentorName}` : ""}. No points were added yet — update your submission in Quests and send it again.${noteLine || "\n\nNo mentor note was left with this decision."}`;
  await notifyEvent({
    kind: "quest_review", actorId: reviewerId,
    recipients: [{ user_id: sub.user_id, email: await emailForUser(sub.user_id).catch(() => "") }],
    // Fragment when the mentor is named (bell UI/summary prefixes
    // the actor name); "A mentor" fallback only when unnamed.
    text: decision === "approved"
      ? `${mentorName ? "" : "A mentor "}approved your quest "${questTitle}" (+${sub.points} pts)${note.trim() ? `: "${note.trim()}"` : ""}`
      : `${mentorName ? "" : "A mentor "}sent your quest "${questTitle}" back for revision${note.trim() ? `: "${note.trim()}"` : ""}`,
    href: `${COMMUNITY_PATH}/quests`,
    email: {
      subject: decision === "approved"
        ? `Quest approved: "${questTitle}" (+${sub.points} pts)`
        : `Quest sent back for revision: "${questTitle}"`,
      body: decisionBody,
      ctaLabel: "Open Quests", ctaPath: `${COMMUNITY_PATH}/quests`,
    },
    emailKind: "quest_decision",
    dedupeKey: `quest-decision:${submissionId}`,
  }).catch(() => {});
  return { id: submissionId, status: decision };
}

/** % of active members at each level 1-9 (Skool ladder). Kontrak B:
 *  bucketed in SQL by the owner's level thresholds (one row per
 *  level) instead of reading every member's points into JS;
 *  shared-cached 300s, purged by updateCommunity on config save. */
export async function levelDistribution(
  dbOverride?: Awaited<ReturnType<typeof getDb>>,
): Promise<number[]> {
  const load = async () => {
    const db = dbOverride ?? (await getDb());
    const thresholds = (await getLevelConfig(dbOverride)).thresholds;
    const bucket = thresholds.map((t, i) =>
      i === 0 ? `WHEN points_total < ${thresholds[1]} THEN 1`
        : i === thresholds.length - 1 ? `ELSE ${i + 1}`
        : `WHEN points_total < ${thresholds[i + 1]} THEN ${i + 1}`,
    ).join(" ");
    const rows = await db.prepare(
      `SELECT (CASE ${bucket} END) AS level, COUNT(*) AS n
         FROM community_memberships
        WHERE community_id = ? AND status = 'active'
        GROUP BY level`,
    ).bind(COMMUNITY_ID).all<{ level: number; n: number }>();
    const counts = Array(9).fill(0) as number[];
    let total = 0;
    for (const r of rows.results ?? []) {
      counts[r.level - 1] = r.n;
      total += r.n;
    }
    return counts.map((c) => (total ? Math.round((c / total) * 1000) / 10 : 0));
  };
  return dbOverride ? load() : sharedCached("level-distribution", load);
}

/** Viewer level + XP from the points_total aggregate (same source the
 *  gate context trusts). Non-members read as Level 1, 0 points. */
export async function memberLevel(userId: string | null) {
  const levelConfig = await getLevelConfig();
  if (!userId) return levelProgress(0, levelConfig);
  const db = await getDb();
  const row = await db.prepare(
    "SELECT points_total FROM community_memberships WHERE community_id = ? AND user_id = ? AND status = 'active'",
  ).bind(COMMUNITY_ID, userId).first<{ points_total: number }>();
  return levelProgress(row?.points_total ?? 0, levelConfig);
}

/** What each level unlocks: published content whose gate opens at that
 *  level. Modules/lessons count only custom gates (inherited ones open
 *  with their course, already counted there). */
export async function levelUnlocks(): Promise<Record<number, string[]>> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT gate_level, 'course' AS kind, COUNT(*) AS n FROM community_courses
       WHERE community_id = ? AND status = 'published' AND gate_level > 1 GROUP BY gate_level
     UNION ALL
     SELECT m.gate_level, 'module', COUNT(*) FROM community_modules m
       JOIN community_courses c ON c.id = m.course_id AND c.status = 'published'
       WHERE m.community_id = ? AND m.gate_mode = 'custom' AND m.gate_level > 1 GROUP BY m.gate_level
     UNION ALL
     SELECT l.gate_level, 'lesson', COUNT(*) FROM community_lessons l
       JOIN community_courses c ON c.id = l.course_id AND c.status = 'published'
       WHERE l.community_id = ? AND l.gate_mode = 'custom' AND l.gate_level > 1 GROUP BY l.gate_level
     UNION ALL
     SELECT gate_level, 'quest', COUNT(*) FROM community_quests
       WHERE community_id = ? AND status = 'published' AND gate_level > 1 GROUP BY gate_level
     UNION ALL
     SELECT gate_level, 'event', COUNT(*) FROM community_events
       WHERE community_id = ? AND status = 'published' AND gate_level > 1 GROUP BY gate_level`,
  ).bind(COMMUNITY_ID, COMMUNITY_ID, COMMUNITY_ID, COMMUNITY_ID, COMMUNITY_ID).all<UnlockRow>();
  return summarizeUnlocks(rows.results ?? []);
}

/** One directory member by user id (MCP get_member_profile). Same fields
 *  as listDirectory rows; never includes email. */
export async function directoryMember(userId: string): Promise<DirectoryMember | null> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT m.user_id, COALESCE(pr.display_name, '') AS display_name,
            COALESCE(pr.avatar_url, '') AS avatar_url,
            COALESCE(pr.bio, '') AS bio, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier, m.joined_at,
            m.points_total AS points,
            (m.user_id = ${OWNER}) AS is_owner,
            m.post_count AS post_count,
            m.comment_count AS comment_count,
            (SELECT COUNT(*) FROM community_progress pg WHERE pg.user_id = m.user_id) AS lessons_done
     FROM community_memberships m
     LEFT JOIN community_profiles pr ON pr.user_id = m.user_id
     WHERE m.community_id = ? AND m.status = 'active' AND m.user_id = ?`,
  ).bind(COMMUNITY_ID, userId).first<DirectoryMember>();
  if (row) row.live_role = (await liveAdminRoles(db)).get(userId) ?? 0;
  return row;
}

/** Own-profile activity counts: published posts + comments. */
export async function memberActivityCounts(userId: string) {
  const db = await getDb();
  const [posts, comments] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM community_posts WHERE community_id = ? AND author_id = ? AND deleted_at IS NULL")
      .bind(COMMUNITY_ID, userId).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM community_comments WHERE community_id = ? AND author_id = ? AND status = 'published' AND deleted_at IS NULL")
      .bind(COMMUNITY_ID, userId).first<{ n: number }>(),
  ]);
  return { posts: posts?.n ?? 0, comments: comments?.n ?? 0 };
}
