// Slice 8: member reviews on About (Skool pattern). One review per member,
// editable by resubmitting; staff can hide from the dashboard.
import { COMMUNITY_ID } from "./constants";
import { assertActiveMember, getDb, logAdmin } from "./store";
import { normalizeRichBody } from "./portable";

export interface Review {
  id: string; user_id: string; author_name: string; author_avatar_url?: string;
  rating: number; body: string; body_pt?: string; status: string; created_at: string;
}
export type ReviewSort = "top" | "recent";
export const reviewOrder = (sort: ReviewSort) =>
  sort === "top" ? "r.rating DESC, r.created_at DESC" : "r.created_at DESC";
export const REVIEWS_PER_PAGE = 20;
export async function listReviews(includeHidden = false, sort: ReviewSort = "top", page = 1): Promise<{ reviews: Review[]; average: number; count: number; page: number; pages: number }> {
  const db = await getDb();
  const where = `r.community_id = ? ${includeHidden ? "" : "AND r.status = 'visible'"}`;
  const [agg, rows] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(AVG(rating),0) AS avg FROM community_reviews r WHERE r.community_id = ? AND r.status = 'visible'`)
      .bind(COMMUNITY_ID).first<{ n: number; avg: number }>(),
    db.prepare(
      `SELECT r.id, r.user_id, COALESCE(p.display_name,'') AS author_name,
              COALESCE(p.avatar_url,'') AS author_avatar_url, r.rating, r.body, r.body_pt, r.status, r.created_at
       FROM community_reviews r LEFT JOIN community_profiles p ON p.user_id = r.user_id
       WHERE ${where} ORDER BY ${reviewOrder(sort)}, r.id LIMIT ? OFFSET ?`,
    ).bind(COMMUNITY_ID, REVIEWS_PER_PAGE, (Math.max(1, page) - 1) * REVIEWS_PER_PAGE).all<Review>(),
  ]);
  const count = agg?.n ?? 0;
  return { reviews: rows.results ?? [], average: agg?.avg ?? 0, count,
    page: Math.max(1, page), pages: Math.max(1, Math.ceil(count / REVIEWS_PER_PAGE)) };
}
export async function submitReview(user: { id: string; role?: number }, rating: number, body: string, body_pt?: string) {
  await assertActiveMember(user);
  const userId = user.id;
  const r = Math.round(rating);
  if (!(r >= 1 && r <= 5)) throw new Error("Rating must be 1-5");
  const rich = normalizeRichBody(body.trim().slice(0, 1000), body_pt, "member"); const text = rich.body.slice(0, 1000);
  const db = await getDb();
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO community_reviews (id, community_id, user_id, rating, body, body_pt, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'visible', ?, ?)
     ON CONFLICT(community_id, user_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, body_pt = excluded.body_pt, updated_at = excluded.updated_at`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, userId, r, text, rich.body_pt, now, now).run();
  return { ok: true };
}
export async function setReviewStatus(id: string, status: "visible" | "hidden", actor = "admin", reason = "") {
  const db = await getDb();
  await db.prepare("UPDATE community_reviews SET status = ? WHERE id = ? AND community_id = ?")
    .bind(status, id, COMMUNITY_ID).run();
  await logAdmin(actor, `review.${status}`, id, "", reason);
  return { id, status };
}
