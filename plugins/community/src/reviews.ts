// Slice 8: member reviews on About (Skool pattern). One review per member,
// editable by resubmitting; staff can hide from the dashboard.
import { COMMUNITY_ID } from "./constants";
import { assertActiveMember, getDb } from "./store";

export interface Review {
  id: string; user_id: string; author_name: string;
  rating: number; body: string; status: string; created_at: string;
}
export type ReviewSort = "top" | "recent";
export const reviewOrder = (sort: ReviewSort) =>
  sort === "top" ? "r.rating DESC, r.created_at DESC" : "r.created_at DESC";
export async function listReviews(includeHidden = false, sort: ReviewSort = "top"): Promise<{ reviews: Review[]; average: number; count: number }> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT r.id, r.user_id, COALESCE(p.display_name,'') AS author_name, r.rating, r.body, r.status, r.created_at
     FROM community_reviews r LEFT JOIN community_profiles p ON p.user_id = r.user_id
     WHERE r.community_id = ? ${includeHidden ? "" : "AND r.status = 'visible'"}
     ORDER BY ${reviewOrder(sort)} LIMIT 100`,
  ).bind(COMMUNITY_ID).all<Review>();
  const reviews = rows.results ?? [];
  const visible = reviews.filter((r) => r.status === "visible");
  const average = visible.length ? visible.reduce((s, r) => s + r.rating, 0) / visible.length : 0;
  return { reviews, average, count: visible.length };
}
export async function submitReview(user: { id: string; role?: number }, rating: number, body: string) {
  await assertActiveMember(user);
  const userId = user.id;
  const r = Math.round(rating);
  if (!(r >= 1 && r <= 5)) throw new Error("Rating must be 1-5");
  const text = body.trim().slice(0, 1000);
  const db = await getDb();
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO community_reviews (id, community_id, user_id, rating, body, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'visible', ?, ?)
     ON CONFLICT(community_id, user_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, updated_at = excluded.updated_at`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, userId, r, text, now, now).run();
  return { ok: true };
}
export async function setReviewStatus(id: string, status: "visible" | "hidden") {
  const db = await getDb();
  await db.prepare("UPDATE community_reviews SET status = ? WHERE id = ? AND community_id = ?")
    .bind(status, id, COMMUNITY_ID).run();
  return { id, status };
}
