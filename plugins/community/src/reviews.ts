// Slice 8: member reviews on About (Skool pattern). One review per member,
// editable by resubmitting; staff can hide from the dashboard.
import { COMMUNITY_ID } from "./constants";
import { assertActiveMember, getDb, logAdmin } from "./store";
import { normalizeRichBody } from "./portable";
import { mentionNamesRecord, resolveMemberMentions } from "./member-mentions";
import {
  cursorAfterDesc, decodeCursor, encodeCursor, pageMeta,
} from "../../../src/lib/pagination";

export interface Review {
  id: string; user_id: string; author_name: string; author_avatar_url?: string;
  rating: number; body: string; body_pt?: string; status: string; created_at: string;
  mention_names?: Record<string, string | null>;
}
export type ReviewSort = "top" | "recent";
// Stable order ending in the unique tie-breaker (pagination phase 1).
export const reviewOrder = (sort: ReviewSort) =>
  sort === "top"
    ? "r.rating DESC, r.created_at DESC, r.id DESC"
    : "r.created_at DESC, r.id DESC";
export const REVIEWS_PER_PAGE = 20;

const REVIEW_SELECT = `SELECT r.id, r.user_id, COALESCE(p.display_name,'') AS author_name,
            COALESCE(p.avatar_url,'') AS author_avatar_url, r.rating, r.body, r.body_pt, r.status, r.created_at
     FROM community_reviews r LEFT JOIN community_profiles p ON p.user_id = r.user_id`;

/** Manage list (pattern B): offset page, clamped, count includes
 *  hidden rows so the pager total matches what staff can reach.
 *  `count` stays the visible-only public count for the average line;
 *  `total` is the reachable-row count for this list. */
export async function listReviews(includeHidden = false, sort: ReviewSort = "top", page = 1): Promise<{ reviews: Review[]; average: number; count: number; total: number; page: number; pages: number; hasMore: boolean }> {
  const db = await getDb();
  const where = `r.community_id = ? ${includeHidden ? "" : "AND r.status = 'visible'"}`;
  const [agg, totalRow] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(AVG(rating),0) AS avg FROM community_reviews r WHERE r.community_id = ? AND r.status = 'visible'`)
      .bind(COMMUNITY_ID).first<{ n: number; avg: number }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM community_reviews r WHERE ${where}`)
      .bind(COMMUNITY_ID).first<{ n: number }>(),
  ]);
  const meta = pageMeta(totalRow?.n ?? 0, page, REVIEWS_PER_PAGE);
  const rows = await db.prepare(
    `${REVIEW_SELECT} WHERE ${where} ORDER BY ${reviewOrder(sort)} LIMIT ? OFFSET ?`,
  ).bind(COMMUNITY_ID, meta.perPage, meta.offset).all<Review>();
  const reviews = rows.results ?? [];
  // Manage render needs live mention labels; public About renders via
  // RichBody (its own lookup), so only the admin list pays for this.
  if (includeHidden) {
    const names = await mentionNamesRecord(reviews.map((r) => r.body_pt)).catch(() => ({}));
    for (const r of reviews) r.mention_names = names;
  }
  return { reviews, average: agg?.avg ?? 0, count: agg?.n ?? 0,
    total: meta.total, page: meta.page, pages: meta.pages, hasMore: meta.hasNext };
}

/** About list (pattern A): cursor Load more until the last review —
 *  review 21+ is reachable, and a new review landing on top never
 *  duplicates or skips rows the reader is paging through. Broken
 *  cursor = first page. */
export async function listReviewsCursor(
  sort: ReviewSort = "top", cursor?: string | null,
): Promise<{ reviews: Review[]; average: number; count: number;
  hasMore: boolean; nextCursor: string | null }> {
  const db = await getDb();
  const key = decodeCursor(cursor);
  const after = sort === "top"
    ? cursorAfterDesc(["r.rating", "r.created_at", "r.id"],
        [key?.rating, key?.t, key?.id])
    : cursorAfterDesc(["r.created_at", "r.id"], [key?.t, key?.id]);
  const [agg, rows] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(AVG(rating),0) AS avg FROM community_reviews r WHERE r.community_id = ? AND r.status = 'visible'`)
      .bind(COMMUNITY_ID).first<{ n: number; avg: number }>(),
    db.prepare(
      `${REVIEW_SELECT} WHERE r.community_id = ? AND r.status = 'visible'
       ${after.sql ? `AND ${after.sql}` : ""}
       ORDER BY ${reviewOrder(sort)} LIMIT ?`,
    ).bind(COMMUNITY_ID, ...after.binds, REVIEWS_PER_PAGE + 1).all<Review>(),
  ]);
  const all = rows.results ?? [];
  const reviews = all.slice(0, REVIEWS_PER_PAGE);
  const last = reviews[reviews.length - 1];
  const hasMore = all.length > REVIEWS_PER_PAGE;
  return { reviews, average: agg?.avg ?? 0, count: agg?.n ?? 0, hasMore,
    nextCursor: hasMore && last
      ? encodeCursor(sort === "top"
          ? { rating: last.rating, t: last.created_at, id: last.id }
          : { t: last.created_at, id: last.id })
      : null };
}
export async function submitReview(user: { id: string; role?: number }, rating: number, body: string, body_pt?: string) {
  await assertActiveMember(user);
  const userId = user.id;
  const r = Math.round(rating);
  if (!(r >= 1 && r <= 5)) throw new Error("Rating must be 1-5");
  const rich = await resolveMemberMentions(
    normalizeRichBody(body.trim(), body_pt, "member"));
  if (rich.body.length > 1000)
    throw new Error("Review is too long — max 1,000 characters.");
  const text = rich.body;
  const db = await getDb();
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO community_reviews (id, community_id, user_id, rating, body, body_pt, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'visible', ?, ?)
     ON CONFLICT(community_id, user_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, body_pt = excluded.body_pt, updated_at = excluded.updated_at`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, userId, r, text, rich.body_pt, now, now).run();
  return { ok: true, body: text, body_pt: rich.body_pt, mention_names: rich.mentionNames };
}
export async function setReviewStatus(id: string, status: "visible" | "hidden", actor = "admin", reason = "") {
  const db = await getDb();
  await db.prepare("UPDATE community_reviews SET status = ? WHERE id = ? AND community_id = ?")
    .bind(status, id, COMMUNITY_ID).run();
  await logAdmin(actor, `review.${status}`, id, "", reason);
  return { id, status };
}
