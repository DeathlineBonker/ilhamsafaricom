// Classroom data door (Slice 5).
import { COMMUNITY_ID } from "./constants";
import type { CourseRow, LessonRow, TierSlot } from "./rules";
import { getDb } from "./store";

export async function listCourses(userId: string | null): Promise<CourseRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT c.id, c.title, c.description, c.required_tier,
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
      `SELECT l.id, l.course_id, l.title, l.body, l.video_url,
              EXISTS(SELECT 1 FROM community_progress p WHERE p.lesson_id = l.id AND p.user_id = ?) AS done
       FROM community_lessons l WHERE l.course_id = ?
       ORDER BY l.sort_order, l.created_at`,
    )
    .bind(userId ?? "", courseId)
    .all<LessonRow>();
  return rows.results ?? [];
}

export async function createCourse(input: {
  title: string; description?: string; required_tier: TierSlot;
}): Promise<CourseRow[]> {
  const db = await getDb();
  await db
    .prepare(
      `INSERT INTO community_courses (id, community_id, title, description, required_tier, sort_order, status, created_at)
       VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_courses WHERE community_id = ?), 'published', ?)`,
    )
    .bind(crypto.randomUUID(), COMMUNITY_ID, input.title, input.description ?? "", input.required_tier, COMMUNITY_ID, new Date().toISOString())
    .run();
  return listCourses(null);
}

export async function deleteCourse(id: string): Promise<CourseRow[]> {
  const db = await getDb();
  await db.prepare("DELETE FROM community_lessons WHERE course_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_courses WHERE id = ?").bind(id).run();
  return listCourses(null);
}

export async function createLesson(input: {
  course_id: string; title: string; body?: string; video_url?: string;
}): Promise<LessonRow[]> {
  const db = await getDb();
  await db
    .prepare(
      `INSERT INTO community_lessons (id, community_id, course_id, title, body, video_url, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM community_lessons WHERE course_id = ?), ?)`,
    )
    .bind(crypto.randomUUID(), COMMUNITY_ID, input.course_id, input.title, input.body ?? "", input.video_url ?? "", input.course_id, new Date().toISOString())
    .run();
  return listLessons(input.course_id, null);
}

export async function deleteLesson(id: string): Promise<void> {
  const db = await getDb();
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
