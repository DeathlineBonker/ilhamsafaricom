// Gamification (Slice 7): points, levels, directory, leaderboard, quests.
// Points sources: like received (+1, Skool), lesson done (+2), quest
// approved by a human mentor (+quest.points, the differentiation).
// Every award is deduped by dedupe_key; un-like/un-done removes the event.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { canRoleNumber } from "./capability";
import { liveStaffRoles } from "./identity";
import { effectiveTierSql, ownerUserIdSql } from "./schema";
import { normalizeRichBody } from "./portable";
import {
  gateForResource,
  isSafeUrl,
  levelForPoints,
  resolveGate,
  levelProgress,
  summarizeUnlocks,
  type DirectoryMember,
  type LeaderboardRow,
  type QuestInput,
  type QuestRow,
  type SubmissionRow,
  type UnlockRow,
} from "./rules";
// levelForPoints (rules.ts, pure) is the single level source; re-exported
// here so gamification surfaces import level math from one door.
export { levelForPoints, levelProgress, levelTitle, pointsToNextLevel } from "./rules";
import { assertActiveMember, currentOwnerId, getDb } from "./store";
import { assertPlanCanWrite, gateContext } from "./tiers";
import { notify } from "./notifications";
import { sharedCached } from "./shared-cache";
import { LEVEL_THRESHOLDS } from "./rules";
import { mentionNamesRecord } from "./member-mentions";

const now = () => new Date().toISOString();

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
    const oldLevel = levelForPoints(before?.points_total ?? 0);
    const newLevel = levelForPoints((before?.points_total ?? 0) + points);
    if (newLevel > oldLevel) {
      await notify(userId, "system", "level_up",
        `You reached Level ${newLevel}. Level-gated content is now open.`, `${COMMUNITY_PATH}/leaderboard`).catch(() => {});
      void import("./email").then((m) => m.notifyLevelUp(userId, newLevel)).catch(() => {});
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

export type DirectoryFilter = "members" | "admins";

/** Live admin roster (Kontrak D): personId -> live role, plus the
 *  explicit owner. The staff_role mirror never decides who counts
 *  as admin; returned rows carry the live role as their label. */
async function liveAdminRoles(db: Awaited<ReturnType<typeof getDb>>) {
  const roles = await liveStaffRoles(db).catch(() => new Map<string, number>());
  const ownerId = await currentOwnerId(db).catch(() => null);
  if (ownerId && !roles.has(ownerId)) roles.set(ownerId, 0);
  return roles;
}

export async function directoryCounts(): Promise<{ members: number; admins: number }> {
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
  return { members: row?.members ?? 0, admins };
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
  const size = Math.min(100, Math.max(1, perPage));
  // Admins filter + label by LIVE role (Kontrak D), not the mirror.
  const roles = await liveAdminRoles(db);
  const adminIds = [...roles.keys()];
  const adminClause = filter === "admins"
    ? (adminIds.length
      ? `AND m.user_id IN (${adminIds.map(() => "?").join(",")})`
      : "AND 1 = 0")
    : "";
  const where = `m.community_id = ? AND m.status = 'active'
       ${adminClause}
       AND (? = '' OR COALESCE(pr.display_name, '') LIKE ?)`;
  const binds = [COMMUNITY_ID, ...(filter === "admins" ? adminIds : []), search, like];
  // hasMore instead of exact COUNT: fetch size+1 below. total/pages are
  // lower bounds; directoryCounts() carries the exact pill numbers.
  const current = Math.max(1, page);
  const rows = await db.prepare(
    `SELECT page.user_id, page.display_name, page.avatar_url, page.bio, page.tier, page.joined_at,
            page.points, page.is_owner, page.staff_role,
            page.post_count AS post_count,
            page.comment_count AS comment_count,
            (SELECT COUNT(*) FROM community_progress pg WHERE pg.user_id = page.user_id) AS lessons_done
     FROM (
       SELECT m.user_id, COALESCE(pr.display_name, '') AS display_name,
              COALESCE(pr.avatar_url, '') AS avatar_url,
              COALESCE(pr.bio, '') AS bio, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier, m.joined_at,
              m.points_total AS points, m.post_count, m.comment_count,
              (m.user_id = ${OWNER}) AS is_owner, m.staff_role
       FROM community_memberships m
       LEFT JOIN community_profiles pr ON pr.user_id = m.user_id
       WHERE ${where}
       ORDER BY points DESC, m.joined_at ASC LIMIT ? OFFSET ?
     ) page`,
  ).bind(...binds, size + 1, (current - 1) * size).all<DirectoryMember>();
  const all = rows.results ?? [];
  // Label from live role; a stale mirror must not badge a member.
  for (const m of all) m.staff_role = roles.get(m.user_id) ?? 0;
  const hasMore = all.length > size;
  const members = hasMore ? all.slice(0, size) : all;
  const total = (current - 1) * size + members.length + (hasMore ? 1 : 0);
  return { members, total, page: current, pages: current + (hasMore ? 1 : 0), hasMore };
}

export type LeaderboardPeriod = "7d" | "30d" | "all";
// Rail + leaderboard page render the same boards for every viewer:
// shared cache TTL 300s (Kontrak B) with single-flight, replacing
// the per-isolate 60s map every isolate re-warmed from D1.
export async function leaderboard(period: LeaderboardPeriod, limit = 50): Promise<LeaderboardRow[]> {
  return sharedCached(`board:${period}:${limit}`,
    () => loadLeaderboard(period, limit));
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
       ORDER BY m.points_total DESC, m.joined_at ASC LIMIT ?`,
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
     ORDER BY points DESC, total_points DESC, m.joined_at ASC LIMIT ?`,
  ).bind(COMMUNITY_ID, since, COMMUNITY_ID, limit).all<LeaderboardRow>();
  return rows.results ?? [];
}

// ---------- Quests ----------

const QUEST_SELECT = `SELECT q.id, q.title, q.description, q.description_pt, q.points, q.gate_tier, q.gate_level,
  q.status, q.created_at,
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

export async function listQuests(userId: string | null): Promise<QuestRow[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `${QUEST_SELECT} WHERE q.community_id = ? AND q.status = 'published'
     ORDER BY q.created_at DESC LIMIT 100`,
  ).bind(userId ?? "", userId ?? "", userId ?? "", userId ?? "", userId ?? "", userId ?? "", COMMUNITY_ID).all<QuestRow>();
  return rows.results ?? [];
}

export async function listQuestsAdmin(): Promise<QuestRow[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `${QUEST_SELECT} WHERE q.community_id = ? ORDER BY q.created_at DESC LIMIT 200`,
  ).bind("", "", "", "", "", "", COMMUNITY_ID).all<QuestRow>();
  return rows.results ?? [];
}

export async function listSubmissions(status = "pending"):
  Promise<(SubmissionRow & { mention_names: Record<string, string | null> })[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT s.id, s.quest_id, q.title AS quest_title,
            COALESCE(s.points_snapshot, q.points) AS quest_points,
            s.user_id, COALESCE(pr.display_name, '') AS display_name,
            s.body, s.body_pt, s.link_url, s.status, s.review_note, s.created_at, s.reviewed_at
     FROM community_quest_submissions s
     JOIN community_quests q ON q.id = s.quest_id
     LEFT JOIN community_profiles pr ON pr.user_id = s.user_id
     WHERE s.community_id = ? AND (? = 'all' OR s.status = ?)
     ORDER BY s.created_at ASC LIMIT 200`,
  ).bind(COMMUNITY_ID, status, status).all<SubmissionRow>();
  const subs = rows.results ?? [];
  const names = await mentionNamesRecord(subs.map((s) => s.body_pt)).catch(() => ({}));
  return subs.map((s) => ({ ...s, mention_names: names }));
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
  };
}

export async function createQuest(input: QuestInput): Promise<{ id: string }> {
  const v = checkedQuest(input);
  const db = await getDb();
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO community_quests (id, community_id, title, description, description_pt, points, gate_tier, gate_level, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, COMMUNITY_ID, v.title, v.description, v.description_pt, v.points, v.gate_tier, v.gate_level, v.status, now(), now()).run();
  return { id };
}

export async function updateQuest(id: string, input: QuestInput): Promise<{ id: string }> {
  const v = checkedQuest(input);
  const db = await getDb();
  await db.prepare(
    `UPDATE community_quests SET title = ?, description = ?, description_pt = ?, points = ?,
       gate_tier = ?, gate_level = ?, status = ?, updated_at = ?
     WHERE id = ? AND community_id = ?`,
  ).bind(v.title, v.description, v.description_pt, v.points, v.gate_tier, v.gate_level, v.status, now(), id, COMMUNITY_ID).run();
  return { id };
}

export async function deleteQuest(id: string): Promise<{ id: string; deleted: true }> {
  const db = await getDb();
  await db.prepare("DELETE FROM community_quest_submissions WHERE quest_id = ?").bind(id).run();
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
    const gate = gateForResource(quest);
    const result = resolveGate(
      [{ gate_tier: gate.tier, gate_level: gate.level, gate_mode: "custom" }],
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
  // Phase 2: mentor/admin alert (queued email, deduped per submission).
  const profile = await db.prepare(
    "SELECT display_name FROM community_profiles WHERE user_id = ?",
  ).bind(user.id).first<{ display_name: string }>().catch(() => null);
  void import("./email").then((m) => m.notifyQuestSubmission({
    submissionId: id, questTitle: quest.title,
    memberName: profile?.display_name ?? "", submitterId: user.id,
  })).catch(() => {});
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
    `SELECT s.quest_id, s.user_id, s.status,
            COALESCE(s.points_snapshot, q.points) AS points
       FROM community_quest_submissions s
     JOIN community_quests q ON q.id = s.quest_id WHERE s.id = ? AND s.community_id = ?`,
  ).bind(submissionId, COMMUNITY_ID)
    .first<{ quest_id: string; user_id: string; status: string; points: number }>();
  if (!sub) throw new Error("Submission not found");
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
  { const { notifyQuestDecision } = await import("./email");
    const { getDb: _db } = await import("./store");
    const m = await (await _db()).prepare("SELECT email FROM community_memberships WHERE user_id=? AND community_id=?").bind(sub.user_id, COMMUNITY_ID).first<{email:string}>().catch(()=>null);
    if (m?.email) void notifyQuestDecision({ userId: sub.user_id, email: m.email, approved: decision==="approved", points: sub.points, submissionId }).catch(()=>0); }
  await notify(sub.user_id, reviewerId, "quest_review",
    decision === "approved" ? `quest approved (+${sub.points} pts)` : "quest sent back for revision",
    `${COMMUNITY_PATH}/quests`);
  return { id: submissionId, status: decision };
}

/** Total points for one member (self card, even outside top 10). */
export async function memberPoints(userId: string): Promise<number> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT points_total AS points FROM community_memberships
     WHERE user_id = ? AND community_id = ?`,
  ).bind(userId, COMMUNITY_ID).first<{ points: number }>();
  return row?.points ?? 0;
}

/** % of active members at each level 1-9 (Skool ladder). Kontrak B:
 *  bucketed in SQL by LEVEL_THRESHOLDS (one row per level) instead
 *  of reading every member's points into JS; shared-cached 300s. */
export async function levelDistribution(
  dbOverride?: Awaited<ReturnType<typeof getDb>>,
): Promise<number[]> {
  const load = async () => {
    const db = dbOverride ?? (await getDb());
    const bucket = LEVEL_THRESHOLDS.map((t, i) =>
      i === 0 ? `WHEN points_total < ${LEVEL_THRESHOLDS[1]} THEN 1`
        : i === LEVEL_THRESHOLDS.length - 1 ? `ELSE ${i + 1}`
        : `WHEN points_total < ${LEVEL_THRESHOLDS[i + 1]} THEN ${i + 1}`,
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
  if (!userId) return levelProgress(0);
  const db = await getDb();
  const row = await db.prepare(
    "SELECT points_total FROM community_memberships WHERE community_id = ? AND user_id = ? AND status = 'active'",
  ).bind(COMMUNITY_ID, userId).first<{ points_total: number }>();
  return levelProgress(row?.points_total ?? 0);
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
            (m.user_id = ${OWNER}) AS is_owner, m.staff_role,
            m.post_count AS post_count,
            m.comment_count AS comment_count,
            (SELECT COUNT(*) FROM community_progress pg WHERE pg.user_id = m.user_id) AS lessons_done
     FROM community_memberships m
     LEFT JOIN community_profiles pr ON pr.user_id = m.user_id
     WHERE m.community_id = ? AND m.status = 'active' AND m.user_id = ?`,
  ).bind(COMMUNITY_ID, userId).first<DirectoryMember>();
  if (row) row.staff_role = (await liveAdminRoles(db)).get(userId) ?? 0;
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
