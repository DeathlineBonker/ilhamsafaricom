// Classroom data door (Slice 5).
import { COMMUNITY_ID } from "./constants";
import {
  clampLimit, cursorAfterAsc, decodeCursor, encodeCursor, pageMeta,
  type PageResult,
} from "../../../src/lib/pagination";
import { canRoleNumber } from "./capability";
import {
  effectiveTeaserMode, gateForResource, gateLabel, isSafeUrl, normalizeBloom, normalizeGateInput,
  normalizeTeaserMode,
  normalizeGateTierAlias, postGate, standardGateSqlClause,
  resolveEffectiveGate, resolveGate,
  type CourseRow, type GateSetInput, type GateTarget, type LessonRow, type ModuleRow,
  type BloomLevel, type NormalizedGate, type TeaserMode, type TopicRef,
} from "./rules";
import { assertActiveMember, chunkBinds, getDb } from "./store";
import { assertPlanCanWrite, gateContext } from "./tiers";
import { MEDIA_PATH_RE, kindFromSrc, parseEmbedInput } from "./media/registry";
import { onLessonToggled } from "./gamification";
import {
  normalizeRichBody, portableCharCount, truncatePortable,
  type PortableText,
} from "./portable";
// body_pt is the one stored rich format (D6); plain body is its
// projection. Invalid/oversized PT THROWS (same door as every other
// rich surface, normalizeRichBody): silently storing empty overwrote
// a real lesson body with "" behind a success toast (P0 data loss).
// Only a genuinely empty editor (no PT, no plain body) stores empty.
export function normalizeLessonBody(
  bodyPt?: string, body?: string,
): { body_pt: string; body: string } {
  if (bodyPt?.trim()) return normalizeRichBody("", bodyPt, "lesson");
  if (body?.trim()) return normalizeRichBody(body, undefined, "lesson");
  return { body_pt: "", body: "" };
}

/** Locked-lesson teaser: the ONE owner (operator Fase 3). Web course
 *  page and MCP get_lesson are consumers; the old duplicated 0.3 cut
 *  in both surfaces is dead. first_paragraph = first normal paragraph
 *  (fallback first text block), hard cap 600 visible chars;
 *  percent_30 = first 30% of visible chars; none = nothing. Media,
 *  video embeds and dividers NEVER ride along in any mode, wherever
 *  they sit in the body. */
export function lockedLessonPreview(
  pt: PortableText | null | undefined,
  lessonMode: unknown, courseMode: unknown,
): PortableText {
  if (!Array.isArray(pt) || !pt.length) return [];
  const mode = effectiveTeaserMode(lessonMode, courseMode);
  if (mode === "none") return [];
  const textOnly = pt.filter((b) =>
    b._type !== "image" && b._type !== "youtube"
    && b._type !== "media" && b._type !== "divider");
  if (!textOnly.length) return [];
  if (mode === "percent_30")
    return truncatePortable(textOnly,
      Math.max(1, Math.floor(portableCharCount(textOnly) * 0.3)));
  const para = textOnly.find((b) => b._type === "block"
      && (!b.style || b.style === "normal") && !b.listItem
      && portableCharCount([b]) > 0)
    ?? textOnly.find((b) => portableCharCount([b]) > 0);
  if (!para) return [];
  // Hard cap 600 visible chars including the ellipsis.
  return portableCharCount([para]) <= 600
    ? [para] : truncatePortable([para], 599);
}

/** Lesson header video, canonicalized at the one server door:
 * provider link or whole iframe embed code -> canonical page
 * URL (raw HTML never stored); own uploaded video path stays;
 * anything else refuses with the human parse error. Empty
 * stays empty. Already-stored values are only rewritten when
 * the lesson is saved again through this door. */
export function canonicalLessonVideoUrl(
  videoUrl?: string,
): { url: string; aspect: "9/16" | "16/9" | "" } {
  const value = (videoUrl ?? "").trim();
  if (!value) return { url: "", aspect: "" };
  let path = value;
  try { path = new URL(value).pathname; } catch { /* relative path */ }
  if (MEDIA_PATH_RE.test(path) && kindFromSrc(path) === "video")
    return { url: value, aspect: "" };
  const parsed = parseEmbedInput(value, "lesson-header");
  if (!parsed.ok) throw new Error(parsed.error);
  return { url: parsed.url, aspect: parsed.aspect };
}
function assertLessonUrls(bodyPt?: string, videoUrl?: string) {
  if (videoUrl) canonicalLessonVideoUrl(videoUrl);
  if (bodyPt) {
    let parsed: unknown;
    try { parsed = JSON.parse(bodyPt); } catch { throw new Error("Lesson content is invalid"); }
    const unsafe = (node: unknown): boolean => {
      if (!node || typeof node !== "object") return false;
      const n = node as Record<string, unknown>;
      for (const key of ["href", "src"])
        if (typeof n[key] === "string" && n[key] && !isSafeUrl(n[key] as string)) return true;
      return Object.values(n).some((v) => Array.isArray(v) ? v.some(unsafe) : unsafe(v));
    };
    if (unsafe(parsed)) throw new Error("Lesson links/images must be http(s) URLs");
  }
}

/** Phase B topics: assignments into the ONE categories table
 *  (kind='course'). Replace-set semantics: undefined keeps, an
 *  array (even empty) replaces. Unknown/wrong-kind ids refuse. */
async function setCourseTopics(courseId: string, categoryIds: string[] | undefined): Promise<void> {
  if (categoryIds === undefined) return;
  const db = await getDb();
  const ids = [...new Set(categoryIds)];
  if (ids.length) {
    const rows = await db.prepare(
      `SELECT id FROM community_categories WHERE community_id = ? AND kind = 'course'
        AND id IN (${ids.map(() => "?").join(",")})`,
    ).bind(COMMUNITY_ID, ...ids).all<{ id: string }>();
    if ((rows.results ?? []).length !== ids.length) throw new Error("Topic not found");
  }
  await db.prepare(
    "DELETE FROM community_category_assignments WHERE community_id = ? AND target_kind = 'course' AND target_id = ?",
  ).bind(COMMUNITY_ID, courseId).run();
  for (const categoryId of ids)
    await db.prepare(
      "INSERT OR IGNORE INTO community_category_assignments (community_id, category_id, target_kind, target_id) VALUES (?, ?, 'course', ?)",
    ).bind(COMMUNITY_ID, categoryId, courseId).run();
}

async function attachCourseTopics<T extends { id: string }>(rows: T[]): Promise<(T & { topics: TopicRef[] })[]> {
  if (!rows.length) return rows.map((r) => ({ ...r, topics: [] }));
  const db = await getDb();
  const ids = rows.map((r) => r.id);
  const found = await db.prepare(
    `SELECT a.target_id, c.id, c.slug, c.label FROM community_category_assignments a
       JOIN community_categories c ON c.id = a.category_id AND c.kind = 'course'
      WHERE a.community_id = ? AND a.target_kind = 'course'
        AND a.target_id IN (${ids.map(() => "?").join(",")})
      ORDER BY c.sort_order, c.label, c.id`,
  ).bind(COMMUNITY_ID, ...ids).all<{ target_id: string } & TopicRef>();
  const byCourse = new Map<string, TopicRef[]>();
  for (const r of found.results ?? []) {
    const list = byCourse.get(r.target_id) ?? [];
    list.push({ id: r.id, slug: r.slug, label: r.label });
    byCourse.set(r.target_id, list);
  }
  return rows.map((r) => ({ ...r, topics: byCourse.get(r.id) ?? [] }));
}

async function checkedPrerequisite(courseId: string | null, prerequisiteId: string | null | undefined): Promise<string | null> {
  if (!prerequisiteId) return null;
  if (courseId && prerequisiteId === courseId)
    throw new Error("A course cannot be its own prerequisite");
  const db = await getDb();
  const row = await db.prepare(
    "SELECT id FROM community_courses WHERE id = ? AND community_id = ?",
  ).bind(prerequisiteId, COMMUNITY_ID).first<{ id: string }>();
  if (!row) throw new Error("Course not found");
  return prerequisiteId;
}

/** Catalog course: CourseRow + has_preview derived from the ONE
 *  gate system (phase H1) — a lesson whose effective gate is Free
 *  (custom lesson, else custom module, else course) is a preview a
 *  visitor can actually open. No second preview column, no bypass. */
export type CatalogCourse = CourseRow & { has_preview: number };
const HAS_PREVIEW = `EXISTS (SELECT 1 FROM community_lessons lp
               LEFT JOIN community_modules mp ON mp.id = lp.module_id
              WHERE lp.course_id = c.id AND (
                (lp.gate_mode = 'custom' AND lp.gate_tier = 'free' AND COALESCE(lp.gate_level, 0) = 0)
                OR (COALESCE(lp.gate_mode, 'inherit') <> 'custom' AND mp.id IS NOT NULL
                    AND mp.gate_mode = 'custom' AND mp.gate_tier = 'free' AND COALESCE(mp.gate_level, 0) = 0)
                OR (COALESCE(lp.gate_mode, 'inherit') <> 'custom'
                    AND (mp.id IS NULL OR COALESCE(mp.gate_mode, 'inherit') <> 'custom')
                    AND c.gate_tier = 'free' AND COALESCE(c.gate_level, 0) = 0)
              ))`;
const COURSE_SELECT = `SELECT c.id, c.title, c.description, c.description_pt, c.cover_url, c.gate_tier, c.gate_level, c.gate_mode, c.status, c.sort_order, c.outcome, c.prerequisite_course_id, c.bloom, c.teaser_mode, c.created_at AS _created_at,
            (SELECT COUNT(*) FROM community_lessons l WHERE l.course_id = c.id) AS lesson_count,
            (SELECT COUNT(*) FROM community_progress p
               JOIN community_lessons l2 ON l2.id = p.lesson_id
              WHERE l2.course_id = c.id AND p.user_id = ?) AS done_count,
            (SELECT COUNT(*) FROM community_progress p3 JOIN community_lessons l3 ON l3.id = p3.lesson_id WHERE l3.course_id = c.id) AS completions,
                        ${HAS_PREVIEW} AS has_preview`;
type CatalogRow = CatalogCourse & { _created_at: string };
/** One query owner for every catalog read (list/page/search/
 *  hydrate/get): same select, same has_preview derivation. */
async function queryCourses(sql: string, binds: unknown[]): Promise<CatalogRow[]> {
  const db = await getDb();
  const rows = await db.prepare(sql).bind(...binds).all<CatalogRow>();
  return rows.results ?? [];
}
const stripCreated = (rows: CatalogRow[]): CatalogCourse[] =>
  rows.map(({ _created_at, ...row }) => row);

export async function listCourses(userId: string | null): Promise<CatalogCourse[]> {
  const rows = await queryCourses(
    `${COURSE_SELECT} FROM community_courses c
       WHERE c.community_id = ? AND c.status = 'published'
       ORDER BY c.sort_order, c.created_at, c.id`,
    [userId ?? "", COMMUNITY_ID]);
  return attachCourseTopics(stripCreated(rows));
}

/** Member classroom Load more (pagination phase 3): cursor over the
 *  curated order (sort_order, created_at, id) — a course inserted or
 *  reordered above the cursor never duplicates/skips the next slice.
 *  Broken cursor = first page. Total is a real COUNT.
 *  Phase H1: topic filter (one taxonomy, kind='course') + search
 *  through the existing FTS index as a filter, curated order kept
 *  so the cursor stays valid; short queries fall back to LIKE. */
export async function listCoursesPage(
  userId: string | null,
  opts: { cursor?: string | null; limit?: number; topicSlugs?: string[]; search?: string } = {},
): Promise<PageResult<CatalogCourse>> {
  const db = await getDb();
  const limit = clampLimit(opts.limit, { default: 24, max: 100 });
  const cur = decodeCursor(opts.cursor);
  const after = cur
    ? cursorAfterAsc(["c.sort_order", "c.created_at", "c.id"],
        [typeof cur.s === "number" ? cur.s : undefined,
         typeof cur.t === "string" ? cur.t : undefined,
         typeof cur.id === "string" ? cur.id : undefined])
    : { sql: "", binds: [] as (string | number)[] };
  const q = (opts.search ?? "").trim().slice(0, 100);
  const { ftsQuery } = q ? await import("./feed") : { ftsQuery: (_: string) => null };
  const match = q ? ftsQuery(q) : null;
  const like = `%${escapeLike(q.toLowerCase())}%`;
  const slugs = [...new Set((opts.topicSlugs ?? []).filter(Boolean))].slice(0, 20);
  const filters: string[] = [];
  const filterBinds: unknown[] = [];
  if (slugs.length) {
    filters.push(`EXISTS (SELECT 1 FROM community_category_assignments a
       JOIN community_categories cat ON cat.id = a.category_id AND cat.kind = 'course'
      WHERE a.community_id = c.community_id AND a.target_kind = 'course'
        AND a.target_id = c.id AND cat.slug IN (${slugs.map(() => "?").join(",")}))`);
    filterBinds.push(...slugs);
  }
  if (q && !match) {
    filters.push("(LOWER(c.title) LIKE ? ESCAPE '\\' OR LOWER(c.description) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(c.outcome, '')) LIKE ? ESCAPE '\\')");
    filterBinds.push(like, like, like);
  }
  const from = match
    ? "community_courses_fts CROSS JOIN community_courses c ON c.id = community_courses_fts.course_id"
    : "community_courses c";
  const where = `${match ? "community_courses_fts MATCH ? AND " : ""}c.community_id = ? AND c.status = 'published'`
    + (filters.length ? ` AND ${filters.join(" AND ")}` : "")
    + (after.sql ? ` AND ${after.sql}` : "");
  const totalRow = await db.prepare(
    `SELECT COUNT(*) AS n FROM ${from} WHERE ${where}`,
  ).bind(...(match ? [match] : []), COMMUNITY_ID, ...filterBinds, ...after.binds)
    .first<{ n: number }>();
  const rows = await queryCourses(
    `${COURSE_SELECT} FROM ${from} WHERE ${where}
     ORDER BY c.sort_order, c.created_at, c.id LIMIT ?`,
    [userId ?? "", ...(match ? [match] : []), COMMUNITY_ID, ...filterBinds, ...after.binds, limit + 1]);
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const last = slice[slice.length - 1];
  return {
    items: await attachCourseTopics(stripCreated(slice)),
    total: totalRow?.n ?? 0,
    hasMore,
    nextCursor: hasMore && last
      ? encodeCursor({ s: last.sort_order, t: last._created_at, id: last.id }) : null,
  };
}

/** Course topics that actually label a published course (filter
 *  chips never offer an empty topic). One taxonomy table. */
export async function listCourseTopics(): Promise<(TopicRef & { course_count: number })[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT cat.id, cat.slug, cat.label, COUNT(DISTINCT c.id) AS course_count
       FROM community_categories cat
       JOIN community_category_assignments a
         ON a.category_id = cat.id AND a.target_kind = 'course'
       JOIN community_courses c ON c.id = a.target_id AND c.status = 'published'
      WHERE cat.community_id = ? AND cat.kind = 'course'
      GROUP BY cat.id, cat.slug, cat.label, cat.sort_order
      ORDER BY cat.sort_order, cat.label, cat.id`,
  ).bind(COMMUNITY_ID).all<TopicRef & { course_count: number }>();
  return rows.results ?? [];
}

export interface ContinueCourse {
  id: string; title: string; cover_url: string;
  lesson_count: number; done_count: number;
  next_lesson_id: string | null; next_lesson_title: string | null;
}
/** Continue learning: in-progress published courses, most recently
 *  touched first, with the next unfinished lesson. Member only —
 *  callers pass a real user id; anonymous gets []. */
export async function continueLearning(userId: string | null, limit = 3): Promise<ContinueCourse[]> {
  if (!userId) return [];
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT c.id, c.title, c.cover_url,
            (SELECT COUNT(*) FROM community_lessons l WHERE l.course_id = c.id) AS lesson_count,
            (SELECT COUNT(*) FROM community_progress p
               JOIN community_lessons l2 ON l2.id = p.lesson_id
              WHERE l2.course_id = c.id AND p.user_id = ?) AS done_count,
            (SELECT l3.id FROM community_lessons l3
               LEFT JOIN community_modules m3 ON m3.id = l3.module_id
              WHERE l3.course_id = c.id AND NOT EXISTS (
                SELECT 1 FROM community_progress p3
                 WHERE p3.lesson_id = l3.id AND p3.user_id = ?)
              ORDER BY COALESCE(m3.sort_order, 1000000000), l3.sort_order, l3.created_at, l3.id
              LIMIT 1) AS next_lesson_id,
            (SELECT l4.title FROM community_lessons l4
               LEFT JOIN community_modules m4 ON m4.id = l4.module_id
              WHERE l4.course_id = c.id AND NOT EXISTS (
                SELECT 1 FROM community_progress p4
                 WHERE p4.lesson_id = l4.id AND p4.user_id = ?)
              ORDER BY COALESCE(m4.sort_order, 1000000000), l4.sort_order, l4.created_at, l4.id
              LIMIT 1) AS next_lesson_title
       FROM community_courses c
      WHERE c.community_id = ? AND c.status = 'published'
        AND EXISTS (SELECT 1 FROM community_progress p5
               JOIN community_lessons l5 ON l5.id = p5.lesson_id
              WHERE l5.course_id = c.id AND p5.user_id = ?)
        AND EXISTS (SELECT 1 FROM community_lessons l6
              WHERE l6.course_id = c.id AND NOT EXISTS (
                SELECT 1 FROM community_progress p6
                 WHERE p6.lesson_id = l6.id AND p6.user_id = ?))
      ORDER BY (SELECT MAX(p7.completed_at) FROM community_progress p7
               JOIN community_lessons l7 ON l7.id = p7.lesson_id
              WHERE l7.course_id = c.id AND p7.user_id = ?) DESC, c.id
      LIMIT ?`,
  ).bind(userId, userId, userId, COMMUNITY_ID, userId, userId, userId,
    clampLimit(limit, { default: 3, max: 10 })).all<ContinueCourse>();
  return rows.results ?? [];
}

/** Related = same topic(s), derived — no manual relation table.
 *  Reuses the catalog page query with the topic filter. */
export async function relatedCourses(
  course: { id: string; topics?: TopicRef[] }, userId: string | null, limit = 3,
): Promise<CatalogCourse[]> {
  const slugs = (course.topics ?? []).map((t) => t.slug);
  if (!slugs.length) return [];
  const page = await listCoursesPage(userId, { topicSlugs: slugs, limit: limit + 1 });
  return page.items.filter((c) => c.id !== course.id).slice(0, limit);
}

/** Contract 4: FTS course search with pagination (was: load every course
 *  and substring-filter in memory). Published only; gate fields ride
 *  along so the UI can lock exactly as the classroom grid does.
 *  Henry decision: gated courses ARE catalog-searchable — title +
 *  description are the catalog (conversion surface); lesson content
 *  stays gated at the course/lesson door. Never add lesson body to
 *  this result shape. */
// Catalog pattern (Henry decision 2026-12-16): published courses are
// searchable by title/description regardless of gate — the gate locks
// lessons, not discovery. Do not add a gate filter here.
export async function searchCourses(
  userId: string | null, query: string, page = 1, perPage = 20, opts: { countOnly?: boolean } = {},
): Promise<{ courses: CourseRow[]; total: number; page: number; pages: number }> {
  const db = await getDb();
  const q = query.trim().slice(0, 100);
  const { ftsQuery } = await import("./feed");
  const match = q ? ftsQuery(q) : null;
  const like = `%${escapeLike(q.toLowerCase())}%`;
  const clause = !q || match ? ""
    : " AND (LOWER(c.title) LIKE ? ESCAPE '\\' OR LOWER(c.description) LIKE ? ESCAPE '\\')";
  const binds: unknown[] = [COMMUNITY_ID, ...(q && !match ? [like, like] : [])];
  const courseFrom = match
    ? "community_courses_fts CROSS JOIN community_courses c ON c.id = community_courses_fts.course_id"
    : "community_courses c";
  const matchClause = match ? "community_courses_fts MATCH ? AND " : "";
  const totalRow = await db.prepare(
    `SELECT COUNT(*) AS n FROM ${courseFrom}
     WHERE ${matchClause}c.community_id = ? AND c.status = 'published'${clause}`,
  ).bind(...(match ? [match] : []), ...binds).first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  // Pagination phase 2: page clamped by the one helper; order ends
  // in c.id so equal rank/sort/timestamp never swaps between pages.
  const meta = pageMeta(total, page, clampLimit(perPage, { default: 20, max: 100 }));
  if (opts.countOnly) return { courses: [], total, page: 1, pages: meta.pages };
  const order = match
    ? "bm25(community_courses_fts, 0, 4.0, 1.0) ASC, c.sort_order, c.created_at, c.id"
    : "c.sort_order, c.created_at, c.id";
  const rows = await queryCourses(
    `${COURSE_SELECT} FROM ${courseFrom}
     WHERE ${matchClause}c.community_id = ? AND c.status = 'published'${clause}
     ORDER BY ${order} LIMIT ? OFFSET ?`,
    [userId ?? "", ...(match ? [match] : []), ...binds, meta.perPage, meta.offset]);
  return { courses: await attachCourseTopics(stripCreated(rows)), total, page: meta.page, pages: meta.pages };
}

/** Search-cache hydration: published-only re-check in D1, order kept. */
export async function hydrateSearchCourses(ids: string[], userId: string | null): Promise<CatalogCourse[]> {
  if (!ids.length) return [];
  const rows = await queryCourses(
    `${COURSE_SELECT} FROM community_courses c
     WHERE c.community_id = ? AND c.status = 'published'
       AND c.id IN (${ids.map(() => "?").join(",")})`,
    [userId ?? "", COMMUNITY_ID, ...ids]);
  const byId = new Map(stripCreated(rows).map((r) => [r.id, r]));
  return attachCourseTopics(ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])));
}

export async function getCourse(id: string, userId: string | null): Promise<CatalogCourse | null> {
  const rows = await queryCourses(
    `${COURSE_SELECT} FROM community_courses c
       WHERE c.community_id = ? AND c.status = 'published' AND c.id = ?`,
    [userId ?? "", COMMUNITY_ID, id]);
  const row = stripCreated(rows)[0];
  return row ? (await attachCourseTopics([row]))[0] : null;
}

export interface LessonListOptions {
  /** Admin only: include body_pt. Default false — lists are summary
   *  (pagination phase 3); the editor fetches ONE lesson via
   *  getLessonAdmin. MCP staff shape must pass includeBody: true. */
  includeBody?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

const lessonSearchClause = (search?: string) => {
  const q = (search ?? "").trim().toLowerCase();
  return q
    ? { sql: " AND LOWER(l.title) LIKE ? ESCAPE '\\'", binds: [`%${escapeLike(q)}%`] }
    : { sql: "", binds: [] as string[] };
};
const limitClause = (opts: { limit?: number; offset?: number }) =>
  opts.limit === undefined
    ? { sql: "", binds: [] as number[] }
    : { sql: " LIMIT ? OFFSET ?",
        binds: [clampLimit(opts.limit, { default: 50, max: 500 }),
                Math.max(0, Math.floor(opts.offset ?? 0) || 0)] };

/** D1 returns EXISTS/0 as 0|1; the domain boundary maps it to a
 *  boolean once, so no consumer renders a stray "0" (Astro
 *  `{lesson.done && …}` printed 0 in lesson titles, 2026-12-26). */
export function withLessonDone<T extends { done: unknown }>(
  row: T,
): Omit<T, "done"> & { done: boolean } {
  return { ...row, done: row.done === 1 || row.done === true };
}

/** Admin lesson list: SUMMARY by default (no body_pt — a big course
 *  no longer ships every lesson body to render its outline). */
export async function listLessonsAdmin(
  courseId: string, opts: LessonListOptions = {},
): Promise<LessonRow[]> {
  const db = await getDb();
  const search = lessonSearchClause(opts.search);
  const limit = limitClause(opts);
  const rows = await db
    .prepare(
      `SELECT l.id, l.course_id, l.module_id, l.title, ${opts.includeBody ? "l.body_pt, " : ""}l.video_url, l.video_aspect, l.bloom, l.teaser_mode, l.gate_tier, l.gate_level, l.gate_mode,
              0 AS done
       FROM community_lessons l WHERE l.course_id = ?${search.sql}
       ORDER BY l.sort_order, l.created_at, l.id${limit.sql}`,
    )
    .bind(courseId, ...search.binds, ...limit.binds)
    .all<LessonRow>();
  return (rows.results ?? []).map(withLessonDone);
}

/** Paged admin lessons (pattern B): clamped page + honest total. */
export async function listLessonsAdminPage(
  courseId: string, q: { page?: number; page_size?: number; search?: string } = {},
): Promise<{ lessons: LessonRow[]; total: number; page: number; pages: number; page_size: number; hasMore: boolean }> {
  const db = await getDb();
  const search = lessonSearchClause(q.search);
  const totalRow = await db.prepare(
    `SELECT COUNT(*) AS n FROM community_lessons l WHERE l.course_id = ?${search.sql}`,
  ).bind(courseId, ...search.binds).first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  const meta = pageMeta(total, q.page ?? 1, clampLimit(q.page_size, { default: 50, max: 100 }));
  const lessons = await listLessonsAdmin(courseId,
    { search: q.search, limit: meta.perPage, offset: meta.offset });
  return { lessons, total, page: meta.page, pages: meta.pages,
           page_size: meta.perPage, hasMore: meta.hasNext };
}

/** ONE lesson with body_pt, for the editor (never the whole list). */
export async function getLessonAdmin(id: string): Promise<LessonRow | null> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT l.id, l.course_id, l.module_id, l.title, l.body_pt, l.video_url, l.video_aspect, l.bloom, l.teaser_mode,
            l.gate_tier, l.gate_level, l.gate_mode, 0 AS done
     FROM community_lessons l WHERE l.id = ? AND l.community_id = ?`,
  ).bind(id, COMMUNITY_ID).first<LessonRow>();
  return row ? withLessonDone(row) : null;
}

export async function listLessons(
  courseId: string, userId: string | null, opts: LessonListOptions = {},
): Promise<LessonRow[]> {
  const db = await getDb();
  const search = lessonSearchClause(opts.search);
  const limit = limitClause(opts);
  const rows = await db
    .prepare(
      `SELECT l.id, l.course_id, l.module_id, l.title, l.video_url, l.video_aspect, l.bloom, l.teaser_mode, l.gate_tier, l.gate_level, l.gate_mode,
              EXISTS(SELECT 1 FROM community_progress p WHERE p.lesson_id = l.id AND p.user_id = ?) AS done
       FROM community_lessons l WHERE l.course_id = ?${search.sql}
       ORDER BY l.sort_order, l.created_at, l.id${limit.sql}`,
    )
    .bind(userId ?? "", courseId, ...search.binds, ...limit.binds)
    .all<LessonRow>();
  return (rows.results ?? []).map(withLessonDone);
}

// Gate Stage 4: reading order = sidebar visual order — modules in
// sort_order, lessons within their module (input already sort_ordered),
// then ungrouped lessons last. Lessons pointing at a missing module fall
// into the ungrouped tail instead of vanishing. Pure. Unit-tested.
export function orderedLessons<T extends { module_id: string | null }>(
  modules: { id: string }[], lessons: T[],
): T[] {
  const known = new Set(modules.map((m) => m.id));
  return [
    ...modules.flatMap((m) => lessons.filter((l) => l.module_id === m.id)),
    ...lessons.filter((l) => !l.module_id || !known.has(l.module_id)),
  ];
}

// Pure: prev/next around the current lesson in reading order. Unit-tested.
export function lessonNeighbors<T extends { id: string }>(
  ordered: T[], currentId: string | null,
): { index: number; total: number; prev: T | null; next: T | null } {
  const index = ordered.findIndex((l) => l.id === currentId);
  return {
    index, total: ordered.length,
    prev: index > 0 ? ordered[index - 1] : null,
    next: index >= 0 && index < ordered.length - 1 ? ordered[index + 1] : null,
  };
}

// Body of the one lesson being read (listLessons stays slim: sidebar
// fields only, not every lesson's rich text).
export async function getLessonBody(
  id: string,
): Promise<{ body: string; body_pt: string } | null> {
  const db = await getDb();
  return db.prepare("SELECT body, body_pt FROM community_lessons WHERE id = ?")
    .bind(id).first<{ body: string; body_pt: string }>();
}

export async function createCourse(input: {
  title: string; description?: string; description_pt?: string; gate_tier?: string; cover_url?: string; status?: string;
  outcome?: string; prerequisite_course_id?: string | null; bloom?: BloomLevel | null; category_ids?: string[];
  teaser_mode?: TeaserMode | null;
}): Promise<{ id: string }> {
  if (input.cover_url && !isSafeUrl(input.cover_url)) throw new Error("Cover must be an http(s) or site-relative URL");
  const db = await getDb();
  const id = crypto.randomUUID();
  // ED-36: client PT validated as admin; plain is its projection.
  const rich = normalizeRichBody(input.description ?? "", input.description_pt, "admin");
  const prerequisite = await checkedPrerequisite(null, input.prerequisite_course_id);
  await db
    .prepare(
      `INSERT INTO community_courses (id, community_id, title, description, description_pt, cover_url, gate_tier, gate_level, gate_mode, sort_order, status, created_at, outcome, prerequisite_course_id, bloom, teaser_mode)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'custom', (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_courses WHERE community_id = ?), ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, COMMUNITY_ID, input.title, rich.body, rich.body_pt, input.cover_url ?? "",
      normalizeGateTierAlias(input.gate_tier) ?? "member",
      COMMUNITY_ID, input.status ?? "published", new Date().toISOString(),
      (input.outcome ?? "").trim().slice(0, 300), prerequisite, normalizeBloom(input.bloom),
      normalizeTeaserMode(input.teaser_mode) ?? "first_paragraph")
    .run();
  await setCourseTopics(id, input.category_ids);
  return { id };
}

export async function deleteCourse(id: string): Promise<{ id: string; deleted: true }> {
  const db = await getDb();
  // No orphans: progress, lessons, and modules go with the course.
  await db.prepare(
    "DELETE FROM community_progress WHERE lesson_id IN (SELECT id FROM community_lessons WHERE course_id = ?)",
  ).bind(id).run();
  await db.prepare("DELETE FROM community_lessons WHERE course_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_modules WHERE course_id = ?").bind(id).run();
  await db.prepare(
    "DELETE FROM community_category_assignments WHERE target_kind = 'course' AND target_id = ?",
  ).bind(id).run();
  await db.prepare("UPDATE community_courses SET prerequisite_course_id = NULL WHERE prerequisite_course_id = ?").bind(id).run();
  await db.prepare("UPDATE community_quests SET related_course_id = NULL WHERE related_course_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_courses WHERE id = ?").bind(id).run();
  return { id, deleted: true };
}

// Admin list (Stage 3): server-side search + status/tier filter + pagination.
export interface CourseAdminQuery {
  search?: string; status?: string; tier?: string; topic_id?: string; page?: number; page_size?: number;
  /** Grant-picker summary: no description_pt payload (title/gate/
   *  status/lesson_count only are rendered there). Server search +
   *  page already apply, so course 101+ is reachable by searching. */
  summary?: boolean;
}
export interface CourseAdminPage {
  courses: CatalogCourse[]; total: number; page: number; pages: number; page_size: number;
  hasMore: boolean;
}

// Pure: escape LIKE wildcards in user search. Unit-tested.
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

// Pure: WHERE clause for the admin course list. Unit-tested.
export function courseAdminWhere(q: CourseAdminQuery): { where: string; binds: unknown[] } {
  const clauses = ["c.community_id = ?"];
  const binds: unknown[] = [COMMUNITY_ID];
  const search = (q.search ?? "").trim().toLowerCase();
  if (search) {
    clauses.push("(LOWER(c.title) LIKE ? ESCAPE '\\' OR LOWER(c.description) LIKE ? ESCAPE '\\')");
    const like = `%${escapeLike(search)}%`;
    binds.push(like, like);
  }
  if (q.status) { clauses.push("c.status = ?"); binds.push(q.status); }
  if (q.tier) {
    if (q.tier === "standard") clauses.push(standardGateSqlClause("c.gate_tier"));
    else { clauses.push("c.gate_tier = ?"); binds.push(q.tier); }
  }
  if (q.topic_id) {
    // Fase 2: topic filter server-side (one taxonomy, kind='course'),
    // so pagination/total count the filtered set — the old per-page
    // client filter in Manage is dead.
    clauses.push(`EXISTS (SELECT 1 FROM community_category_assignments a
       JOIN community_categories cat ON cat.id = a.category_id AND cat.kind = 'course'
      WHERE a.community_id = c.community_id AND a.target_kind = 'course'
        AND a.target_id = c.id AND a.category_id = ?)`);
    binds.push(q.topic_id);
  }
  return { where: clauses.join(" AND "), binds };
}

const ADMIN_SELECT = `SELECT c.id, c.title, c.description, c.description_pt, c.cover_url, c.gate_tier, c.gate_level, c.gate_mode, c.status, c.sort_order, c.outcome, c.prerequisite_course_id, c.bloom, c.teaser_mode,
              (SELECT COUNT(*) FROM community_lessons l WHERE l.course_id = c.id) AS lesson_count,
              0 AS done_count,
              (SELECT COUNT(*) FROM community_progress p
                 JOIN community_lessons l2 ON l2.id = p.lesson_id
                WHERE l2.course_id = c.id) AS completions,
              ${HAS_PREVIEW} AS has_preview
       FROM community_courses c`;

export async function listCoursesAdminPage(q: CourseAdminQuery = {}): Promise<CourseAdminPage> {
  const db = await getDb();
  const { where, binds } = courseAdminWhere(q);
  const pageSize = clampLimit(q.page_size, { default: 25, max: 100 });
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM community_courses c WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  const { page, pages, offset } = pageMeta(total, q.page ?? 1, pageSize);
  const select = q.summary
    ? ADMIN_SELECT.replace("c.description_pt", "'' AS description_pt")
    : ADMIN_SELECT;
  const rows = await db
    .prepare(`${select} WHERE ${where} ORDER BY c.sort_order, c.created_at, c.id LIMIT ? OFFSET ?`)
    .bind(...binds, pageSize, offset)
    .all<CatalogCourse>();
  return { courses: await attachCourseTopics(rows.results ?? []), total, page, pages, page_size: pageSize,
           hasMore: page < pages };
}

export async function getCourseAdmin(id: string): Promise<CatalogCourse | null> {
  const db = await getDb();
  const row = await db
    .prepare(`${ADMIN_SELECT} WHERE c.community_id = ? AND c.id = ?`)
    .bind(COMMUNITY_ID, id)
    .first<CatalogCourse>();
  return row ? (await attachCourseTopics([row]))[0] : null;
}

// Bulk publish/unpublish/delete for the checked rows on a page (Stage 3).
export async function bulkCourses(
  ids: string[],
  action: "publish" | "unpublish" | "delete",
): Promise<{ count: number }> {
  const unique = [...new Set(ids)].slice(0, 100);
  if (!unique.length) return { count: 0 };
  if (action === "delete") {
    for (const id of unique) await deleteCourse(id);
    return { count: unique.length };
  }
  const db = await getDb();
  for (const part of chunkBinds(unique, 88)) {
    const marks = part.map(() => "?").join(",");
    await db
      .prepare(`UPDATE community_courses SET status = ? WHERE community_id = ? AND id IN (${marks})`)
      .bind(action === "publish" ? "published" : "draft", COMMUNITY_ID, ...part)
      .run();
  }
  return { count: unique.length };
}

export async function updateCourse(
  id: string,
  input: { title: string; description?: string; description_pt?: string; cover_url?: string; status?: string;
    outcome?: string; prerequisite_course_id?: string | null; bloom?: BloomLevel | null; category_ids?: string[];
    teaser_mode?: TeaserMode | null },
): Promise<{ id: string }> {
  if (input.cover_url && !isSafeUrl(input.cover_url)) throw new Error("Cover must be an http(s) or site-relative URL");
  const db = await getDb();
  const rich = normalizeRichBody(input.description ?? "", input.description_pt, "admin");
  // Gate Stage 2: gate.set owns gate_*; a course-form save must never
  // clobber a one-click gate change.
  // Taxonomy fields: undefined keeps the stored value, explicit
  // null/"" clears it — a form that does not know them yet (phase C
  // UI lands next) can never wipe owner data by saving.
  const prerequisite = input.prerequisite_course_id === undefined
    ? undefined : await checkedPrerequisite(id, input.prerequisite_course_id);
  await db
    .prepare(`UPDATE community_courses SET title = ?, description = ?, description_pt = ?, cover_url = ?,
              status = COALESCE(?, status),
              outcome = CASE WHEN ? THEN ? ELSE outcome END,
              prerequisite_course_id = CASE WHEN ? THEN ? ELSE prerequisite_course_id END,
              bloom = CASE WHEN ? THEN ? ELSE bloom END,
              teaser_mode = CASE WHEN ? THEN ? ELSE teaser_mode END
              WHERE id = ?`)
    .bind(input.title, rich.body, rich.body_pt, input.cover_url ?? "", input.status ?? null,
      input.outcome === undefined ? 0 : 1, (input.outcome ?? "").trim().slice(0, 300),
      prerequisite === undefined ? 0 : 1, prerequisite ?? null,
      input.bloom === undefined ? 0 : 1, normalizeBloom(input.bloom),
      // Course teaser: undefined keeps, explicit value sets, null
      // resets to the first_paragraph default (column is NOT NULL).
      input.teaser_mode === undefined ? 0 : 1,
      normalizeTeaserMode(input.teaser_mode) ?? "first_paragraph", id)
    .run();
  await setCourseTopics(id, input.category_ids);
  return { id };
}

// ---------- Gate Stage 2: one-click admin gate.set ----------
const GATE_TABLES: Record<GateTarget, string> = {
  course: "community_courses", module: "community_modules", lesson: "community_lessons",
};
export interface GateSetResult extends NormalizedGate {
  id: string; target: GateTarget; children_updated: number;
}
/** Pure audit-log detail for a gate change. Unit-tested. */
export function gateSetDetail(target: GateTarget, gate: NormalizedGate, childrenUpdated = 0): string {
  const base = gate.gate_mode === "inherit" ? "inherit"
    : gateLabel({ tier: gate.gate_tier ?? "member", level: gate.gate_level });
  return `${target} gate -> ${base}${childrenUpdated ? ` (+${childrenUpdated} lessons)` : ""}`;
}
/** Set one row's gate immediately. Module + applyToChildren also writes
 *  the same gate onto every lesson in the module (bulk apply). Caller
 *  (plugin route) enforces staff-only + writes the audit log entry. */
export async function setGate(
  target: GateTarget, id: string, input: GateSetInput, applyToChildren = false,
): Promise<GateSetResult> {
  const db = await getDb();
  const table = GATE_TABLES[target];
  const row = await db.prepare(`SELECT id FROM ${table} WHERE id = ? AND community_id = ?`)
    .bind(id, COMMUNITY_ID).first<{ id: string }>();
  if (!row) throw new Error(`${target} not found`);
  const gate = normalizeGateInput(target, input);
  if (target === "course") {
    await db.prepare(
      "UPDATE community_courses SET gate_tier = ?, gate_level = ?, gate_mode = 'custom' WHERE id = ?",
    ).bind(gate.gate_tier, gate.gate_level, id).run();
  } else {
    await db.prepare(`UPDATE ${table} SET gate_tier = ?, gate_level = ?, gate_mode = ? WHERE id = ?`)
      .bind(gate.gate_tier, gate.gate_level, gate.gate_mode, id).run();
  }
  let children_updated = 0;
  if (target === "module" && applyToChildren) {
    const res = await db.prepare(
      "UPDATE community_lessons SET gate_tier = ?, gate_level = ?, gate_mode = ? WHERE module_id = ? AND community_id = ?",
    ).bind(gate.gate_tier, gate.gate_level, gate.gate_mode, id, COMMUNITY_ID).run();
    children_updated = (res as { meta?: { changes?: number } }).meta?.changes ?? 0;
  }
  return { id, target, ...gate, children_updated };
}

const REORDER_TABLES = {
  course: { table: "community_courses", scope: "community_id" },
  module: { table: "community_modules", scope: "course_id" },
  lesson: { table: "community_lessons", scope: "course_id" },
} as const;

type ReorderTarget = keyof typeof REORDER_TABLES;
interface OrderRow { id: string; sort_order: number; created_at: string }

// Pure: sort_order strictly between two neighbours (null = open end).
// Returns null when the gap is exhausted and the scope must renormalize.
// Unit-tested.
export function fractionalOrder(before: number | null, after: number | null): number | null {
  if (before === null && after === null) return 0;
  if (before === null) return (after as number) - 1024;
  if (after === null) return before + 1024;
  if (after - before < 1e-6) return null;
  return before + (after - before) / 2;
}

async function orderRow(db: Awaited<ReturnType<typeof getDb>>, cfg: (typeof REORDER_TABLES)[ReorderTarget], scopeValue: string, id: string): Promise<OrderRow | null> {
  return (await db.prepare(
    `SELECT id, sort_order, created_at FROM ${cfg.table} WHERE ${cfg.scope} = ? AND id = ?`,
  ).bind(scopeValue, id).first<OrderRow>()) ?? null;
}

// Neighbour of `row` in one direction, ordered by (sort_order, created_at, id).
async function neighbour(
  db: Awaited<ReturnType<typeof getDb>>, cfg: (typeof REORDER_TABLES)[ReorderTarget], scopeValue: string,
  row: OrderRow, direction: "up" | "down", excludeId: string,
): Promise<OrderRow | null> {
  const cmp = direction === "up" ? "<" : ">";
  const ord = direction === "up" ? "DESC" : "ASC";
  return (await db.prepare(
    `SELECT id, sort_order, created_at FROM ${cfg.table}
     WHERE ${cfg.scope} = ? AND id != ?
       AND (sort_order ${cmp} ? OR (sort_order = ? AND (created_at ${cmp} ? OR (created_at = ? AND id ${cmp} ?))))
     ORDER BY sort_order ${ord}, created_at ${ord}, id ${ord} LIMIT 1`,
  ).bind(scopeValue, excludeId, row.sort_order, row.sort_order, row.created_at, row.created_at, row.id)
    .first<OrderRow>()) ?? null;
}

// Rare fallback when fractional gaps / duplicate sort_orders are exhausted:
// spread the whole scope out again (i * 1024). Normal moves never hit this.
async function renormalize(db: Awaited<ReturnType<typeof getDb>>, cfg: (typeof REORDER_TABLES)[ReorderTarget], scopeValue: string): Promise<void> {
  const rows = await db.prepare(
    `SELECT id FROM ${cfg.table} WHERE ${cfg.scope} = ? ORDER BY sort_order, created_at, id`,
  ).bind(scopeValue).all<{ id: string }>();
  const list = rows.results ?? [];
  for (let i = 0; i < list.length; i++) {
    await db.prepare(`UPDATE ${cfg.table} SET sort_order = ? WHERE id = ?`).bind(i * 1024, list[i].id).run();
  }
}

async function setOrder(db: Awaited<ReturnType<typeof getDb>>, cfg: (typeof REORDER_TABLES)[ReorderTarget], id: string, value: number): Promise<void> {
  await db.prepare(`UPDATE ${cfg.table} SET sort_order = ? WHERE id = ?`).bind(value, id).run();
}

// Move one row up/down: ONE row updated (fractional midpoint past the
// neighbour), never a whole-scope rewrite (audit C3).
export async function reorder(
  target: ReorderTarget,
  targetId: string,
  direction: "up" | "down",
  courseId?: string,
): Promise<{ id: string; moved: boolean }> {
  const db = await getDb();
  const cfg = REORDER_TABLES[target];
  const scopeValue = target === "course" ? COMMUNITY_ID : (courseId ?? "");
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await orderRow(db, cfg, scopeValue, targetId);
    if (!row) return { id: targetId, moved: false };
    const near = await neighbour(db, cfg, scopeValue, row, direction, targetId);
    if (!near) return { id: targetId, moved: false };
    const beyond = await neighbour(db, cfg, scopeValue, near, direction, targetId);
    const value = direction === "up"
      ? fractionalOrder(beyond?.sort_order ?? null, near.sort_order)
      : fractionalOrder(near.sort_order, beyond?.sort_order ?? null);
    if (value === null || value === row.sort_order) { await renormalize(db, cfg, scopeValue); continue; }
    await setOrder(db, cfg, targetId, value);
    return { id: targetId, moved: true };
  }
  return { id: targetId, moved: false };
}

// Drag-to-reorder: place targetId immediately before beforeId (null = end).
// One row updated.
export async function moveBefore(
  target: ReorderTarget,
  targetId: string,
  beforeId: string | null,
  courseId?: string,
): Promise<{ id: string; moved: boolean }> {
  if (beforeId === targetId) return { id: targetId, moved: false };
  const db = await getDb();
  const cfg = REORDER_TABLES[target];
  const scopeValue = target === "course" ? COMMUNITY_ID : (courseId ?? "");
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await orderRow(db, cfg, scopeValue, targetId);
    if (!row) return { id: targetId, moved: false };
    let value: number | null;
    if (beforeId === null) {
      const last = await db.prepare(
        `SELECT id, sort_order, created_at FROM ${cfg.table} WHERE ${cfg.scope} = ? AND id != ?
         ORDER BY sort_order DESC, created_at DESC, id DESC LIMIT 1`,
      ).bind(scopeValue, targetId).first<OrderRow>();
      value = fractionalOrder(last?.sort_order ?? null, null);
    } else {
      const before = await orderRow(db, cfg, scopeValue, beforeId);
      if (!before) return { id: targetId, moved: false };
      const prev = await neighbour(db, cfg, scopeValue, before, "up", targetId);
      value = fractionalOrder(prev?.sort_order ?? null, before.sort_order);
    }
    if (value === null) { await renormalize(db, cfg, scopeValue); continue; }
    await setOrder(db, cfg, targetId, value);
    return { id: targetId, moved: true };
  }
  return { id: targetId, moved: false };
}

export async function moveLessonModule(lessonId: string, moduleId: string | null) {
  const db = await getDb();
  await db.prepare("UPDATE community_lessons SET module_id = ? WHERE id = ?").bind(moduleId, lessonId).run();
  return { id: lessonId, module_id: moduleId };
}

export async function renameModule(id: string, title: string): Promise<void> {
  const db = await getDb();
  await db.prepare("UPDATE community_modules SET title = ? WHERE id = ?").bind(title, id).run();
}

export async function deleteModule(id: string): Promise<void> {
  const db = await getDb();
  await db.prepare("UPDATE community_lessons SET module_id = NULL WHERE module_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_modules WHERE id = ?").bind(id).run();
}

export async function createLesson(input: {
  course_id: string; module_id?: string; title: string; body?: string; body_pt?: string; video_url?: string;
  bloom?: BloomLevel | null; teaser_mode?: TeaserMode | null;
}): Promise<{ id: string }> {
  assertLessonUrls(input.body_pt, input.video_url);
  const rich = normalizeLessonBody(input.body_pt, input.body);
  const db = await getDb();
  const id = crypto.randomUUID();
  await db
    .prepare(
      // Phase H2 default: every new lesson inherits the course gate
      // (module gate in between when set). No automatic Free preview
      // — the team sets Free/Members/Premium/VIP per lesson in the
      // gate editor, and the preview badge derives from the actual
      // effective gate (has_preview). Existing lessons unchanged.
      `INSERT INTO community_lessons (id, community_id, course_id, module_id, title, body, body_pt, video_url, video_aspect, sort_order, created_at, bloom, teaser_mode, gate_tier, gate_level, gate_mode)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_lessons WHERE course_id = ?), ?, ?, ?, NULL, 0, 'inherit')`,
    )
    .bind(id, COMMUNITY_ID, input.course_id, input.module_id ?? null, input.title, rich.body, rich.body_pt, ...Object.values(canonicalLessonVideoUrl(input.video_url)), input.course_id, new Date().toISOString(), normalizeBloom(input.bloom), normalizeTeaserMode(input.teaser_mode))
    .run();
  return { id };
}

export async function deleteLesson(id: string): Promise<void> {
  const db = await getDb();
  await db.prepare("DELETE FROM community_progress WHERE lesson_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_lessons WHERE id = ?").bind(id).run();
}

export interface ProgressState { done: boolean; done_count: number; lesson_count: number; pct: number }

export async function toggleProgress(
  user: { id: string; role?: number }, lessonId: string,
): Promise<ProgressState> {
  // P0: active member + real lesson in a published course they can access.
  // Invented lesson ids must never mint progress/points.
  await assertActiveMember(user);
  const userId = user.id;
  const db = await getDb();
  const lesson = await db.prepare(
    `SELECT l.course_id, l.module_id, l.gate_tier, l.gate_level, l.gate_mode,
            c.gate_tier AS c_gate_tier, c.gate_level AS c_gate_level, c.gate_mode AS c_gate_mode,
            m.gate_tier AS m_gate_tier, m.gate_level AS m_gate_level, m.gate_mode AS m_gate_mode
     FROM community_lessons l
     JOIN community_courses c ON c.id = l.course_id
     LEFT JOIN community_modules m ON m.id = l.module_id
     WHERE l.id = ? AND l.community_id = ? AND c.community_id = ? AND c.status = 'published'`,
  ).bind(lessonId, COMMUNITY_ID, COMMUNITY_ID)
    .first<any>();
  if (!lesson) throw new Error("Lesson not found");
  const existing = await db
    .prepare("SELECT 1 AS x FROM community_progress WHERE user_id = ? AND lesson_id = ?")
    .bind(userId, lessonId)
    .first<{ x: number }>();
  if (existing) {
    await db.prepare("DELETE FROM community_progress WHERE user_id = ? AND lesson_id = ?")
      .bind(userId, lessonId).run();
  } else {
    await assertPlanCanWrite(userId, user.role ?? 0);
    if (!canRoleNumber(user.role, "gate.view")) {
      const ctx = await gateContext(userId);
      const gate = resolveGate([
        { gate_tier: lesson.c_gate_tier, gate_level: lesson.c_gate_level, gate_mode: lesson.c_gate_mode },
        { gate_tier: lesson.m_gate_tier, gate_level: lesson.m_gate_level, gate_mode: lesson.m_gate_mode },
        { gate_tier: lesson.gate_tier, gate_level: lesson.gate_level, gate_mode: lesson.gate_mode },
      ], { loggedIn: true, activeMember: ctx.activeMember, tier: ctx.tier, level: ctx.level,
           override: ctx.overrides.has(`course:${lesson.course_id}`) || ctx.overrides.has(`lesson:${lessonId}`) });
      if (!gate.allowed) throw new Error("This course is for a higher tier");
    }
    await db.prepare("INSERT INTO community_progress (user_id, lesson_id, completed_at) VALUES (?, ?, ?)")
      .bind(userId, lessonId, new Date().toISOString()).run();
  }
  // Course totals so the lesson page can update bar/%/sidebar in place.
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM community_lessons l WHERE l.course_id = cur.course_id) AS lesson_count,
         (SELECT COUNT(*) FROM community_progress p
            JOIN community_lessons l ON l.id = p.lesson_id
           WHERE p.user_id = ? AND l.course_id = cur.course_id) AS done_count
       FROM community_lessons cur WHERE cur.id = ?`,
    )
    .bind(userId, lessonId)
    .first<{ lesson_count: number; done_count: number }>();
  await onLessonToggled(userId, lessonId, !existing);
  const lesson_count = row?.lesson_count ?? 0;
  const done_count = row?.done_count ?? 0;
  return {
    done: !existing,
    done_count,
    lesson_count,
    pct: lesson_count ? Math.round((done_count / lesson_count) * 100) : 0,
  };
}

export interface ModuleSummary extends ModuleRow { lesson_count: number }

export async function listModules(
  courseId: string, opts: { search?: string; limit?: number; offset?: number } = {},
): Promise<ModuleSummary[]> {
  const db = await getDb();
  const q = (opts.search ?? "").trim().toLowerCase();
  const search = q
    ? { sql: " AND LOWER(m.title) LIKE ? ESCAPE '\\'", binds: [`%${escapeLike(q)}%`] }
    : { sql: "", binds: [] as string[] };
  const limit = limitClause(opts);
  const rows = await db
    .prepare(
      `SELECT m.id, m.course_id, m.title, m.gate_tier, m.gate_level, m.gate_mode,
              (SELECT COUNT(*) FROM community_lessons l WHERE l.module_id = m.id) AS lesson_count
       FROM community_modules m WHERE m.course_id = ?${search.sql}
       ORDER BY m.sort_order, m.created_at, m.id${limit.sql}`,
    )
    .bind(courseId, ...search.binds, ...limit.binds)
    .all<ModuleSummary>();
  return rows.results ?? [];
}

/** Paged modules (pattern B): clamped page + honest total. */
export async function listModulesPage(
  courseId: string, q: { page?: number; page_size?: number; search?: string } = {},
): Promise<{ modules: ModuleSummary[]; total: number; page: number; pages: number; page_size: number; hasMore: boolean }> {
  const db = await getDb();
  const search = (q.search ?? "").trim().toLowerCase();
  const clause = search ? " AND LOWER(m.title) LIKE ? ESCAPE '\\'" : "";
  const totalRow = await db.prepare(
    `SELECT COUNT(*) AS n FROM community_modules m WHERE m.course_id = ?${clause}`,
  ).bind(courseId, ...(search ? [`%${escapeLike(search)}%`] : [])).first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  const meta = pageMeta(total, q.page ?? 1, clampLimit(q.page_size, { default: 50, max: 100 }));
  const modules = await listModules(courseId,
    { search: q.search, limit: meta.perPage, offset: meta.offset });
  return { modules, total, page: meta.page, pages: meta.pages,
           page_size: meta.perPage, hasMore: meta.hasNext };
}

export async function createModule(courseId: string, title: string): Promise<{ id: string }> {
  const db = await getDb();
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO community_modules (id, community_id, course_id, title, sort_order, created_at)
       VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_modules WHERE course_id = ?), ?)`,
    )
    .bind(id, COMMUNITY_ID, courseId, title, courseId, new Date().toISOString())
    .run();
  return { id };
}

export async function updateLesson(
  id: string,
  input: { title: string; body_pt?: string; video_url?: string; module_id?: string; bloom?: BloomLevel | null;
    teaser_mode?: TeaserMode | null },
): Promise<void> {
  assertLessonUrls(input.body_pt, input.video_url);
  // Throws on invalid/oversized PT BEFORE any write: the stored body
  // is never overwritten with empty behind a success toast.
  const rich = normalizeLessonBody(input.body_pt);
  const db = await getDb();
  const video = canonicalLessonVideoUrl(input.video_url);
  // Preserve: re-save with the same plain URL and no aspect signal
  // must not silently erase a stored 9/16 (Manage/MCP re-saves).
  if (!video.aspect && video.url) {
    const old = await db.prepare(
      "SELECT video_url, video_aspect FROM community_lessons WHERE id = ?",
    ).bind(id).first<{ video_url: string; video_aspect: string }>();
    if (old && old.video_url === video.url) video.aspect = old.video_aspect as typeof video.aspect;
  }
  await db.prepare(`UPDATE community_lessons SET title = ?, body = ?, body_pt = ?, video_url = ?, video_aspect = ?, module_id = ?,
      bloom = CASE WHEN ? THEN ? ELSE bloom END,
      teaser_mode = CASE WHEN ? THEN ? ELSE teaser_mode END WHERE id = ?`)
    .bind(input.title, rich.body, rich.body_pt, video.url, video.aspect, input.module_id || null,
      input.bloom === undefined ? 0 : 1, normalizeBloom(input.bloom),
      // Lesson teaser: undefined keeps, explicit null = inherit course.
      input.teaser_mode === undefined ? 0 : 1,
      normalizeTeaserMode(input.teaser_mode), id).run();
}

// Duplicate a course (draft copy, modules+lessons copied, no progress).
export async function duplicateCourse(id: string): Promise<{ id: string } | null> {
  const db = await getDb();
  const src = await db.prepare("SELECT * FROM community_courses WHERE id = ?").bind(id).first<any>();
  if (!src) return null;
  const newId = crypto.randomUUID(); const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO community_courses (id, community_id, title, description, description_pt, cover_url, gate_tier, gate_level, gate_mode, sort_order, status, created_at, outcome, prerequisite_course_id, bloom, teaser_mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_courses WHERE community_id = ?), 'draft', ?, ?, ?, ?, ?)`,
  ).bind(newId, COMMUNITY_ID, `${src.title} (copy)`, src.description, src.description_pt ?? "", src.cover_url,
    src.gate_tier ?? null, src.gate_level ?? 0, src.gate_mode ?? "custom", COMMUNITY_ID, now,
    src.outcome ?? "", src.prerequisite_course_id ?? null, src.bloom ?? null,
    normalizeTeaserMode(src.teaser_mode) ?? "first_paragraph").run();
  await db.prepare(
    `INSERT OR IGNORE INTO community_category_assignments (community_id, category_id, target_kind, target_id)
     SELECT community_id, category_id, 'course', ? FROM community_category_assignments
      WHERE target_kind = 'course' AND target_id = ?`,
  ).bind(newId, id).run();
  const mods = (await db.prepare("SELECT * FROM community_modules WHERE course_id = ? ORDER BY sort_order, created_at").bind(id).all<any>()).results ?? [];
  const modMap = new Map<string, string>();
  for (const m of mods) {
    const mid = crypto.randomUUID(); modMap.set(m.id, mid);
    await db.prepare("INSERT INTO community_modules (id, community_id, course_id, title, gate_tier, gate_level, gate_mode, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(mid, COMMUNITY_ID, newId, m.title, m.gate_tier ?? null, m.gate_level ?? 0, m.gate_mode ?? "inherit", m.sort_order, now).run();
  }
  const less = (await db.prepare("SELECT * FROM community_lessons WHERE course_id = ? ORDER BY sort_order, created_at").bind(id).all<any>()).results ?? [];
  for (const l of less) {
    await db.prepare(
      `INSERT INTO community_lessons (id, community_id, course_id, module_id, title, body, body_pt, video_url, video_aspect, bloom, teaser_mode, gate_tier, gate_level, gate_mode, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), COMMUNITY_ID, newId, l.module_id ? modMap.get(l.module_id) ?? null : null,
      l.title, l.body, l.body_pt ?? "", l.video_url, l.video_aspect, l.bloom, normalizeTeaserMode(l.teaser_mode),
      l.gate_tier ?? null, l.gate_level ?? 0, l.gate_mode ?? "inherit", l.sort_order, now).run();
  }
  return { id: newId };
}

export async function duplicateLesson(id: string): Promise<{ id: string; course_id: string } | null> {
  const db = await getDb();
  const src = await db.prepare("SELECT * FROM community_lessons WHERE id = ?").bind(id).first<any>();
  if (!src) return null;
  const newId = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO community_lessons (id, community_id, course_id, module_id, title, body, body_pt, video_url, video_aspect, gate_tier, gate_level, gate_mode, sort_order, created_at, bloom, teaser_mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_lessons WHERE course_id = ?), ?, ?, ?)`,
  ).bind(newId, COMMUNITY_ID, src.course_id, src.module_id, `${src.title} (copy)`,
    src.body, src.body_pt ?? "", src.video_url, src.video_aspect ?? "", src.gate_tier ?? null, src.gate_level ?? 0, src.gate_mode ?? "inherit", src.course_id, new Date().toISOString(), src.bloom ?? null, normalizeTeaserMode(src.teaser_mode)).run();
  return { id: newId, course_id: src.course_id };
}

// Gate Stage 5: staff resource search for Tiptap mention picker.
// Pagination phase 3: balanced per kind — each kind fetches limit+1,
// hits interleave round-robin, so courses/modules/lessons can no
// longer starve posts/events/quests out of the cap. `hasMore` on
// every hit = more matches exist than shown ("refine search" hint);
// it rides on hits because the return shape stays ResourceHit[]
// (manage-routes returns it verbatim).
export interface ResourceHit {
  kind: string; id: string; title: string; href: string; gate: string;
  hasMore?: boolean;
}
export async function searchResources(
  query: string, opts: { limit?: number } = {},
): Promise<ResourceHit[]> {
  const db = await getDb();
  const limit = clampLimit(opts.limit, { default: 20, max: 50 });
  const raw = query.trim();
  const like = raw ? `%${escapeLike(raw.toLowerCase())}%` : "%";
  const fetchN = limit + 1; // +1 per kind detects "more" honestly
  const kindQueries = [
    `SELECT id, title, gate_tier, gate_level FROM community_courses
      WHERE community_id = ? AND (LOWER(title) LIKE ? ESCAPE '\\' OR id = ?) ORDER BY title, id LIMIT ?`,
    `SELECT m.id, m.title, m.course_id FROM community_modules m
      JOIN community_courses c ON c.id = m.course_id
      WHERE c.community_id = ? AND (LOWER(m.title) LIKE ? ESCAPE '\\' OR m.id = ?) ORDER BY m.title, m.id LIMIT ?`,
    `SELECT l.id, l.title, l.course_id, l.gate_tier, l.gate_level FROM community_lessons l
      JOIN community_courses c ON c.id = l.course_id
      WHERE c.community_id = ? AND (LOWER(l.title) LIKE ? ESCAPE '\\' OR l.id = ?) ORDER BY l.title, l.id LIMIT ?`,
    `SELECT p.id, p.title, p.gate_tier, p.gate_level,
        c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level
      FROM community_posts p LEFT JOIN community_categories c ON c.id = p.category_id
      WHERE p.community_id = ? AND p.status = 'published' AND (LOWER(p.title) LIKE ? ESCAPE '\\' OR p.id = ?)
      ORDER BY p.created_at DESC, p.id DESC LIMIT ?`,
    `SELECT id, title, gate_tier, gate_level FROM community_events
      WHERE community_id = ? AND (LOWER(title) LIKE ? ESCAPE '\\' OR id = ?) ORDER BY starts_at DESC, id DESC LIMIT ?`,
    `SELECT id, title, gate_tier, gate_level FROM community_quests
      WHERE community_id = ? AND (LOWER(title) LIKE ? ESCAPE '\\' OR id = ?) ORDER BY created_at DESC, id DESC LIMIT ?`,
  ];
  const [courses, modules, lessons, posts, events, quests] = await Promise.all(
    kindQueries.map((sql) => db.prepare(sql).bind(COMMUNITY_ID, like, raw, fetchN).all<any>()),
  );
  const { coursePath, modulePath, lessonPath, COMMUNITY_PATH } = await import("./constants");
  const byKind: ResourceHit[][] = [
    (courses.results ?? []).map((r: any) => ({ kind: "course", id: r.id, title: r.title, href: coursePath(r.id), gate: gateLabel({ tier: r.gate_tier ?? "member", level: r.gate_level ?? 0 }) })),
    (modules.results ?? []).map((r: any) => ({ kind: "module", id: r.id, title: r.title, href: modulePath(r.course_id, r.id), gate: "Module" })),
    (lessons.results ?? []).map((r: any) => ({ kind: "lesson", id: r.id, title: r.title, href: lessonPath(r.course_id, r.id), gate: r.gate_tier ? gateLabel({ tier: r.gate_tier, level: r.gate_level ?? 0 }) : "Inherits" })),
    (posts.results ?? []).map((r: any) => ({ kind: "post", id: r.id, title: r.title, href: `${COMMUNITY_PATH}/feed/${encodeURIComponent(r.id)}`, gate: gateLabel(postGate(r)) })),
    (events.results ?? []).map((r: any) => ({ kind: "event", id: r.id, title: r.title, href: `${COMMUNITY_PATH}/calendar`, gate: gateLabel(gateForResource(r)) })),
    (quests.results ?? []).map((r: any) => ({ kind: "quest", id: r.id, title: r.title, href: `${COMMUNITY_PATH}/quests`, gate: gateLabel(gateForResource(r)) })),
  ];
  const fetched = byKind.reduce((n, hits) => n + hits.length, 0);
  // Round-robin: one hit per kind per round until the cap; a single
  // matching kind still fills the whole cap.
  const out: ResourceHit[] = [];
  for (let round = 0; out.length < limit; round++) {
    let added = false;
    for (const hits of byKind) {
      if (round < hits.length && out.length < limit) { out.push(hits[round]); added = true; }
    }
    if (!added) break;
  }
  const hasMore = fetched > out.length;
  return hasMore ? out.map((h) => ({ ...h, hasMore: true })) : out;
}

// Which mention targets are locked for this reader? Unified gate for
// every kind (post inherits its category). Title-only, no body leak.
export async function mentionLocks(
  mentions: { kind: string; id: string }[],
  viewer: { loggedIn: boolean; activeMember: boolean; tier: string | null; level: number; staff: boolean;
    overrides?: ReadonlySet<string> },
): Promise<Set<string>> {
  const locked = new Set<string>();
  if (!mentions.length || viewer.staff) return locked;
  const db = await getDb();
  for (const m of mentions) {
    const key = `${m.kind}:${m.id}`;
    if (locked.has(key)) continue;
    // Per-resource override unlocks the chip exactly as it unlocks
    // the resource itself (course override also covers its lessons,
    // matching the course page gate).
    if (viewer.overrides?.has(key)) continue;
    let allowed = true;
    if (m.kind === "course" || m.kind === "module" || m.kind === "lesson") {
      const row = m.kind === "course"
        ? await db.prepare("SELECT gate_tier, gate_level, gate_mode FROM community_courses WHERE id = ?").bind(m.id).first<any>()
        : m.kind === "module"
          ? await db.prepare(`SELECT m.gate_tier, m.gate_level, m.gate_mode,
              c.gate_tier AS c_tier, c.gate_level AS c_level, c.gate_mode AS c_mode
              FROM community_modules m JOIN community_courses c ON c.id = m.course_id WHERE m.id = ?`).bind(m.id).first<any>()
          : await db.prepare(`SELECT l.course_id, l.gate_tier, l.gate_level, l.gate_mode,
              m.gate_tier AS m_tier, m.gate_level AS m_level, m.gate_mode AS m_mode,
              c.gate_tier AS c_tier, c.gate_level AS c_level, c.gate_mode AS c_mode
              FROM community_lessons l JOIN community_courses c ON c.id = l.course_id
              LEFT JOIN community_modules m ON m.id = l.module_id WHERE l.id = ?`).bind(m.id).first<any>();
      if (!row) { locked.add(key); continue; }
      if (row.course_id && viewer.overrides?.has(`course:${row.course_id}`)) continue;
      const chain = [
        { gate_tier: row.c_tier ?? row.gate_tier, gate_level: row.c_level ?? row.gate_level, gate_mode: row.c_mode ?? row.gate_mode },
        ...(row.m_tier !== undefined ? [{ gate_tier: row.m_tier, gate_level: row.m_level, gate_mode: row.m_mode }] : []),
        ...(m.kind !== "course" ? [{ gate_tier: row.gate_tier, gate_level: row.gate_level, gate_mode: row.gate_mode }] : []),
      ];
      allowed = resolveGate(chain as any, { ...viewer, tier: viewer.tier ?? "", override: false }).allowed;
    } else if (m.kind === "event" || m.kind === "quest") {
      const table = m.kind === "event" ? "community_events" : "community_quests";
      const row = await db.prepare(
        `SELECT gate_tier, gate_level FROM ${table} WHERE id = ?`,
      ).bind(m.id).first<any>();
      if (!row) { locked.add(key); continue; }
      allowed = resolveEffectiveGate(gateForResource(row),
        { ...viewer, tier: viewer.tier ?? "", override: false }).allowed;
    } else if (m.kind === "post") {
      const row = await db.prepare(
        `SELECT p.gate_tier, p.gate_level, c.gate_tier AS category_gate_tier,
                c.gate_level AS category_gate_level
         FROM community_posts p LEFT JOIN community_categories c ON c.id = p.category_id
         WHERE p.id = ? AND p.status = 'published'`,
      ).bind(m.id).first<any>();
      if (!row) { locked.add(key); continue; }
      allowed = resolveEffectiveGate(postGate(row),
        { ...viewer, tier: viewer.tier ?? "", override: false }).allowed;
    }
    if (!allowed) locked.add(key);
  }
  return locked;
}

/** One lesson with its course/module rows, for gate resolution outside the
 *  course page (MCP get_lesson). Body is fetched separately, after gate. */
export async function getLessonWithCourse(lessonId: string): Promise<{
  lesson: LessonRow; course: CourseRow; module: ModuleRow | null;
} | null> {
  const db = await getDb();
  const lesson = await db.prepare(
    `SELECT id, course_id, module_id, title, video_url, video_aspect, bloom, teaser_mode, gate_tier, gate_level, gate_mode, 0 AS done
     FROM community_lessons WHERE id = ?`,
  ).bind(lessonId).first<LessonRow>();
  if (!lesson) return null;
  const lessonRow = withLessonDone(lesson);
  const course = await db.prepare(
    `SELECT id, title, description, description_pt, cover_url, gate_tier, gate_level, gate_mode, status,
            sort_order, outcome, prerequisite_course_id, bloom, teaser_mode, 0 AS lesson_count, 0 AS done_count, 0 AS completions
     FROM community_courses WHERE id = ? AND community_id = ?`,
  ).bind(lesson.course_id, COMMUNITY_ID).first<CourseRow>();
  if (!course) return null;
  const module = lesson.module_id
    ? await db.prepare(
        "SELECT id, course_id, title, gate_tier, gate_level, gate_mode FROM community_modules WHERE id = ?",
      ).bind(lesson.module_id).first<ModuleRow>()
    : null;
  return { lesson: lessonRow, course, module: module ?? null };
}
