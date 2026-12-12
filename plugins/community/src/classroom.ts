// Classroom data door (Slice 5).
import { COMMUNITY_ID } from "./constants";
import type { CourseRow, LessonRow, ModuleRow, TierSlot } from "./rules";
import { getDb } from "./store";

export async function listCourses(userId: string | null): Promise<CourseRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT c.id, c.title, c.description, c.cover_url, c.required_tier, c.status, c.sort_order,
              (SELECT COUNT(*) FROM community_progress p3 JOIN community_lessons l3 ON l3.id = p3.lesson_id WHERE l3.course_id = c.id) AS completions,
              (SELECT COUNT(*) FROM community_lessons l WHERE l.course_id = c.id) AS lesson_count,
              (SELECT COUNT(*) FROM community_progress p
                 JOIN community_lessons l2 ON l2.id = p.lesson_id
                WHERE l2.course_id = c.id AND p.user_id = ?) AS done_count
       FROM community_courses c
       WHERE c.community_id = ? AND c.status = 'published'
       ORDER BY c.sort_order, c.created_at`,
    )
    .bind(userId ?? "", COMMUNITY_ID)
    .all<CourseRow>();
  return rows.results ?? [];
}

export async function getCourse(id: string, userId: string | null): Promise<CourseRow | null> {
  const courses = await listCourses(userId);
  return courses.find((c) => c.id === id) ?? null;
}

export async function listLessons(courseId: string, userId: string | null): Promise<LessonRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT l.id, l.course_id, l.module_id, l.title, l.body, l.body_json, l.video_url,
              EXISTS(SELECT 1 FROM community_progress p WHERE p.lesson_id = l.id AND p.user_id = ?) AS done
       FROM community_lessons l WHERE l.course_id = ?
       ORDER BY l.sort_order, l.created_at`,
    )
    .bind(userId ?? "", courseId)
    .all<LessonRow>();
  return rows.results ?? [];
}

export async function createCourse(input: {
  title: string; description?: string; required_tier: TierSlot; cover_url?: string; status?: string;
}): Promise<CourseRow[]> {
  const db = await getDb();
  await db
    .prepare(
      `INSERT INTO community_courses (id, community_id, title, description, cover_url, required_tier, sort_order, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_courses WHERE community_id = ?), ?, ?)`,
    )
    .bind(crypto.randomUUID(), COMMUNITY_ID, input.title, input.description ?? "", input.cover_url ?? "", input.required_tier, COMMUNITY_ID, input.status ?? "published", new Date().toISOString())
    .run();
  return listCourses(null);
}

export async function deleteCourse(id: string): Promise<CourseRow[]> {
  const db = await getDb();
  // No orphans: progress, lessons, and modules go with the course.
  await db.prepare(
    "DELETE FROM community_progress WHERE lesson_id IN (SELECT id FROM community_lessons WHERE course_id = ?)",
  ).bind(id).run();
  await db.prepare("DELETE FROM community_lessons WHERE course_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_modules WHERE course_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_courses WHERE id = ?").bind(id).run();
  return listCoursesAdmin();
}

// Admin list: every status, with completion stats (Admin Depth B).
export async function listCoursesAdmin(): Promise<CourseRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT c.id, c.title, c.description, c.cover_url, c.required_tier, c.status, c.sort_order,
              (SELECT COUNT(*) FROM community_lessons l WHERE l.course_id = c.id) AS lesson_count,
              0 AS done_count,
              (SELECT COUNT(*) FROM community_progress p
                 JOIN community_lessons l2 ON l2.id = p.lesson_id
                WHERE l2.course_id = c.id) AS completions
       FROM community_courses c WHERE c.community_id = ?
       ORDER BY c.sort_order, c.created_at`,
    )
    .bind(COMMUNITY_ID)
    .all<CourseRow>();
  return rows.results ?? [];
}

export async function getCourseAdmin(id: string): Promise<CourseRow | null> {
  const courses = await listCoursesAdmin();
  return courses.find((c) => c.id === id) ?? null;
}

export async function updateCourse(
  id: string,
  input: { title: string; description?: string; required_tier: TierSlot; cover_url?: string; status?: string },
): Promise<CourseRow[]> {
  const db = await getDb();
  await db
    .prepare("UPDATE community_courses SET title = ?, description = ?, required_tier = ?, cover_url = ?, status = COALESCE(?, status) WHERE id = ?")
    .bind(input.title, input.description ?? "", input.required_tier, input.cover_url ?? "", input.status ?? null, id)
    .run();
  return listCoursesAdmin();
}

// Pure: new id order after moving one item up/down. Unit-tested.
export function movedOrder(ids: string[], id: string, direction: "up" | "down"): string[] {
  const i = ids.indexOf(id);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= ids.length) return ids;
  const next = [...ids];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

const REORDER_TABLES = {
  course: { table: "community_courses", scope: "community_id" },
  module: { table: "community_modules", scope: "course_id" },
  lesson: { table: "community_lessons", scope: "course_id" },
} as const;

export async function reorder(
  target: "course" | "module" | "lesson",
  targetId: string,
  direction: "up" | "down",
  courseId?: string,
): Promise<void> {
  const db = await getDb();
  const cfg = REORDER_TABLES[target];
  const scopeValue = target === "course" ? COMMUNITY_ID : (courseId ?? "");
  const rows = await db
    .prepare(`SELECT id FROM ${cfg.table} WHERE ${cfg.scope} = ? ORDER BY sort_order, created_at`)
    .bind(scopeValue)
    .all<{ id: string }>();
  const order = movedOrder((rows.results ?? []).map((r) => r.id), targetId, direction);
  for (let i = 0; i < order.length; i++) {
    await db.prepare(`UPDATE ${cfg.table} SET sort_order = ? WHERE id = ?`).bind(i, order[i]).run();
  }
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
  course_id: string; module_id?: string; title: string; body?: string; body_json?: string; video_url?: string;
}): Promise<LessonRow[]> {
  const db = await getDb();
  await db
    .prepare(
      `INSERT INTO community_lessons (id, community_id, course_id, module_id, title, body, body_json, video_url, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_lessons WHERE course_id = ?), ?)`,
    )
    .bind(crypto.randomUUID(), COMMUNITY_ID, input.course_id, input.module_id ?? null, input.title, input.body ?? "", input.body_json ?? "", input.video_url ?? "", input.course_id, new Date().toISOString())
    .run();
  return listLessons(input.course_id, null);
}

export async function deleteLesson(id: string): Promise<void> {
  const db = await getDb();
  await db.prepare("DELETE FROM community_progress WHERE lesson_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_lessons WHERE id = ?").bind(id).run();
}

export async function toggleProgress(userId: string, lessonId: string): Promise<boolean> {
  const db = await getDb();
  const existing = await db
    .prepare("SELECT 1 AS x FROM community_progress WHERE user_id = ? AND lesson_id = ?")
    .bind(userId, lessonId)
    .first<{ x: number }>();
  if (existing) {
    await db.prepare("DELETE FROM community_progress WHERE user_id = ? AND lesson_id = ?")
      .bind(userId, lessonId).run();
    return false;
  }
  await db.prepare("INSERT INTO community_progress (user_id, lesson_id, completed_at) VALUES (?, ?, ?)")
    .bind(userId, lessonId, new Date().toISOString()).run();
  return true;
}

export async function listModules(courseId: string): Promise<ModuleRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare("SELECT id, course_id, title FROM community_modules WHERE course_id = ? ORDER BY sort_order, created_at")
    .bind(courseId)
    .all<ModuleRow>();
  return rows.results ?? [];
}

export async function createModule(courseId: string, title: string): Promise<ModuleRow[]> {
  const db = await getDb();
  await db
    .prepare(
      `INSERT INTO community_modules (id, community_id, course_id, title, sort_order, created_at)
       VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_modules WHERE course_id = ?), ?)`,
    )
    .bind(crypto.randomUUID(), COMMUNITY_ID, courseId, title, courseId, new Date().toISOString())
    .run();
  return listModules(courseId);
}

export async function updateLesson(
  id: string,
  input: { title: string; body_json?: string; video_url?: string; module_id?: string },
): Promise<void> {
  const db = await getDb();
  await db.prepare("UPDATE community_lessons SET title = ?, body_json = ?, video_url = ?, module_id = ? WHERE id = ?")
    .bind(input.title, input.body_json ?? "", input.video_url ?? "", input.module_id || null, id).run();
}

// Duplicate a course (draft copy, modules+lessons copied, no progress).
export async function duplicateCourse(id: string): Promise<CourseRow[]> {
  const db = await getDb();
  const src = await db.prepare("SELECT * FROM community_courses WHERE id = ?").bind(id).first<any>();
  if (!src) return listCoursesAdmin();
  const newId = crypto.randomUUID(); const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO community_courses (id, community_id, title, description, cover_url, required_tier, sort_order, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_courses WHERE community_id = ?), 'draft', ?)`,
  ).bind(newId, COMMUNITY_ID, `${src.title} (copy)`, src.description, src.cover_url, src.required_tier, COMMUNITY_ID, now).run();
  const mods = (await db.prepare("SELECT * FROM community_modules WHERE course_id = ? ORDER BY sort_order, created_at").bind(id).all<any>()).results ?? [];
  const modMap = new Map<string, string>();
  for (const m of mods) {
    const mid = crypto.randomUUID(); modMap.set(m.id, mid);
    await db.prepare("INSERT INTO community_modules (id, community_id, course_id, title, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(mid, COMMUNITY_ID, newId, m.title, m.sort_order, now).run();
  }
  const less = (await db.prepare("SELECT * FROM community_lessons WHERE course_id = ? ORDER BY sort_order, created_at").bind(id).all<any>()).results ?? [];
  for (const l of less) {
    await db.prepare(
      `INSERT INTO community_lessons (id, community_id, course_id, module_id, title, body, body_json, video_url, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), COMMUNITY_ID, newId, l.module_id ? modMap.get(l.module_id) ?? null : null,
      l.title, l.body, l.body_json, l.video_url, l.sort_order, now).run();
  }
  return listCoursesAdmin();
}

export async function duplicateLesson(id: string): Promise<CourseRow[]> {
  const db = await getDb();
  const src = await db.prepare("SELECT * FROM community_lessons WHERE id = ?").bind(id).first<any>();
  if (!src) return listCoursesAdmin();
  await db.prepare(
    `INSERT INTO community_lessons (id, community_id, course_id, module_id, title, body, body_json, video_url, sort_order, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_lessons WHERE course_id = ?), ?)`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, src.course_id, src.module_id, `${src.title} (copy)`,
    src.body, src.body_json, src.video_url, src.course_id, new Date().toISOString()).run();
  return listCoursesAdmin();
}
