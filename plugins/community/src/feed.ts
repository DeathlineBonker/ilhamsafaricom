// Feed data door (Slice 2). All feed SQL lives here; pages, the member API
// route, and plugin moderation routes call these functions only.
import { COMMUNITY_ID } from "./constants";
import {
  initialStatus,
  slugifyCategory,
  type Category,
  type CommentRow,
  type PostRow,
} from "./rules";
import { getDb } from "./store";

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();

export async function listCategories(): Promise<Category[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      "SELECT id, slug, label, sort_order FROM community_categories WHERE community_id = ? ORDER BY sort_order, label",
    )
    .bind(COMMUNITY_ID)
    .all<Category>();
  return rows.results ?? [];
}

export async function createCategory(label: string): Promise<Category[]> {
  const db = await getDb();
  const slug = slugifyCategory(label);
  if (!slug) throw new Error("Category label needs letters or numbers");
  await db
    .prepare(
      `INSERT OR IGNORE INTO community_categories (id, community_id, slug, label, sort_order)
       VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM community_categories WHERE community_id = ?))`,
    )
    .bind(uid(), COMMUNITY_ID, slug, label, COMMUNITY_ID)
    .run();
  return listCategories();
}

export async function deleteCategory(id: string): Promise<Category[]> {
  const db = await getDb();
  await db
    .prepare("UPDATE community_posts SET category_id = NULL WHERE category_id = ?")
    .bind(id)
    .run();
  await db.prepare("DELETE FROM community_categories WHERE id = ?").bind(id).run();
  return listCategories();
}

const POST_SELECT = `
  SELECT p.id, p.author_id, COALESCE(pr.display_name, '') AS author_name,
         c.slug AS category_slug, c.label AS category_label,
         p.title, p.body, p.status, p.pinned, p.created_at,
         (SELECT COUNT(*) FROM community_likes l WHERE l.target_type = 'post' AND l.target_id = p.id) AS like_count,
         (SELECT COUNT(*) FROM community_comments cm WHERE cm.post_id = p.id AND cm.status = 'published' AND cm.deleted_at IS NULL) AS comment_count,
         (SELECT MAX(cm.created_at) FROM community_comments cm WHERE cm.post_id = p.id AND cm.status = 'published' AND cm.deleted_at IS NULL) AS last_comment_at,
         (SELECT GROUP_CONCAT(name, '|') FROM (
            SELECT DISTINCT COALESCE(cp.display_name, 'Member') AS name
            FROM community_comments cm
            LEFT JOIN community_profiles cp ON cp.user_id = cm.author_id
            WHERE cm.post_id = p.id AND cm.status = 'published' AND cm.deleted_at IS NULL
            ORDER BY cm.created_at DESC LIMIT 5)) AS commenter_names
  FROM community_posts p
  LEFT JOIN community_profiles pr ON pr.user_id = p.author_id
  LEFT JOIN community_categories c ON c.id = p.category_id`;

export async function listPosts(
  categorySlug: string | null,
  page: number,
  perPage = 30,
): Promise<{ posts: PostRow[]; total: number }> {
  const db = await getDb();
  const where = categorySlug
    ? "p.community_id = ? AND p.status = 'published' AND p.deleted_at IS NULL AND c.slug = ?"
    : "p.community_id = ? AND p.status = 'published' AND p.deleted_at IS NULL";
  const binds = categorySlug ? [COMMUNITY_ID, categorySlug] : [COMMUNITY_ID];
  const count = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM community_posts p LEFT JOIN community_categories c ON c.id = p.category_id WHERE ${where}`,
    )
    .bind(...binds)
    .first<{ n: number }>();
  const rows = await db
    .prepare(
      `${POST_SELECT} WHERE ${where} ORDER BY p.pinned DESC, p.created_at DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, perPage, (page - 1) * perPage)
    .all<PostRow>();
  return { posts: rows.results ?? [], total: count?.n ?? 0 };
}

export async function getPost(id: string): Promise<PostRow | null> {
  const db = await getDb();
  return db
    .prepare(`${POST_SELECT} WHERE p.id = ? AND p.deleted_at IS NULL`)
    .bind(id)
    .first<PostRow>();
}

export async function listComments(postId: string): Promise<CommentRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT cm.id, cm.parent_id, cm.author_id, COALESCE(pr.display_name, '') AS author_name,
              cm.body, cm.status, cm.created_at,
              (SELECT COUNT(*) FROM community_likes l WHERE l.target_type = 'comment' AND l.target_id = cm.id) AS like_count
       FROM community_comments cm
       LEFT JOIN community_profiles pr ON pr.user_id = cm.author_id
       WHERE cm.post_id = ? AND cm.status = 'published' AND cm.deleted_at IS NULL
       ORDER BY cm.created_at ASC`,
    )
    .bind(postId)
    .all<CommentRow>();
  return rows.results ?? [];
}

// Banned/removed members lose write access; staff are never blocked here.
async function assertCanWrite(author: { id: string; role: number }): Promise<void> {
  if (author.role >= 20) return;
  const db = await getDb();
  const row = await db
    .prepare("SELECT status FROM community_memberships WHERE community_id = ? AND user_id = ?")
    .bind(COMMUNITY_ID, author.id)
    .first<{ status: string }>();
  if (row && row.status !== "active") throw new Error("Your membership is not active.");
}

// Community moderation setting (Admin Depth C): first_time | all | none.
async function moderationStatus(author: { id: string; role: number }): Promise<"published" | "pending"> {
  if (author.role >= 20) return "published";
  const db = await getDb();
  const row = await db
    .prepare("SELECT moderation_default FROM community WHERE id = ?")
    .bind(COMMUNITY_ID)
    .first<{ moderation_default: string }>();
  const mode = row?.moderation_default ?? "first_time";
  if (mode === "none") return "published";
  if (mode === "all") return "pending";
  return initialStatus(await memberTrust(author.id), author.role) as "published" | "pending";
}

async function memberTrust(userId: string): Promise<boolean> {
  const db = await getDb();
  const row = await db
    .prepare(
      "SELECT trusted FROM community_memberships WHERE community_id = ? AND user_id = ?",
    )
    .bind(COMMUNITY_ID, userId)
    .first<{ trusted: number }>();
  return row?.trusted === 1;
}

export async function createPost(
  author: { id: string; role: number },
  input: { title: string; body: string; category_slug?: string },
): Promise<{ id: string; status: string }> {
  await assertCanWrite(author);
  const db = await getDb();
  let categoryId: string | null = null;
  if (input.category_slug) {
    const cat = await db
      .prepare("SELECT id FROM community_categories WHERE community_id = ? AND slug = ?")
      .bind(COMMUNITY_ID, input.category_slug)
      .first<{ id: string }>();
    categoryId = cat?.id ?? null;
  }
  const id = uid();
  const status = await moderationStatus(author);
  await db
    .prepare(
      `INSERT INTO community_posts (id, community_id, author_id, category_id, title, body, status, pinned, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(id, COMMUNITY_ID, author.id, categoryId, input.title, input.body, status, now(), now())
    .run();
  return { id, status };
}

export async function createComment(
  author: { id: string; role: number },
  input: { post_id: string; parent_id?: string; body: string },
): Promise<{ id: string; status: string }> {
  await assertCanWrite(author);
  const db = await getDb();
  const post = await getPost(input.post_id);
  if (!post || post.status !== "published") throw new Error("Post not found");
  // One reply level: a reply to a reply attaches to the top-level parent.
  let parentId: string | null = null;
  if (input.parent_id) {
    const parent = await db
      .prepare("SELECT id, parent_id FROM community_comments WHERE id = ? AND post_id = ?")
      .bind(input.parent_id, input.post_id)
      .first<{ id: string; parent_id: string | null }>();
    if (!parent) throw new Error("Parent comment not found");
    parentId = parent.parent_id ?? parent.id;
  }
  const id = uid();
  const status = await moderationStatus(author);
  await db
    .prepare(
      `INSERT INTO community_comments (id, community_id, post_id, parent_id, author_id, body, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, COMMUNITY_ID, input.post_id, parentId, author.id, input.body, status, now())
    .run();
  return { id, status };
}

export async function toggleLike(
  userId: string,
  targetType: "post" | "comment",
  targetId: string,
): Promise<{ liked: boolean; like_count: number }> {
  const db = await getDb();
  const existing = await db
    .prepare(
      "SELECT 1 AS x FROM community_likes WHERE user_id = ? AND target_type = ? AND target_id = ?",
    )
    .bind(userId, targetType, targetId)
    .first<{ x: number }>();
  if (existing) {
    await db
      .prepare(
        "DELETE FROM community_likes WHERE user_id = ? AND target_type = ? AND target_id = ?",
      )
      .bind(userId, targetType, targetId)
      .run();
  } else {
    await db
      .prepare(
        "INSERT INTO community_likes (community_id, user_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(COMMUNITY_ID, userId, targetType, targetId, now())
      .run();
  }
  const count = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM community_likes WHERE target_type = ? AND target_id = ?",
    )
    .bind(targetType, targetId)
    .first<{ n: number }>();
  return { liked: !existing, like_count: count?.n ?? 0 };
}

// ---------- Moderation ----------

export interface ModerationQueue {
  posts: PostRow[];
  comments: (CommentRow & { post_title: string })[];
}

// Pure pagination math for the unified moderation queue. Unit-tested.
export function queuePage(total: number, page: number, limit = 20) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const current = Math.min(Math.max(1, page), pages);
  return { pages, current, offset: (current - 1) * limit, hasNext: current < pages, hasPrev: current > 1 };
}

export async function moderationQueue(page = 1): Promise<ModerationQueue & { total: number; page: number; pages: number }> {
  const db = await getDb();
  const limit = 20;
  const totalRow = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM community_posts WHERE community_id = ? AND status = 'pending' AND deleted_at IS NULL)
            + (SELECT COUNT(*) FROM community_comments WHERE community_id = ? AND status = 'pending' AND deleted_at IS NULL) AS n`,
    )
    .bind(COMMUNITY_ID, COMMUNITY_ID)
    .first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  const { pages, current, offset } = queuePage(total, page, limit);
  // One unified ordering across posts+comments, one LIMIT (audit C7).
  const ids = await db
    .prepare(
      `SELECT kind, id FROM (
         SELECT 'post' AS kind, id, created_at FROM community_posts
          WHERE community_id = ? AND status = 'pending' AND deleted_at IS NULL
         UNION ALL
         SELECT 'comment' AS kind, id, created_at FROM community_comments
          WHERE community_id = ? AND status = 'pending' AND deleted_at IS NULL
       ) ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`,
    )
    .bind(COMMUNITY_ID, COMMUNITY_ID, limit, offset)
    .all<{ kind: string; id: string }>();
  const rows = ids.results ?? [];
  const postIds = rows.filter((r) => r.kind === "post").map((r) => r.id);
  const commentIds = rows.filter((r) => r.kind === "comment").map((r) => r.id);
  const posts = postIds.length
    ? (await db.prepare(`${POST_SELECT} WHERE p.id IN (${postIds.map(() => "?").join(",")})`).bind(...postIds).all<PostRow>()).results ?? []
    : [];
  const comments = commentIds.length
    ? (await db.prepare(
        `SELECT cm.id, cm.parent_id, cm.author_id, COALESCE(pr.display_name, '') AS author_name,
                cm.body, cm.status, cm.created_at, 0 AS like_count, p.title AS post_title
         FROM community_comments cm
         JOIN community_posts p ON p.id = cm.post_id
         LEFT JOIN community_profiles pr ON pr.user_id = cm.author_id
         WHERE cm.id IN (${commentIds.map(() => "?").join(",")})`,
      ).bind(...commentIds).all<CommentRow & { post_title: string }>()).results ?? []
    : [];
  const order = new Map(rows.map((r, i) => [r.id, i]));
  posts.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  comments.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return { posts, comments, total, page: current, pages };
}

export async function moderate(
  action: "approve" | "hide" | "pin" | "unpin" | "trust",
  targetType: "post" | "comment" | "member",
  targetId: string,
): Promise<ModerationQueue> {
  const db = await getDb();
  if (action === "trust" && targetType === "member") {
    await db
      .prepare(
        "UPDATE community_memberships SET trusted = 1 WHERE community_id = ? AND user_id = ?",
      )
      .bind(COMMUNITY_ID, targetId)
      .run();
  } else if (targetType === "post") {
    const sql =
      action === "approve"
        ? "UPDATE community_posts SET status = 'published', updated_at = ? WHERE id = ?"
        : action === "hide"
          ? "UPDATE community_posts SET status = 'hidden', updated_at = ? WHERE id = ?"
          : action === "pin"
            ? "UPDATE community_posts SET pinned = 1, updated_at = ? WHERE id = ?"
            : "UPDATE community_posts SET pinned = 0, updated_at = ? WHERE id = ?";
    await db.prepare(sql).bind(now(), targetId).run();
  } else if (targetType === "comment" && (action === "approve" || action === "hide")) {
    await db
      .prepare(
        `UPDATE community_comments SET status = ? WHERE id = ?`,
      )
      .bind(action === "approve" ? "published" : "hidden", targetId)
      .run();
  }
  return moderationQueue();
}

export async function deletePost(userId: string, role: number, postId: string): Promise<boolean> {
  const db = await getDb();
  const post = await db.prepare("SELECT author_id FROM community_posts WHERE id = ?")
    .bind(postId).first<{ author_id: string }>();
  if (!post) return false;
  if (post.author_id !== userId && role < 20) return false;
  await db.prepare("UPDATE community_posts SET status = 'hidden', deleted_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), postId).run();
  return true;
}
