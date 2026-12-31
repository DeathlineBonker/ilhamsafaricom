// Feed data door (Slice 2). All feed SQL lives here; pages, the member API
// route, and plugin moderation routes call these functions only.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import {
  clampLimit, cursorAfterDesc, decodeCursor, encodeCursor, pageMeta,
} from "../../../src/lib/pagination";
import { canRoleNumber } from "./capability";
import { membershipStaffPersonIds } from "./identity";
import { bodyExcerpt, normalizeRichBody } from "./portable";
import {
  actionLevelAllowed,
  COMMENT_MAX_CHARS,
  effectiveGateAllows,
  GATE_TIER_RANK,
  gateForResource,
  gateTierRank,
  gateTierRankSql,
  resolveEffectiveGate,
  levelForPoints,
  levelGateMessage,
  postGate,
  slugifyCategory,
  postDisplay,
  slugifyPostTitle,
  TIER_LABELS,
  normalizePostingGate,
  postingGateLevel,
  sandboxVerdict,
  slowmodeRemaining,
  trustAfterApproval,
  normalizeSlowmode,
  paidBypassesPostingLevelGate,
  TRUST_APPROVALS,
  type Category, type CategoryKind,
  type CommentRow,
  type PostRow,
} from "./rules";
import { assertPlanCanWrite, gateContext, type GateContext } from "./tiers";
import { assertActiveMember, currentOwnerId, getDb, getLevelConfig, logAdmin, chunkBinds, type DeferFn } from "./store";
import { assertNotSanctioned, canModerateCategory, isStaffActor, type ActorContext } from "./admin-team";
import { effectiveTierSql, ownerUserIdSql } from "./schema";
import { anyQuotaSet, makassarDayBounds, priorityRankSql, quotaForTier } from "./tier-experience";
import { onLikeToggled } from "./gamification";
import {
  broadcastAnnouncement, claimBroadcast, emailForUser, enqueueBroadcast, notifyEvent,
} from "./email";
import {
  collectMemberMentions, mentionNamesRecord, notifyMentions, resolveMemberMentions,
} from "./member-mentions";
import { displayNameOf } from "./notifications";

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();

/** Stage D mutation options: `defer` (waitUntil-backed, from the API
 *  route) takes notifications/email/broadcast/mention side effects
 *  out of the response path. Without it (plugin routes, tests) the
 *  same effects are awaited exactly as before. */
export interface MutationOpts {
  defer?: DeferFn;
  /** MCP announcement draft: publish the post but send no broadcast
   *  email. Broadcasting is a separate owner-confirmed action.
   *  (Category-subscriber mail was deleted in Batch 2.) */
  suppressEmail?: boolean;
}
async function sideEffect(opts: MutationOpts | undefined, p: Promise<unknown>): Promise<void> {
  if (opts?.defer) opts.defer(p); else await p;
}

/** One taxonomy door (phase B): kind defaults to feed so every
 *  existing caller (feed, composer, moderator scope, MCP) sees only
 *  feed categories; course/quest topics list only when asked. */
export async function listCategories(kind: CategoryKind = "feed"): Promise<Category[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT c.id, c.slug, c.label, c.kind, c.sort_order, c.gate_tier, c.gate_level, c.gate_read_only, c.slowmode_seconds,
         (SELECT COUNT(*) FROM community_posts p WHERE p.category_id = c.id AND p.deleted_at IS NULL) AS post_count,
         (SELECT COUNT(*) FROM community_category_assignments a WHERE a.category_id = c.id) AS assignment_count
       FROM community_categories c WHERE c.community_id = ? AND c.kind = ? ORDER BY c.sort_order, c.label, c.id`,
    )
    .bind(COMMUNITY_ID, kind)
    .all<Category & { assignment_count: number }>();
  return (rows.results ?? []).map((r) => ({
    ...r, post_count: kind === "feed" ? r.post_count : r.assignment_count,
  }));
}

async function categoryKindOf(id: string): Promise<CategoryKind> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT kind FROM community_categories WHERE id = ? AND community_id = ?",
  ).bind(id, COMMUNITY_ID).first<{ kind: CategoryKind }>();
  return row?.kind ?? "feed";
}

export async function createCategory(
  label: string,
  gate: { gate_tier?: string; gate_level?: number; gate_read_only?: boolean; kind?: CategoryKind } = {},
  actor = "admin", reason = "",
): Promise<Category[]> {
  const db = await getDb();
  const kind = gate.kind ?? "feed";
  const slug = slugifyCategory(label);
  if (!slug) throw new Error("Category label needs letters or numbers");
  // Slug is ONE namespace across kinds (no table rebuild): the same
  // name in another kind is refused honestly; the same name in the
  // same kind stays the old idempotent no-op.
  const existing = await db.prepare(
    "SELECT kind FROM community_categories WHERE community_id = ? AND slug = ?",
  ).bind(COMMUNITY_ID, slug).first<{ kind: CategoryKind }>();
  if (existing && existing.kind !== kind)
    throw new Error("Another category already uses that name");
  if (!existing) {
    // Gate/read-only belong to feed only; topics are labels, the
    // course/quest gate is the one access system.
    const feed = kind === "feed";
    await db
      .prepare(
        `INSERT INTO community_categories
           (id, community_id, slug, label, kind, sort_order, gate_tier, gate_level, gate_read_only)
         VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM community_categories WHERE community_id = ? AND kind = ?), ?, ?, ?)`,
      )
      .bind(uid(), COMMUNITY_ID, slug, label, kind, COMMUNITY_ID, kind,
        feed ? gate.gate_tier ?? "free" : "free", feed ? gate.gate_level ?? 0 : 0,
        feed && gate.gate_read_only ? 1 : 0)
      .run();
    await logAdmin(actor, "category.create", slug, `${kind}: ${label}`, reason);
  }
  return listCategories(kind);
}

export async function renameCategory(id: string, label: string, actor = "admin", reason = ""): Promise<Category[]> {
  const db = await getDb();
  const slug = slugifyCategory(label);
  if (!slug) throw new Error("Category label needs letters or numbers");
  const clash = await db.prepare("SELECT id FROM community_categories WHERE community_id = ? AND slug = ? AND id != ?")
    .bind(COMMUNITY_ID, slug, id).first();
  if (clash) throw new Error("Another category already uses that name");
  const kind = await categoryKindOf(id);
  await db.prepare("UPDATE community_categories SET label = ?, slug = ? WHERE id = ? AND community_id = ?")
    .bind(label, slug, id, COMMUNITY_ID).run();
  await logAdmin(actor, "category.rename", id, label, reason);
  return listCategories(kind);
}

// Swap sort_order with the neighbour within the same kind.
export async function reorderCategory(id: string, direction: "up" | "down", actor = "admin", reason = ""): Promise<Category[]> {
  const kind = await categoryKindOf(id);
  const cats = await listCategories(kind);
  const i = cats.findIndex((c) => c.id === id);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= cats.length) return cats;
  const db = await getDb();
  await db.prepare("UPDATE community_categories SET sort_order = ? WHERE id = ?").bind(cats[j].sort_order, id).run();
  await db.prepare("UPDATE community_categories SET sort_order = ? WHERE id = ?").bind(cats[i].sort_order, cats[j].id).run();
  await logAdmin(actor, "category.reorder", id, direction, reason);
  return listCategories(kind);
}

export async function deleteCategory(id: string, actor = "admin", reason = ""): Promise<Category[]> {
  const db = await getDb();
  const kind = await categoryKindOf(id);
  await db
    .prepare("UPDATE community_posts SET category_id = NULL WHERE category_id = ?")
    .bind(id)
    .run();
  await db.prepare("DELETE FROM community_category_assignments WHERE category_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_moderators WHERE community_id = ? AND category_id = ?").bind(COMMUNITY_ID, id).run().catch(() => {});
  await db.prepare("DELETE FROM community_categories WHERE id = ?").bind(id).run();
  await logAdmin(actor, "category.delete", id, kind, reason);
  return listCategories(kind);
}

const POST_SELECT = `
  SELECT p.id, p.slug, p.author_id, COALESCE(pr.display_name, '') AS author_name,
         COALESCE(pr.avatar_url, '') AS author_avatar_url,
         c.slug AS category_slug, c.label AS category_label,
         p.gate_tier, p.gate_level, c.gate_tier AS category_gate_tier,
         c.gate_level AS category_gate_level, c.gate_read_only AS category_read_only,
         p.title, substr(p.body, 1, 1200) AS body, p.body_pt, p.status, p.pinned, p.created_at, p.image_url, p.edited_at,
         p.like_count AS like_count,
         COALESCE(am.points_total, 0) AS author_points,
         (p.author_id = ${ownerUserIdSql("p.community_id")}) AS author_is_owner,
         p.comment_count AS comment_count,
         p.last_comment_at AS last_comment_at,
         (CASE WHEN am.status = 'active'
           THEN ${effectiveTierSql("p.community_id", "p.author_id")} ELSE 'standard' END) AS author_tier,
         am.joined_at AS author_joined_at,
         COALESCE(pr.bio, '') AS author_bio,
         (SELECT GROUP_CONCAT(name, '|') FROM (
            SELECT COALESCE(cp.display_name, 'Member') AS name,
                   COALESCE(cp.avatar_url, '') AS avatar_url
            FROM community_comments cm
            LEFT JOIN community_profiles cp ON cp.user_id = cm.author_id
            WHERE cm.post_id = p.id AND cm.status = 'published' AND cm.deleted_at IS NULL
            GROUP BY cm.author_id
            ORDER BY MAX(cm.created_at) DESC, cm.author_id LIMIT 5)) AS commenter_names,
         (SELECT GROUP_CONCAT(avatar_url, '|') FROM (
            SELECT COALESCE(cp.display_name, 'Member') AS name,
                   COALESCE(cp.avatar_url, '') AS avatar_url
            FROM community_comments cm
            LEFT JOIN community_profiles cp ON cp.user_id = cm.author_id
            WHERE cm.post_id = p.id AND cm.status = 'published' AND cm.deleted_at IS NULL
            GROUP BY cm.author_id
            ORDER BY MAX(cm.created_at) DESC, cm.author_id LIMIT 5)) AS commenter_avatars
  FROM community_posts p
  LEFT JOIN community_profiles pr ON pr.user_id = p.author_id
  LEFT JOIN community_categories c ON c.id = p.category_id
  LEFT JOIN community_memberships am ON am.community_id = p.community_id AND am.user_id = p.author_id`;

/** POST_SELECT + the viewer's own like state (contract A): cards and
 *  the modal must render aria-pressed truthfully on first paint, not
 *  hardcode unliked and reconcile after a wrong-direction click.
 *  The EXISTS bind is the FIRST bind in the statement (it sits in the
 *  SELECT list); callers prepend viewerId when present. */
const postSelectForViewer = (viewerId?: string | null): string =>
  POST_SELECT.replace("\n  FROM community_posts p",
    (viewerId
      ? `,\n         EXISTS (SELECT 1 FROM community_likes lk
                    WHERE lk.target_type = 'post' AND lk.target_id = p.id
                      AND lk.user_id = ?) AS liked_by_me`
      : ",\n         0 AS liked_by_me") + "\n  FROM community_posts p");

export type FeedSort = "default" | "new" | "top";
// Skool sort: Default = pinned first then recent activity order by post date;
// New drops the pin; Top ranks by likes then comments.
// Pagination phase 2: every sort ends in p.id DESC, the unique
// tie-breaker, so equal timestamps/counts never swap between pages
// and a cursor key always names one exact position.
export const feedOrder = (sort: FeedSort) =>
  sort === "new" ? "p.created_at DESC"
  : sort === "top" ? "like_count DESC, comment_count DESC, p.created_at DESC"
  : "p.pinned DESC, p.created_at DESC";
// Pagination phase 2: every feed order ends in the id tie-breaker
// (appended at ORDER BY so feedOrder stays the sort definition).
const feedOrderStable = (sort: FeedSort) => `${feedOrder(sort)}, p.id DESC`;

// FTS5 MATCH expression from raw user input: quoted prefix terms, ANDed.
// Returns null when nothing searchable remains (caller falls back to LIKE).
export function ftsQuery(raw: string): string | null {
  const terms = raw.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  if (!terms.length) return null;
  return terms.slice(0, 8).map((t) => `"${t}"*`).join(" AND ");
}

export interface FeedViewer {
  userId?: string | null; tier?: string; level?: number;
  activeMember?: boolean; staff?: boolean;
}

/** The ONE post-gate SQL clause (list + search hydration), mirroring
 *  postGate()+resolveGate() in rules.ts exactly:
 *  - level counts only when its gate_tier is set (legacy rows with
 *    gate_tier NULL + gate_level 5 are open, as in PostModal);
 *  - a per-post override opens the post in feed/search too, not only
 *    via direct link (active members only, as gateContext enforces);
 *  - author and staff always see their posts.
 *  Binds: [authorId, viewerRank, viewerLevel, (overrideUserId)]. */
export function postGateSqlClause(viewer: FeedViewer): { clause: string; binds: unknown[] } {
  // Derived from the gate owner (Kontrak E): rank SQL is generated
  // from GATE_TIER_RANK, viewer rank is gateTierRank floored at the
  // member rank for active members (resolveGate passes any active
  // member through a member gate). Parity: gate-parity.test.ts.
  const viewerRank = viewer.staff ? 99
    : viewer.activeMember
      ? Math.max(GATE_TIER_RANK.member, gateTierRank(viewer.tier ?? "standard")) : 0;
  const viewerLevel = viewer.staff ? 99 : viewer.activeMember ? (viewer.level ?? 1) : 0;
  const rankSql = gateTierRankSql;
  const levelSql = (tierCol: string, levelCol: string) =>
    `(CASE WHEN ${tierCol} IS NOT NULL AND ${tierCol} <> ''
       THEN MIN(9, MAX(0, COALESCE(${levelCol},0))) ELSE 0 END)`;
  const override = viewer.activeMember && viewer.userId
    ? ` OR EXISTS (SELECT 1 FROM community_overrides o
         WHERE o.user_id = ? AND o.resource_type = 'post' AND o.resource_id = p.id)`
    : "";
  return {
    clause: `(p.author_id = ?
    OR (MAX(${rankSql("p.gate_tier")}, ${rankSql("c.gate_tier")}) <= ?
        AND MAX(${levelSql("p.gate_tier", "p.gate_level")}, ${levelSql("c.gate_tier", "c.gate_level")}) <= ?)${override})`,
    binds: [viewer.userId ?? "", viewerRank, viewerLevel,
      ...(override ? [viewer.userId] : [])],
  };
}
/** H2 locked teaser: a post the viewer may not open, shown in the
 *  feed as title + short excerpt + gate label only. The marker and
 *  the redaction live here (the feed data door); PostRow itself is
 *  unchanged, so every other door keeps returning plain rows. */
export type FeedPostRow = PostRow & { locked_teaser?: boolean };
export const TEASER_EXCERPT_CHARS = 160;
/** Server-side redaction for a locked teaser row: the body becomes a
 *  ~160-char plain-text excerpt (bodyExcerpt never leaks media/embed
 *  URLs) and everything that could carry the locked content or its
 *  discussion — rich body, image, author bio, commenter identities,
 *  like state — is emptied before the row leaves this module. The
 *  title is normalized through postDisplay so a legacy media-path
 *  title cannot leak the media URL either. */
export function redactLockedTeaser(post: PostRow): FeedPostRow {
  const display = postDisplay(post.title, post.body);
  return {
    ...post,
    title: display.title,
    body: bodyExcerpt(display.body,
      display.body === post.body ? post.body_pt : undefined,
      TEASER_EXCERPT_CHARS),
    body_pt: "",
    image_url: "",
    author_bio: "",
    commenter_names: null,
    commenter_avatars: null,
    liked_by_me: 0,
    locked_teaser: true,
  };
}
export async function listPosts(
  categorySlug: string | null,
  page: number,
  perPage = 30,
  query: string | null = null,
  sort: FeedSort = "default",
  viewer: FeedViewer = {},
  opts: { countOnly?: boolean; exactTotal?: boolean; cursor?: string | null;
    /** H2 opt-in, feed page only: locked posts return as redacted
     *  teasers instead of being filtered out. Default off, so
     *  search/sitemap/llms/MCP keep excluding locked posts exactly
     *  as before. */
    lockedTeasers?: boolean } = {},
): Promise<{ posts: FeedPostRow[]; total: number; hasMore: boolean; nextCursor: string | null }> {
  const db = await getDb();
  const size = clampLimit(perPage, { default: 30, max: 500 });
  const q = (query ?? "").trim().slice(0, 100);
  const match = q ? ftsQuery(q) : null;
  const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  // FTS5 index (schema v3) when the query has searchable terms; LIKE
  // fallback for punctuation/short queries. Status/visibility filters
  // still apply on the posts table, so FTS can never leak hidden posts.
  const searchClause = !q || match ? ""
    : " AND (p.title LIKE ? ESCAPE '\\' OR p.body LIKE ? ESCAPE '\\')";
  // FTS drives: CROSS JOIN pins planner order so MATCH scans the index
  // once and probes posts by PK; bm25 reads the joined row. (The old
  // correlated subquery re-ran MATCH per candidate on UNINDEXED post_id.)
  const relevance = !!match && sort === "default";
  const bm25 = "bm25(community_posts_fts, 0, 4.0, 1.0)";
  const viewerSelect = postSelectForViewer(viewer.userId);
  const postSelect = match
    ? viewerSelect
        .replace("FROM community_posts p",
          "FROM community_posts_fts CROSS JOIN community_posts p ON p.id = community_posts_fts.post_id")
        // The relevance cursor key needs the rank of the last row;
        // select it only in that mode so other shapes stay unchanged.
        .replace("\n  FROM community_posts_fts",
          relevance ? `,\n         ${bm25} AS search_rank\n  FROM community_posts_fts`
            : "\n  FROM community_posts_fts")
    : viewerSelect;
  const likedBind = viewer.userId ? [viewer.userId] : [];
  const countFrom = match
    ? "community_posts_fts CROSS JOIN community_posts p ON p.id = community_posts_fts.post_id LEFT JOIN community_categories c ON c.id = p.category_id"
    : "community_posts p LEFT JOIN community_categories c ON c.id = p.category_id";
  const matchClause = match ? "community_posts_fts MATCH ? AND " : "";
  const order = relevance
    ? `${bm25} ASC, p.created_at DESC, p.id DESC`
    : feedOrderStable(sort);
  // Unified gate filter: by default locked posts never reach
  // list/search/sitemap (title+excerpt would leak). One clause,
  // shared with hydration. H2 teaser opt-in (feed page only) drops
  // the filter and instead selects the SAME clause as a per-row
  // gate_allowed flag, so teaser classification can never disagree
  // with the gate answer (author/staff/override included); locked
  // rows are redacted below before they leave this module.
  const gate = postGateSqlClause(viewer);
  const lockedTeasers = opts.lockedTeasers === true;
  const selectSql = lockedTeasers
    ? postSelect.replace(/\n  FROM community_(posts_fts|posts)/,
        (_m, t) => `,\n         (${gate.clause}) AS gate_allowed\n  FROM community_${t}`)
    : postSelect;
  const where = "p.community_id = ? AND p.status = 'published' AND p.deleted_at IS NULL"
    + (categorySlug ? " AND c.slug = ?" : "") + searchClause
    + (lockedTeasers ? "" : ` AND ${gate.clause}`);
  const binds: unknown[] = [COMMUNITY_ID,
    ...(categorySlug ? [categorySlug] : []),
    ...(q && !match ? [like, like] : []),
    ...(lockedTeasers ? [] : gate.binds)];
  if (opts.countOnly) {
    // Capped count for tab badges: never scan past 100 matches.
    const count = await db.prepare(
      `SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${countFrom} WHERE ${matchClause}${where} LIMIT 100)`,
    ).bind(...(match ? [match] : []), ...binds).first<{ n: number }>();
    const total = count?.n ?? 0;
    return { posts: [], total, hasMore: total >= 100, nextCursor: null };
  }
  // Cursor (pagination phase 2, pattern A): a valid cursor names the
  // last row of the previous page in this sort's key; rows strictly
  // after it are next, so posts inserted above never duplicate or
  // skip. A broken/foreign cursor decodes to null = first page.
  // When a cursor is present the page offset is ignored; offset
  // callers (MCP, sitemap, llms) keep their exact old contract.
  const key = opts.cursor ? decodeCursor(opts.cursor) : null;
  const num = (v: string | number | undefined) => typeof v === "number" ? v : undefined;
  const str = (v: string | number | undefined) => typeof v === "string" && v ? v : undefined;
  let after = { sql: "", binds: [] as (string | number)[] };
  if (key && relevance) {
    // bm25 ASC, then created_at/id DESC: mixed directions, so the
    // keyset fragment is spelled out (cursorAfterDesc is all-DESC).
    const r = num(key.r), t = str(key.t), id = str(key.id);
    if (r !== undefined && t && id) after = {
      sql: `(${bm25} > ? OR (${bm25} = ? AND p.created_at < ?)`
        + ` OR (${bm25} = ? AND p.created_at = ? AND p.id < ?))`,
      binds: [r, r, t, r, t, id],
    };
  } else if (key && sort === "top") {
    after = cursorAfterDesc(
      ["p.like_count", "p.comment_count", "p.created_at", "p.id"],
      [num(key.l), num(key.c), str(key.t), str(key.id)]);
  } else if (key && sort === "new") {
    after = cursorAfterDesc(["p.created_at", "p.id"], [str(key.t), str(key.id)]);
  } else if (key) {
    after = cursorAfterDesc(["p.pinned", "p.created_at", "p.id"],
      [num(key.pin), str(key.t), str(key.id)]);
  }
  const offset = after.sql ? 0 : (Math.max(1, Math.floor(page) || 1) - 1) * size;
  const afterClause = after.sql ? ` AND ${after.sql}` : "";
  // One extra row probes hasMore/nextCursor; exactTotal callers
  // (sitemap, MCP, search count) also pay for the honest COUNT.
  const [count, rows] = await Promise.all([
    opts.exactTotal
      ? db.prepare(
          `SELECT COUNT(*) AS n FROM ${countFrom} WHERE ${matchClause}${where}`,
        ).bind(...(match ? [match] : []), ...binds).first<{ n: number }>()
      : Promise.resolve(null),
    db.prepare(
      `${selectSql} WHERE ${matchClause}${where}${afterClause} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ).bind(...likedBind, ...(lockedTeasers ? gate.binds : []),
      ...(match ? [match] : []), ...binds, ...after.binds, size + 1, offset)
      .all<PostRow & { search_rank?: number; gate_allowed?: number }>(),
  ]);
  const all = rows.results ?? [];
  const hasMore = all.length > size;
  const posts = hasMore ? all.slice(0, size) : all;
  const last = posts[posts.length - 1];
  const nextCursor = hasMore && last
    ? relevance
      ? typeof last.search_rank === "number"
        ? encodeCursor({ r: last.search_rank, t: last.created_at, id: last.id }) : null
      : sort === "top"
        ? encodeCursor({ l: last.like_count, c: last.comment_count, t: last.created_at, id: last.id })
        : sort === "new"
          ? encodeCursor({ t: last.created_at, id: last.id })
          : encodeCursor({ pin: last.pinned, t: last.created_at, id: last.id })
    : null;
  // total: exact when asked; otherwise the old lower bound
  // (offset + rows seen). Cursor callers must not display it as a
  // count — search passes exactTotal for its honest total.
  const total = count ? count.n ?? 0
    : offset + posts.length + (hasMore ? 1 : 0);
  // Teaser redaction is the last step and fail-closed: a row is
  // only returned in full when the gate clause said allowed.
  const pagePosts: FeedPostRow[] = posts.map((p) => {
    if (!lockedTeasers) return p;
    const { gate_allowed, ...row } = p;
    return gate_allowed ? row : redactLockedTeaser(row);
  });
  return { posts: pagePosts, total, hasMore, nextCursor };
}

/** Search-cache hydration: cached IDs re-checked against D1 with the
 *  exact gate clause listPosts uses, order preserved. A post hidden,
 *  deleted, or re-gated since the cache write drops out here. */
export async function hydrateSearchPosts(ids: string[], viewer: FeedViewer = {}): Promise<PostRow[]> {
  if (!ids.length) return [];
  const db = await getDb();
  const gate = postGateSqlClause(viewer);
  const rows = await db.prepare(
    `${postSelectForViewer(viewer.userId)} WHERE p.community_id = ? AND p.status = 'published' AND p.deleted_at IS NULL
       AND p.id IN (${ids.map(() => "?").join(",")})
       AND ${gate.clause}`,
  ).bind(...(viewer.userId ? [viewer.userId] : []), COMMUNITY_ID, ...ids, ...gate.binds).all<PostRow>();
  const byId = new Map((rows.results ?? []).map((r) => [r.id, r]));
  return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}

// Permalink lookup: slug (canonical) or legacy UUID (redirected by page).
export async function getPost(idOrSlug: string): Promise<PostRow | null> {
  const db = await getDb();
  return db
    .prepare(`${POST_SELECT.replace("substr(p.body, 1, 1200) AS body", "p.body")} WHERE (p.id = ? OR p.slug = ?) AND p.deleted_at IS NULL`)
    .bind(idOrSlug, idOrSlug)
    .first<PostRow>();
}

/** Modal-only post read (contract A): exactly the columns PostModal
 *  renders + liked_by_me + author_points (level frame). The feed
 *  POST_SELECT drags two GROUP_CONCAT
 *  commenter subqueries and author bio/tier/joined into every
 *  modal open; none of it is shown there. getPost stays for MCP and
 *  internal callers that need the full row. */
export async function getPostForModal(
  idOrSlug: string, viewerId?: string | null,
): Promise<PostRow | null> {
  const db = await getDb();
  return db.prepare(
    `SELECT p.id, p.slug, p.author_id,
            COALESCE(pr.display_name, '') AS author_name,
            COALESCE(pr.avatar_url, '') AS author_avatar_url,
            c.slug AS category_slug, c.label AS category_label,
            p.gate_tier, p.gate_level, c.gate_tier AS category_gate_tier,
            c.gate_level AS category_gate_level, c.gate_read_only AS category_read_only,
            p.title, p.body, p.body_pt, p.status, p.pinned, p.created_at,
            p.image_url, p.edited_at, p.like_count, p.comment_count,
            COALESCE(am.points_total, 0) AS author_points,
            p.last_comment_at, NULL AS commenter_names,
            EXISTS (SELECT 1 FROM community_likes lk
                    WHERE lk.target_type = 'post' AND lk.target_id = p.id
                      AND lk.user_id = ?) AS liked_by_me
       FROM community_posts p
       LEFT JOIN community_profiles pr ON pr.user_id = p.author_id
       LEFT JOIN community_categories c ON c.id = p.category_id
       LEFT JOIN community_memberships am ON am.community_id = p.community_id AND am.user_id = p.author_id
      WHERE (p.id = ? OR p.slug = ?) AND p.deleted_at IS NULL`,
  ).bind(viewerId ?? "", idOrSlug, idOrSlug).first<PostRow>();
}

export const COMMENTS_PAGE = 20;
export const REPLIES_PER_THREAD = 50;
// Paginated by top-level thread with a cursor (pagination phase 1):
// pinned thread first, then chronological (created_at, id). The old
// cumulative limit + hard cap 500 is gone — thread 501+ is reachable
// and the button stops at the real end. `limit` is the page size
// (a larger first-load limit from a deep link still works, uncapped
// by 500); `cursor` continues after the last parent of the prior
// page. Replies are bounded per thread (REPLIES_PER_THREAD) with an
// honest reply_total; listRepliesPage continues a single thread.
export type CommentPageRow = CommentRow & { reply_total?: number };
export async function listComments(
  postId: string, limit: number, viewerId: string | null,
  knownTotalComments: number, cursor?: string | null,
): Promise<{ comments: CommentPageRow[]; total: number; totalComments: number;
  hasMore: boolean; nextCursor: string | null }> {
  const db = await getDb();
  const pageSize = clampLimit(limit, { default: COMMENTS_PAGE, max: 1000 });
  const key = decodeCursor(cursor);
  const visible = `cm.post_id = ? AND cm.status = 'published'
    AND (cm.deleted_at IS NULL OR EXISTS (SELECT 1 FROM community_comments r
      WHERE r.parent_id = cm.id AND r.deleted_at IS NULL AND r.status = 'published'))`;
  const pinnedExpr = `(cm.id = (SELECT pinned_comment_id FROM community_posts WHERE id = ?))`;
  // Cursor key: { pin: 0|1, t: created_at, id } in sort order
  // pin DESC, created_at ASC, id ASC.
  const afterSql = key
    ? `AND (${pinnedExpr} < ? OR (${pinnedExpr} = ? AND cm.created_at > ?)
        OR (${pinnedExpr} = ? AND cm.created_at = ? AND cm.id > ?))`
    : "";
  const afterBinds = key
    ? [postId, key.pin, postId, key.pin, key.t, postId, key.pin, key.t, key.id]
    : [];
  const [totalRow, parents] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n FROM community_comments cm WHERE ${visible} AND cm.parent_id IS NULL`)
      .bind(postId).first<{ n: number }>(),
    db.prepare(`SELECT cm.id, cm.created_at, ${pinnedExpr} AS pin
                FROM community_comments cm
                WHERE ${visible} AND cm.parent_id IS NULL ${afterSql}
                ORDER BY pin DESC, cm.created_at ASC, cm.id ASC LIMIT ?`)
      .bind(postId, postId, ...afterBinds, pageSize + 1)
      .all<{ id: string; created_at: string; pin: number }>(),
  ]);
  const parentRows = parents.results ?? [];
  const hasMore = parentRows.length > pageSize;
  const pageParents = parentRows.slice(0, pageSize);
  const parentIds = pageParents.map((r) => r.id);
  const total = totalRow?.n ?? 0;
  const totalComments = knownTotalComments;
  const last = pageParents[pageParents.length - 1];
  const nextCursor = hasMore && last
    ? encodeCursor({ pin: last.pin, t: last.created_at, id: last.id }) : null;
  if (!parentIds.length)
    return { comments: [], total, totalComments, hasMore: false, nextCursor: null };
  const all: CommentPageRow[] = [];
  for (const part of chunkBinds(parentIds, 40)) {
  const ph = part.map(() => "?").join(",");
  const rows = await db.prepare(
    `SELECT cm.id, cm.parent_id, cm.author_id, COALESCE(pr.display_name, '') AS author_name,
            COALESCE(pr.avatar_url, '') AS author_avatar_url,
            CASE WHEN cm.deleted_at IS NULL THEN cm.body ELSE '' END AS body, CASE WHEN cm.deleted_at IS NULL THEN cm.body_pt ELSE '' END AS body_pt, cm.status, cm.created_at, cm.deleted_at,
            cm.like_count AS like_count,
            EXISTS (SELECT 1 FROM community_likes lk
                    WHERE lk.target_type = 'comment' AND lk.target_id = cm.id
                      AND lk.user_id = ?) AS liked_by_me,
            (cm.id = (SELECT pinned_comment_id FROM community_posts WHERE id = cm.post_id)) AS pinned,
            (SELECT COUNT(*) FROM community_comments rc
              WHERE rc.parent_id = cm.id AND rc.status = 'published'
                AND rc.deleted_at IS NULL) AS reply_total
     FROM community_comments cm
     LEFT JOIN community_profiles pr ON pr.user_id = cm.author_id
     WHERE cm.post_id = ? AND cm.status = 'published'
       AND (cm.id IN (${ph})
         OR (cm.parent_id IN (${ph}) AND cm.id IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER (
               PARTITION BY parent_id ORDER BY created_at ASC, id ASC) AS rn
             FROM community_comments
             WHERE parent_id IN (${ph}) AND status = 'published'
               AND deleted_at IS NULL
           ) WHERE rn <= ${REPLIES_PER_THREAD})))
       AND (cm.deleted_at IS NULL OR cm.parent_id IS NULL)
     ORDER BY cm.created_at ASC, cm.id ASC`,
  ).bind(viewerId ?? "", postId, ...part, ...part, ...part).all<CommentPageRow>();
  all.push(...(rows.results ?? []));
  }
  all.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return { comments: all, total, totalComments, hasMore, nextCursor };
}

/** Continue one thread's replies by cursor (pagination phase 1). */
export async function listRepliesPage(
  postId: string, parentId: string, viewerId: string | null,
  cursor?: string | null, limit = REPLIES_PER_THREAD,
): Promise<{ replies: CommentRow[]; total: number; hasMore: boolean;
  nextCursor: string | null }> {
  const db = await getDb();
  const size = clampLimit(limit, { default: REPLIES_PER_THREAD, max: 200 });
  const key = decodeCursor(cursor);
  const [totalRow, rows] = await Promise.all([
    db.prepare(
      `SELECT COUNT(*) AS n FROM community_comments
        WHERE post_id = ? AND parent_id = ? AND status = 'published'
          AND deleted_at IS NULL`,
    ).bind(postId, parentId).first<{ n: number }>(),
    db.prepare(
      `SELECT cm.id, cm.parent_id, cm.author_id, COALESCE(pr.display_name, '') AS author_name,
              COALESCE(pr.avatar_url, '') AS author_avatar_url,
              cm.body, cm.body_pt, cm.status, cm.created_at, cm.deleted_at,
              cm.like_count AS like_count,
              EXISTS (SELECT 1 FROM community_likes lk
                      WHERE lk.target_type = 'comment' AND lk.target_id = cm.id
                        AND lk.user_id = ?) AS liked_by_me,
              0 AS pinned
       FROM community_comments cm
       LEFT JOIN community_profiles pr ON pr.user_id = cm.author_id
       WHERE cm.post_id = ? AND cm.parent_id = ? AND cm.status = 'published'
         AND cm.deleted_at IS NULL
         ${key ? "AND (cm.created_at > ? OR (cm.created_at = ? AND cm.id > ?))" : ""}
       ORDER BY cm.created_at ASC, cm.id ASC LIMIT ?`,
    ).bind(viewerId ?? "", postId, parentId,
      ...(key ? [key.t, key.t, key.id] : []), size + 1).all<CommentRow>(),
  ]);
  const all = rows.results ?? [];
  const replies = all.slice(0, size);
  const last = replies[replies.length - 1];
  const hasMore = all.length > size;
  return { replies, total: totalRow?.n ?? 0, hasMore,
    nextCursor: hasMore && last
      ? encodeCursor({ t: last.created_at, id: last.id }) : null };
}

// P0: active membership required for every write (staff bypass inside).
// Stage D: membership/ban and sanction checks are independent queries —
// run them in one wave, still surface the membership error first.
const assertCanWrite = async (author: { id: string; role: number }) => {
  const active = assertActiveMember(author);
  const sanction = !canRoleNumber(author.role, "gate.view")
    ? assertNotSanctioned(author.id, "write") : Promise.resolve();
  sanction.catch(() => {}); // awaited below; avoid unhandled if active throws
  await active;
  await sanction;
};

// Community moderation setting (Admin Depth C): first_time | all | none.
// Returns status + hold reason so the queue can say WHY an item waits
// (spam phrase vs first-post vs edit), not just that it waits.
export interface ModerationVerdict { status: "published" | "pending"; hold_reason: string }
async function moderationVerdict(
  author: { id: string; role: number }, text = "", kind: "post" | "comment" = "post",
  mentionCount?: number, ctx?: GateContext | null,
): Promise<ModerationVerdict> {
  if (canRoleNumber(author.role, "gate.view")) return { status: "published", hold_reason: "" };
  const db = await getDb();
  const [m, row, levelConfig] = await Promise.all([
    db.prepare(
      "SELECT trusted, joined_at, points_total, COALESCE(evasion_review, 0) AS evasion_review FROM community_memberships WHERE community_id = ? AND user_id = ?",
    ).bind(COMMUNITY_ID, author.id).first<{ trusted: number; joined_at: string; points_total: number; evasion_review: number }>(),
    db.prepare("SELECT posting_gate, raid_mode, watched_words, automod_enabled, automod_blocked_domains, automod_hold_shorteners, automod_mention_limit FROM community WHERE id = ?")
      .bind(COMMUNITY_ID).first<{ posting_gate: string; raid_mode: number; watched_words: string; automod_enabled: number; automod_blocked_domains: string; automod_hold_shorteners: number; automod_mention_limit: number }>(),
    getLevelConfig(),
  ]);
  const trusted = m?.trusted === 1;
  const level = levelForPoints(m?.points_total ?? 0, levelConfig);
  // Raid mode: every non-staff item waits, links included.
  if (row?.raid_mode === 1)
    return { status: "pending", hold_reason: "raid mode: approval required" };
  // Ban-evasion review flag: content holds until a human dismisses the
  // signal. Not a ban — the member can still read and queue content.
  if (m?.evasion_review === 1)
    return { status: "pending", hold_reason: "evasion review: identity signal awaiting moderator" };
  if (text) {
    const { checkSpam, countLinks, parseWatchedWords } = await import("./spam");
    const verdict = checkSpam(text, { joinedAt: m?.joined_at, trusted, watchedWords: parseWatchedWords(row?.watched_words) });
    if (verdict.hold) return { status: "pending", hold_reason: `spam: ${verdict.reason}` };
    // Contract 4 AutoMod: blocked/shortener domains, mention flood,
    // duplicate fingerprint inside the window (any author — spam waves
    // copy each other; same-author repost is the common case).
    const { evaluateAutoMod, automodConfigFromRow, contentFingerprint } = await import("./automod");
    const config = automodConfigFromRow(row);
    let duplicate = false;
    const fp = config.enabled && !trusted ? contentFingerprint(text) : null;
    if (fp) {
      const since = new Date(Date.now() - config.duplicateWindowHours * 3600000).toISOString();
      const hit = await db.prepare(
        `SELECT id FROM community_posts WHERE community_id = ? AND content_fingerprint = ?
           AND created_at > ? AND deleted_at IS NULL
         UNION ALL
         SELECT id FROM community_comments WHERE community_id = ? AND content_fingerprint = ?
           AND created_at > ? AND deleted_at IS NULL LIMIT 1`,
      ).bind(COMMUNITY_ID, fp, since, COMMUNITY_ID, fp, since)
        .first<{ id: string }>().catch(() => null);
      duplicate = !!hit;
    }
    const auto = evaluateAutoMod(text, config, { trusted, duplicate, mentionCount });
    if (auto.hold) return { status: "pending", hold_reason: auto.reasons.join("; ") };
    // New-member sandbox (until trusted or Level 2): link/mention caps.
    const sandbox = sandboxVerdict({ text, links: countLinks(text), trusted, level, role: author.role, mentions: mentionCount });
    if (sandbox.hold) return { status: "pending", hold_reason: sandbox.reason };
  }
  const gate = normalizePostingGate(row?.posting_gate);
  if (gate === "off") return { status: "published", hold_reason: "" };
  // The posting gate governs POSTS only (Skool: new members help in
  // comments first to earn trust/level). Holding comments of every
  // untrusted member made a saved comment vanish from the modal —
  // optimistic node removed, "not saved" in the member's eyes.
  // Spam/AutoMod/sandbox/raid/evasion holds above still apply.
  if (kind === "comment") return { status: "published", hold_reason: "" };
  // Paid bypasses the LEVEL gate (assertActionLevel) but first-post
  // approval + sandbox still apply until trusted. Free members who
  // reached the level publish; untrusted paid wait for one approval.
  if (kind === "post" && postingGateLevel(gate) > 0) {
    const gateCtx = ctx ?? await gateContext(author.id).catch(() => null);
    const paid = !!gateCtx && paidBypassesPostingLevelGate(gateCtx.tier, gateCtx.read_only);
    if (!paid || trusted) return { status: "published", hold_reason: "" };
    return { status: "pending", hold_reason: "moderation: first posts reviewed" };
  }
  return trusted
    ? { status: "published", hold_reason: "" }
    : { status: "pending", hold_reason: "moderation: first posts reviewed" };
}

/** Category slowmode: one post/comment per window per member. Staff exempt. */
async function assertSlowmode(
  author: { id: string; role: number }, categoryId: string | null,
  knownSecs?: number | null,
): Promise<void> {
  if (canRoleNumber(author.role, "gate.view") || !categoryId) return;
  const db = await getDb();
  // Stage D: create-post/comment already loaded the category row —
  // passing its slowmode_seconds skips this duplicate query.
  const secs = knownSecs ?? (await db.prepare("SELECT slowmode_seconds FROM community_categories WHERE id = ?")
    .bind(categoryId).first<{ slowmode_seconds: number }>().catch(() => null))?.slowmode_seconds ?? 0;
  if (secs <= 0) return;
  const last = await db.prepare(
    `SELECT MAX(created_at) AS at FROM (
       SELECT created_at FROM community_posts WHERE community_id = ? AND author_id = ? AND category_id = ?
       UNION ALL
       SELECT c.created_at FROM community_comments c JOIN community_posts p ON p.id = c.post_id
       WHERE c.community_id = ? AND c.author_id = ? AND p.category_id = ?)`,
  ).bind(COMMUNITY_ID, author.id, categoryId, COMMUNITY_ID, author.id, categoryId)
    .first<{ at: string | null }>();
  const wait = slowmodeRemaining(last?.at ?? null, secs, Date.now());
  if (wait > 0) throw new Error(`Slowmode: wait ${wait}s before posting in this category again.`);
}

export async function setCategorySlowmode(id: string, seconds: number, actor = "admin", reason = ""): Promise<Category[]> {
  const db = await getDb();
  if ((await categoryKindOf(id)) !== "feed")
    throw new Error("Slowmode only applies to feed categories");
  await db.prepare("UPDATE community_categories SET slowmode_seconds = ? WHERE id = ? AND community_id = ? AND kind = 'feed'")
    .bind(normalizeSlowmode(Math.floor(seconds)), id, COMMUNITY_ID).run();
  await logAdmin(actor, "category.slowmode", id, `${normalizeSlowmode(Math.floor(seconds))}s`, reason);
  return listCategories();
}

// Gate Stage 3: optional post/comment minimum level (admin setting,
// default 0 = off). Server-enforced here; composer CTA mirrors it.
// Staff bypass. One query: setting + author's points aggregate.
async function assertActionLevel(
  author: { id: string; role: number }, action: "post" | "comment",
  ctx?: GateContext | null,
): Promise<void> {
  if (canRoleNumber(author.role, "gate.view")) return;
  const db = await getDb();
  // Stage D: shared GateContext carries tier/read_only/points — the
  // old shape re-ran gateContext AND a points join here.
  const gateCtx = ctx ?? (action === "post"
    ? await gateContext(author.id).catch(() => null) : null);
  if (action === "post" && gateCtx && paidBypassesPostingLevelGate(gateCtx.tier, gateCtx.read_only)) return;
  const col = action === "post" ? "posting_gate" : "comment_min_level";
  const row = gateCtx
    ? await db.prepare(`SELECT ${col} AS min_level FROM community WHERE id = ?`)
        .bind(COMMUNITY_ID).first<{ min_level: number }>()
    : await db.prepare(
        `SELECT c.${col} AS min_level, COALESCE(m.points_total, 0) AS points
         FROM community c
         LEFT JOIN community_memberships m
           ON m.community_id = c.id AND m.user_id = ? AND m.status = 'active'
         WHERE c.id = ?`,
      ).bind(author.id, COMMUNITY_ID).first<{ min_level: number; points: number }>();
  const minLevel = action === "post" ? postingGateLevel(String(row?.min_level ?? "")) : Number(row?.min_level ?? 0);
  const points = gateCtx?.points ?? (row as { points?: number } | null)?.points ?? 0;
  const levelConfig = await getLevelConfig();
  if (!actionLevelAllowed(author.role, levelForPoints(points, levelConfig), minLevel))
    throw new Error(levelGateMessage(action, minLevel, points, levelConfig));
}


/** Mention recipients who can actually open the content (ED-19): a
 *  gated category/post must not leak its existence via a mention
 *  notification. Free/member gates pass for every active member. */
async function mentionRecipients(
  memberIds: string[], gate: { tier: string; level: number }, postId?: string,
): Promise<string[]> {
  if (!memberIds.length) return [];
  if ((gate.tier === "free" || gate.tier === "member") && gate.level <= 0)
    return memberIds;
  // Same gate answer as reading the post: tier/level, per-post
  // override, staff and owner bypass. Staff truth for OTHER users
  // is their LIVE EmDash role (Kontrak D, never a mirror);
  // owner is explicit. Active membership still required.
  const db = await getDb();
  const [ownerId, liveStaff] = await Promise.all([
    currentOwnerId().catch(() => null),
    membershipStaffPersonIds(db).catch(() => [] as string[]),
  ]);
  const liveSet = new Set(liveStaff);
  const candidates = memberIds.filter((id) => liveSet.has(id));
  const staffIds = new Set<string>();
  for (let i = 0; i < candidates.length; i += 50) {
    const part = candidates.slice(i, i + 50);
    const rows = await db.prepare(
      `SELECT user_id FROM community_memberships
        WHERE community_id = ? AND status = 'active'
          AND user_id IN (${part.map(() => "?").join(",")})`,
    ).bind(COMMUNITY_ID, ...part).all<{ user_id: string }>()
      .catch(() => ({ results: [] as { user_id: string }[] }));
    for (const r of rows.results ?? []) staffIds.add(r.user_id);
  }
  const checks = await Promise.all(memberIds.map(async (id) => {
    if (id === ownerId || staffIds.has(id)) return id;
    const ctx = await gateContext(id).catch(() => null);
    if (!ctx?.activeMember) return null;
    return effectiveGateAllows(
      { tier: gate.tier as never, level: gate.level },
      { tier: ctx.tier, level: ctx.level,
        override: !!postId && ctx.overrides.has(`post:${postId}`) }) ? id : null;
  }));
  return checks.filter((id): id is string => !!id);
}

/** Copy helpers for notifications/email: a title/excerpt that never
 *  carries a raw URL into a bell or an email body. */
const cleanTitle = (t: string | null | undefined): string =>
  (t ?? "").replace(/https?:\/\/\S+/g, "").trim();
const excerptOf = (body: string | null | undefined, max = 180): string =>
  body ? bodyExcerpt(body, null, max).replace(/https?:\/\/\S+/g, "[link]") : "";
/** Human sentence for a system hold_reason; the raw key never shows. */
function humanHoldReason(raw: string): string {
  const reason = (raw ?? "").trim();
  if (!reason) return "it needs moderator approval before it is visible";
  if (reason.startsWith("raid mode"))
    return "approval is required for all new content right now";
  if (reason.startsWith("evasion review"))
    return "the author's account needs a moderator identity check";
  if (reason.startsWith("moderation:"))
    return "first posts from new members are reviewed before they are visible";
  if (reason.startsWith("edit:"))
    return "the edit added links and needs moderator approval";
  return reason.split(";").map((part) => part.trim()
    .replace(/^(spam|automod|sandbox):\s*/, "")
    .replace(/_/g, " ")).filter(Boolean).join("; ")
    || "it needs moderator approval before it is visible";
}

/** Notify mentions stored in a body_pt that just became published
 *  (moderation approve / trust / restore). Deduped in notifyMentions. */
async function notifyStoredMentions(opts: {
  actorId: string; body_pt: string | null; kind: "post" | "comment";
  href: string; contentKey: string; gate: { tier: string; level: number };
  postId?: string; defer?: DeferFn; excludeIds?: string[];
  title?: string; excerpt?: string;
}): Promise<void> {
  // With a defer context the whole resolve+notify chain leaves the
  // response path; without one it is awaited as before.
  if (opts.defer) {
    const { defer, ...rest } = opts;
    defer(notifyStoredMentions(rest));
    return;
  }
  if (!opts.body_pt) return;
  let ids: string[] = [];
  try {
    ids = collectMemberMentions(JSON.parse(opts.body_pt)).map((m) => m.id);
  } catch { return; }
  const exclude = new Set(opts.excludeIds ?? []);
  const recipients = await mentionRecipients(
    [...new Set(ids)].filter((id) => !exclude.has(id)), opts.gate, opts.postId);
  await notifyMentions({ actorId: opts.actorId, memberIds: recipients,
    kind: opts.kind, href: opts.href, contentKey: opts.contentKey,
    title: opts.title, excerpt: opts.excerpt });
}

/** Pure: who gets a bell for a comment that just became visible.
 *  One definition for create-published and approve-pending (Stage 7):
 *  the post author, plus the answered comment's author when different.
 *  Never the comment author themself. Unit-tested. */
export function commentRecipientBells(input: {
  authorId: string; postAuthorId: string;
  parentAuthorId?: string | null; hasParent?: boolean;
  authorName?: string; postTitle?: string; excerpt?: string;
}): { userId: string; text: string }[] {
  const out: { userId: string; text: string }[] = [];
  // Bell text is a fragment: the bell UI renders actor_name
  // before it, so the name must not lead the text (it would show
  // twice). Title/excerpt stay.
  const title = cleanTitle(input.postTitle);
  const excerpt = input.excerpt ? `: "${input.excerpt}"` : "";
  if (input.postAuthorId && input.postAuthorId !== input.authorId)
    out.push({ userId: input.postAuthorId,
      text: `${input.hasParent ? "replied in" : "commented on"} your post${title ? ` "${title}"` : ""}${excerpt}` });
  if (input.hasParent && input.parentAuthorId
    && input.parentAuthorId !== input.authorId
    && input.parentAuthorId !== input.postAuthorId)
    out.push({ userId: input.parentAuthorId,
      text: `replied to your comment${title ? ` on "${title}"` : ""}${excerpt}` });
  return out;
}

/** Bell (no per-event email) to a comment's recipients through
 *  the one notifyEvent door. Runs when the comment becomes
 *  visible: at create when published immediately, or at
 *  moderation approve/trust when it was held pending. Bells
 *  aggregate per post (groupKey). */
async function notifyCommentRecipients(opts: {
  commentId: string; authorId: string; postId: string; postSlug?: string | null;
  postAuthorId: string; parentAuthorId?: string | null; hasParent?: boolean;
  defer?: DeferFn; postTitle?: string; commentBody?: string;
}): Promise<void> {
  const href = `${COMMUNITY_PATH}/feed/${opts.postSlug ?? opts.postId}?comment=${opts.commentId}`;
  if (!commentRecipientBells(opts).length) return;
  await sideEffect(opts, (async () => {
    const authorName = await displayNameOf(opts.authorId);
    const postTitle = cleanTitle(opts.postTitle);
    const excerpt = excerptOf(opts.commentBody);
    const bells = commentRecipientBells({ ...opts, authorName, postTitle, excerpt });
    for (const b of bells) {
      const onOwnPost = b.userId === opts.postAuthorId;
      const subject = onOwnPost
        ? `${authorName} ${opts.hasParent ? "replied in" : "commented on"} your post${postTitle ? ` "${postTitle}"` : ""}`
        : `${authorName} replied to your comment${postTitle ? ` on "${postTitle}"` : ""}`;
      await notifyEvent({
        kind: "comment", actorId: opts.authorId,
        recipients: [{ user_id: b.userId, email: await emailForUser(b.userId).catch(() => "") }],
        text: b.text, href,
        email: {
          subject,
          body: `${subject}.${excerpt ? `\n\n"${excerpt}"` : ""}`,
          ctaLabel: "Read the comment", ctaPath: href,
        },
        emailKind: "comment",
        dedupeKey: `comment-recipient:${opts.commentId}:${b.userId}`,
        groupKey: `comment:${opts.postId}`,
      });
    }
  })());
}

/** Stage 4 daily post quota (owner-set per tier, 0 = unlimited).
 *  Staff exempt. Counts today's non-deleted posts in Asia/Makassar —
 *  pending/hidden count too, so the cap cannot be dodged by spam that
 *  lands in review. No quota configured = one cheap config read only. */
async function assertDailyQuota(
  author: { id: string; role: number }, ctx?: GateContext | null,
): Promise<void> {
  if (canRoleNumber(author.role, "gate.view")) return;
  const db = await getDb();
  const quotas = await db.prepare(
    "SELECT quota_standard, quota_premium, quota_vip FROM community WHERE id = ?",
  ).bind(COMMUNITY_ID).first<{ quota_standard: number; quota_premium: number; quota_vip: number }>()
    .catch(() => null);
  if (!quotas || !anyQuotaSet(quotas)) return;
  const tier = (ctx ?? await gateContext(author.id)).tier;
  const quota = quotaForTier(tier, quotas);
  if (quota <= 0) return;
  const { start, end } = makassarDayBounds();
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM community_posts
      WHERE community_id = ? AND author_id = ? AND deleted_at IS NULL
        AND created_at >= ? AND created_at < ?`,
  ).bind(COMMUNITY_ID, author.id, start, end).first<{ n: number }>();
  if ((row?.n ?? 0) >= quota) {
    const label = TIER_LABELS[tier];
    throw new Error(
      `Daily post limit reached: your ${label} plan allows ${quota} post${quota === 1 ? "" : "s"} per day. `
      + `Try again tomorrow (Asia/Makassar)${tier === "vip" ? "." : ", or upgrade your plan for a higher limit."}`,
    );
  }
}

export async function createPost(
  author: { id: string; role: number },
  input: { title: string; body: string; body_pt?: string; category_slug: string; image_url?: string;
    email_members?: boolean; origin?: string },
  opts: MutationOpts = {},
): Promise<{ id: string; slug: string; status: string; broadcast?: number;
  broadcast_queued?: boolean; body: string; body_pt: string;
  mention_names: Record<string, string | null> }> {
  const db = await getDb();
  // Stage D wave 1: membership/sanction, the ONE shared GateContext
  // (plan + level + quota + category gate + verdict all read it —
  // previously gateContext ran up to 4x), mention resolution, and the
  // category row are independent. Queries run in parallel; throws
  // still surface in the original assert order below.
  const canWrite = assertCanWrite(author);
  const ctxP = !canRoleNumber(author.role, "gate.view")
    ? gateContext(author.id) : Promise.resolve<GateContext | null>(null);
  const richP = resolveMemberMentions(
    normalizeRichBody(input.body, input.body_pt, "member"));
  const catP = db
    .prepare("SELECT id, label, gate_tier, gate_level, gate_read_only, slowmode_seconds FROM community_categories WHERE community_id = ? AND slug = ? AND kind = 'feed'")
    .bind(COMMUNITY_ID, input.category_slug)
    .first<{ id: string; label: string; gate_tier: string | null; gate_level: number;
      gate_read_only: number; slowmode_seconds: number | null }>();
  for (const p of [ctxP, richP, catP]) p.catch(() => {});
  await canWrite;
  const ctx = await ctxP;
  await assertPlanCanWrite(author.id, author.role, ctx);
  // Wave 2: level setting + quota config/count, independent of each
  // other; level error still surfaces before quota.
  const levelP = assertActionLevel(author, "post", ctx);
  const quotaP = assertDailyQuota(author, ctx);
  quotaP.catch(() => {});
  await levelP;
  await quotaP;
  const rich = await richP;
  input = { ...input, body: rich.body };
  const cat = await catP;
  if (!cat) throw new Error("Choose a category.");
  const categoryId = cat.id;
  const categoryGateTier = cat.gate_tier ?? null;
  const categoryGateLevel = cat.gate_level ?? 0;
  if (!canRoleNumber(author.role, "gate.view") && ctx) {
    if (cat.gate_read_only === 1) throw new Error("This category is read-only.");
    const gate = resolveEffectiveGate(
      gateForResource({ gate_tier: cat.gate_tier ?? "free", gate_level: cat.gate_level }),
      { loggedIn: true, activeMember: ctx.activeMember, tier: ctx.tier, level: ctx.level });
    if (!gate.allowed) throw new Error("This category is for a higher tier");
  }
  const id = uid();
  const baseSlug = slugifyPostTitle(input.title);
  // Wave 3: slowmode last-post check, slug collision set, and the
  // moderation verdict are independent. Slug is ONE prefix query
  // (was one query per collision); exact suffixes filtered in JS so
  // "base-foo" from another title never blocks "base-2".
  const slowP = assertSlowmode(author, categoryId, cat.slowmode_seconds);
  const slugP = db.prepare(
    "SELECT slug FROM community_posts WHERE community_id = ? AND (slug = ? OR slug LIKE ?)",
  ).bind(COMMUNITY_ID, baseSlug, `${baseSlug}-%`).all<{ slug: string }>();
  const verdictP = moderationVerdict(
    author, `${input.title} ${input.body}`, "post", rich.mentionCount, ctx);
  for (const p of [slugP, verdictP]) p.catch(() => {});
  await slowP;
  const taken = new Set((await slugP).results?.map((r) => r.slug) ?? []);
  let slug = baseSlug;
  for (let n = 2; taken.has(slug); n++) slug = `${baseSlug}-${n}`;
  const verdict = await verdictP;
  const status = verdict.status;
  await db
    .prepare(
      `INSERT INTO community_posts (id, community_id, author_id, category_id, title, body, body_pt, status, pinned, created_at, updated_at, image_url, slug, gate_tier, gate_level, hold_reason, content_fingerprint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, COMMUNITY_ID, author.id, categoryId, input.title, input.body, rich.body_pt, status, now(), now(), input.image_url ?? "", slug,
      null, 0, verdict.hold_reason,
      (await import("./automod")).contentFingerprint(`${input.title} ${input.body}`))
    .run();
  // Announcement broadcast (Kontrak D §9.2): broadcast capability
  // = staff+ only, moderators may not; frequency brake unchanged.
  // Stage D: brake claim stays synchronous (-1 = brake blocked, the
  // poster learns immediately); recipient resolution + outbox inserts
  // move behind waitUntil, so `broadcast` (queued count) is only
  // known on the no-defer path — deferred returns broadcast_queued.
  let broadcast: number | undefined;
  let broadcastQueued: boolean | undefined;
  if (input.email_members && !opts.suppressEmail && canRoleNumber(author.role, "broadcast") && status === "published") {
    const bOpts = {
      postId: id, slug, title: input.title, body: input.body, bodyPt: rich.body_pt,
      authorId: author.id, origin: input.origin,
      gateTier: categoryGateTier,
      gateLevel: categoryGateLevel,
    };
    if (opts.defer) {
      if (await claimBroadcast()) {
        opts.defer(enqueueBroadcast(bOpts));
        broadcastQueued = true;
      } else broadcast = -1;
    } else {
      broadcast = await broadcastAnnouncement(bOpts);
    }
  }
  // A normal post notifies via mentions (bell) and reaches
  // members by email through the plan recap.
  if (status === "published" && rich.memberIds.length) {
    await sideEffect(opts, (async () => {
      const recipients = await mentionRecipients(rich.memberIds, {
        tier: categoryGateTier ?? "free", level: categoryGateLevel }, id);
      await notifyMentions({ actorId: author.id, memberIds: recipients,
        kind: "post", href: `${COMMUNITY_PATH}/feed/${slug}`, contentKey: `post:${id}`,
        title: input.title, excerpt: rich.body });
    })());
  }
  if (status === "pending")
    await sideEffect(opts, (async () => {
      const authorName = await displayNameOf(author.id);
      const title = cleanTitle(input.title) || "Untitled post";
      const excerpt = excerptOf(rich.body);
      const subject = `Post waiting for approval: "${title}" by ${authorName}`;
      await notifyEvent({
        kind: "team", actorId: author.id, audience: "moderators",
        categoryId, excludeUserId: author.id,
        // Fragment: bell UI/summary prefixes the actor name.
        text: `posted "${title}" in ${cat.label} — waiting for approval`,
        href: `${COMMUNITY_PATH}/manage#overview`,
        email: {
          subject,
          body: `${authorName} posted "${title}" in ${cat.label}. It is waiting in the moderation queue because ${humanHoldReason(verdict.hold_reason)}.${excerpt ? `\n\n"${excerpt}"` : ""}`,
          ctaLabel: "Review in Manage", ctaPath: `${COMMUNITY_PATH}/manage#overview`,
        },
        emailKind: "queue_pending",
        dedupeKey: `queue-post:${id}`,
      });
    })().catch(() => {}));
  return { id, slug, status, broadcast, broadcast_queued: broadcastQueued,
    body: rich.body, body_pt: rich.body_pt, mention_names: rich.mentionNames };
}

export async function createComment(
  author: { id: string; role: number },
  input: { post_id: string; parent_id?: string; reply_to_id?: string;
    body: string; body_pt?: string },
  opts: MutationOpts = {},
): Promise<{ id: string; status: string; body: string; body_pt: string;
  parent_id: string | null; reply_to_id: string | null;
  mention_names: Record<string, string | null> }> {
  const db = await getDb();
  // Stage D wave 1 (see createPost): asserts, shared GateContext,
  // post row, mention resolution, parent row, and category/slowmode
  // are independent queries. Throws surface in original order.
  const canWrite = assertCanWrite(author);
  const ctxP = !canRoleNumber(author.role, "gate.view")
    ? gateContext(author.id) : Promise.resolve<GateContext | null>(null);
  const postP = getPost(input.post_id);
  const richP = resolveMemberMentions(
    normalizeRichBody(input.body, input.body_pt, "member"));
  // One reply level (2-level Skool thread, C3): a reply to a reply
  // attaches to the top-level root, but reply_to_id names the exact
  // comment answered so the notification reaches that person, not the
  // root author. The target row is verified in this post; a parent_id
  // that disagrees with the target's root is rejected, never trusted.
  const replyTargetId = input.reply_to_id || input.parent_id;
  const parentP = replyTargetId
    ? db.prepare(
        `SELECT cm.id, cm.parent_id, cm.author_id,
                COALESCE(tp.author_id, cm.author_id) AS top_author_id
           FROM community_comments cm
           LEFT JOIN community_comments tp ON tp.id = cm.parent_id
          WHERE cm.id = ? AND cm.post_id = ? AND cm.deleted_at IS NULL
            AND cm.status = 'published'`,
      ).bind(replyTargetId, input.post_id)
        .first<{ id: string; parent_id: string | null; author_id: string;
          top_author_id: string }>()
    : Promise.resolve(null);
  const postCatP = db.prepare(
    `SELECT p.category_id, c.slowmode_seconds, c.label AS category_label
       FROM community_posts p
      LEFT JOIN community_categories c ON c.id = p.category_id
      WHERE p.id = ?`,
  ).bind(input.post_id)
    .first<{ category_id: string | null; slowmode_seconds: number | null;
      category_label: string | null }>();
  for (const p of [ctxP, postP, richP, parentP, postCatP]) p.catch(() => {});
  await canWrite;
  const ctx = await ctxP;
  await assertPlanCanWrite(author.id, author.role, ctx);
  await assertActionLevel(author, "comment", ctx);
  const post = await postP;
  if (!post || post.status !== "published") throw new Error("Post not found");
  if (!canRoleNumber(author.role, "gate.view") && ctx) {
    if (post.category_read_only === 1) throw new Error("This category is read-only.");
    if (post.author_id !== author.id) {
      const result = resolveEffectiveGate(postGate(post),
        { loggedIn: true, activeMember: ctx.activeMember, tier: ctx.tier, level: ctx.level,
          override: ctx.overrides.has(`post:${post.id}`) });
      if (!result.allowed) throw new Error("This post is for a higher tier");
    }
  }
  let parentId: string | null = null;
  let replyToAuthorId: string | null = null;
  if (replyTargetId) {
    const parent = await parentP;
    if (!parent) throw new Error("Parent comment not found");
    parentId = parent.parent_id ?? parent.id;
    if (input.parent_id && input.parent_id !== parentId
      && input.parent_id !== parent.id)
      throw new Error("Parent comment not found");
    // The person actually answered: the reply_to target when given,
    // else the root author (legacy parent_id-only callers).
    replyToAuthorId = input.reply_to_id ? parent.author_id : parent.top_author_id;
  }
  const rich = await richP;
  if (!rich.body.trim()) throw new Error("Write a comment first.");
  if (rich.body.length > COMMENT_MAX_CHARS) throw new Error("Comment is too long — max 5,000 characters.");
  input = { ...input, body: rich.body };
  const postCat = await postCatP;
  const id = uid();
  // Wave 2: slowmode + verdict independent.
  const slowP = assertSlowmode(
    author, postCat?.category_id ?? null, postCat?.slowmode_seconds);
  const verdictP = moderationVerdict(
    author, input.body, "comment", rich.mentionCount, ctx);
  verdictP.catch(() => {});
  await slowP;
  const verdict = await verdictP;
  const status = verdict.status;
  await db
    .prepare(
      `INSERT INTO community_comments (id, community_id, post_id, parent_id, author_id, body, body_pt, status, created_at, hold_reason, content_fingerprint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, COMMUNITY_ID, input.post_id, parentId, author.id, input.body, rich.body_pt, status, now(), verdict.hold_reason,
      (await import("./automod")).contentFingerprint(input.body))
    .run();
  if (status === "published") {
    // Stage D: author/parent/mention notifications leave the
    // response path together behind waitUntil when available.
    // C8: comment notifications deep-link to the comment itself
    // (?comment=<id> scrolls + highlights in the post modal).
    const commentHref = `${COMMUNITY_PATH}/feed/${post.slug ?? input.post_id}?comment=${id}`;
    await notifyCommentRecipients({ commentId: id, authorId: author.id,
      postId: input.post_id, postSlug: post.slug, postAuthorId: post.author_id,
      parentAuthorId: replyToAuthorId, hasParent: !!parentId, defer: opts.defer,
      postTitle: post.title, commentBody: rich.body });
    await sideEffect(opts, (async () => {
      if (rich.memberIds.length) {
        const gate = postGate(post);
        // The @mention prefilled for a reply-to-reply must not double-
        // notify the person already told "replied to your comment"
        // (nor the post author, already told above).
        const mentionIds = rich.memberIds.filter(
          (mid) => mid !== replyToAuthorId && mid !== post.author_id);
        const recipients = await mentionRecipients(mentionIds, gate, input.post_id);
        await notifyMentions({ actorId: author.id, memberIds: recipients,
          kind: "comment", href: commentHref,
          contentKey: `comment:${id}`,
          title: post.title, excerpt: rich.body });
      }
    })());
  }
  if (status === "pending")
    await sideEffect(opts, (async () => {
      const authorName = await displayNameOf(author.id);
      const title = cleanTitle(post.title) || "a post";
      const excerpt = excerptOf(rich.body);
      const category = postCat?.category_label ? ` in ${postCat.category_label}` : "";
      await notifyEvent({
        kind: "team", actorId: author.id, audience: "moderators",
        categoryId: postCat?.category_id ?? null, excludeUserId: author.id,
        // Fragment: bell UI/summary prefixes the actor name.
        text: `commented on "${title}"${category} — waiting for approval`,
        href: `${COMMUNITY_PATH}/manage#overview`,
        email: {
          subject: `Comment waiting for approval on "${title}" by ${authorName}`,
          body: `${authorName} commented on "${title}"${category}. The comment is waiting in the moderation queue because ${humanHoldReason(verdict.hold_reason)}.${excerpt ? `\n\n"${excerpt}"` : ""}`,
          ctaLabel: "Review in Manage", ctaPath: `${COMMUNITY_PATH}/manage#overview`,
        },
        emailKind: "queue_pending",
        dedupeKey: `queue-comment:${id}`,
      });
    })().catch(() => {}));
  return { id, status, body: rich.body, body_pt: rich.body_pt,
    parent_id: parentId, reply_to_id: input.reply_to_id ?? null,
    mention_names: rich.mentionNames };
}

export async function toggleLike(
  user: { id: string; role?: number },
  targetType: "post" | "comment",
  targetId: string,
  opts: MutationOpts = {},
): Promise<{ liked: boolean; like_count: number }> {
  const userId = user.id;
  const db = await getDb();
  // Stage D wave 1: membership/ban, sanction, shared GateContext
  // (plan read-only + gate), target, and existing-like are all
  // independent reads. Throws surface in original order below.
  // Only published, visible targets can be liked (no points for pending/
  // hidden/deleted content). Un-liking stays allowed if it was hidden since.
  const gateCols = `p.gate_tier, p.gate_level, c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level`;
  const activeP = assertActiveMember(user);
  const sanctionP = !canRoleNumber(user.role, "gate.view")
    ? assertNotSanctioned(user.id, "interact") : Promise.resolve();
  const ctxP = !canRoleNumber(user.role, "gate.view")
    ? gateContext(userId) : Promise.resolve<GateContext | null>(null);
  const targetP = targetType === "post"
    ? db.prepare(
        `SELECT p.author_id AS x, p.id AS post_id, p.title AS post_title, ${gateCols} FROM community_posts p
         LEFT JOIN community_categories c ON c.id = p.category_id
         WHERE p.id = ? AND p.community_id = ? AND p.status = 'published' AND p.deleted_at IS NULL`,
      ).bind(targetId, COMMUNITY_ID).first<any>()
    : db.prepare(
        `SELECT cm.author_id AS x, p.id AS post_id, p.title AS post_title, ${gateCols} FROM community_comments cm
         JOIN community_posts p ON p.id = cm.post_id
         LEFT JOIN community_categories c ON c.id = p.category_id
         WHERE cm.id = ? AND cm.community_id = ? AND cm.status = 'published'
           AND cm.deleted_at IS NULL AND p.status = 'published' AND p.deleted_at IS NULL`,
      ).bind(targetId, COMMUNITY_ID).first<any>();
  const existingP = db
    .prepare(
      "SELECT 1 AS x FROM community_likes WHERE user_id = ? AND target_type = ? AND target_id = ?",
    )
    .bind(userId, targetType, targetId)
    .first<{ x: number }>();
  for (const p of [sanctionP, ctxP, targetP, existingP]) p.catch(() => {});
  await activeP;
  await sanctionP;
  const ctx = await ctxP;
  await assertPlanCanWrite(user.id, user.role ?? 0, ctx);
  const [target, existing] = await Promise.all([targetP, existingP]);
  if (!existing && !target) throw new Error("Post not found");
  // Like checks the same gate as reading: no points/activity on a post
  // the liker cannot open. Un-liking stays allowed (existing branch).
  if (!existing && target && target.x !== userId && !canRoleNumber(user.role, "gate.view") && ctx) {
    const result = resolveEffectiveGate(postGate(target),
      { loggedIn: true, activeMember: ctx.activeMember, tier: ctx.tier, level: ctx.level,
        override: ctx.overrides.has(`post:${target.post_id}`) });
    if (!result.allowed) throw new Error("This post is for a higher tier");
  }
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
  // Stored count, maintained by trigger on the like row just written.
  // Count read and points award are independent — one wave. Points
  // stay awaited (not deferred): a rapid like→unlike must not let a
  // deferred award land after the revoke.
  const [count] = await Promise.all([
    db.prepare(targetType === "post"
      ? "SELECT like_count AS n FROM community_posts WHERE id = ?"
      : "SELECT like_count AS n FROM community_comments WHERE id = ?")
      .bind(targetId)
      .first<{ n: number }>(),
    onLikeToggled(userId, targetType, targetId, !existing),
  ]);
  if (!existing && target) {
    // Bell only (summary reads the bell), aggregated per target:
    // 100 likes = 1 row. C8 deep link: a liked comment opens its
    // post at the comment.
    await sideEffect(opts, (async () => {
      const title = cleanTitle(target.post_title);
      await notifyEvent({
      kind: "like", actorId: userId,
      recipients: [{ user_id: target.x, email: "" }],
      // Fragment: bell UI/summary prefixes the actor name.
      text: targetType === "post"
        ? `liked your post${title ? ` "${title}"` : ""}`
        : `liked your comment${title ? ` on "${title}"` : ""}`,
      href: targetType === "post" ? `${COMMUNITY_PATH}/feed/${targetId}`
        : `${COMMUNITY_PATH}/feed/${target.post_id}?comment=${targetId}`,
      dedupeKey: `like:${targetType}:${targetId}:${userId}`,
      groupKey: `like:${targetId}`,
      });
    })().catch(() => {}));
  }
  return { liked: !existing, like_count: count?.n ?? 0 };
}

// ---------- Moderation ----------

export interface QueueReport {
  id: string; reason: string; weight: number;
  reporter_id: string; reporter_name: string; created_at: string;
}
export interface QueueItem {
  kind: "post" | "comment";
  id: string;
  author_id: string;
  author_name: string;
  title: string;
  excerpt: string;
  // PT for the excerpt render (ED-26): moderation shows the same
  // anchors/chips members see, never the plain projection.
  excerpt_pt?: string;
  /** Live mention labels for the excerpt render (see RichBody). */
  mention_names?: Record<string, string | null>;
  category_label: string | null;
  post_id: string;
  post_title: string;
  created_at: string;
  status: string;
  hold_reason: string;
  report_count: number;
  report_weight: number;
  reports: QueueReport[];
  category_id: string | null;
  author_history: {
    joined_at: string | null; trusted: number; approved_count: number;
    posts_published: number; posts_hidden: number;
    comments_published: number; comments_hidden: number;
    reports_received: number; sanctions: number; warnings: number;
  };
}

export interface ModerationQueue {
  posts: PostRow[];
  comments: (CommentRow & { post_title: string })[];
  items: QueueItem[];
  // Contract 4 ban-evasion review signals (staff/global moderator only;
  // category-scoped moderators never see identity evidence).
  signals?: import("./evasion").ReviewSignal[];
}

// Pagination math lives in src/lib/pagination (one owner, phase 1).
/** The ONE queue-target definition (audit §3.12): pending posts +
 *  pending comments + open-reported targets that still exist (not
 *  deleted). Badge count, queue total, and queue page all read this
 *  fragment so the numbers can never disagree. Scope fragments are
 *  category-moderator restrictions (empty = staff/global). Binds, in
 *  order: community, post-scope…, community, comment-scope…,
 *  community, report-scope… (report scope binds its cats twice). */
export function queueTargetsSql(postScope = "", commentScope = "", reportScope = ""): string {
  return `SELECT 'post' AS kind, p.id AS id, p.created_at AS since, p.author_id AS author_id
         FROM community_posts p
        WHERE p.community_id = ? AND p.deleted_at IS NULL AND p.status = 'pending'${postScope}
       UNION ALL
       SELECT 'comment', cm.id, cm.created_at, cm.author_id
         FROM community_comments cm
        WHERE cm.community_id = ? AND cm.deleted_at IS NULL AND cm.status = 'pending'${commentScope}
       UNION ALL
       SELECT r.target_type, r.target_id, r.created_at,
              COALESCE(rp.author_id, rc.author_id, '')
         FROM community_reports r
         LEFT JOIN community_posts rp
           ON r.target_type = 'post' AND rp.id = r.target_id AND rp.deleted_at IS NULL
         LEFT JOIN community_comments rc
           ON r.target_type = 'comment' AND rc.id = r.target_id AND rc.deleted_at IS NULL
        WHERE r.community_id = ? AND r.status = 'open'${reportScope}
          AND (rp.id IS NOT NULL OR rc.id IS NOT NULL)`;
}

/** Staff badge count: distinct targets waiting (pending, spam-held,
 *  reported, or auto-hidden) — same definition as the queue itself,
 *  plus open review signals (which the queue lists separately). */
export async function pendingCounts(): Promise<{ moderation: number; quests: number }> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM (
          SELECT kind, id FROM (${queueTargetsSql()}) GROUP BY kind, id
        )) AS moderation,
        (SELECT COUNT(*) FROM community_quest_submissions WHERE community_id = ? AND status = 'pending') AS quests`,
  ).bind(COMMUNITY_ID, COMMUNITY_ID, COMMUNITY_ID, COMMUNITY_ID)
    .first<{ moderation: number; quests: number }>();
  const signals = await (await import("./evasion")).openSignalCount().catch(() => 0);
  return { moderation: (row?.moderation ?? 0) + signals, quests: row?.quests ?? 0 };
}

/** One-door queue (Contract 1): pending first-posts, spam holds,
 *  member-reported published content, and auto-hidden reported content
 *  in a single list, merged per target with its open reports attached. */
export async function moderationQueue(page = 1, actor?: ActorContext): Promise<ModerationQueue & { total: number; page: number; pages: number }> {
  const db = await getDb();
  const limit = 20;
  // Category moderator scope in SQL (not post-filter): staff/global see
  // all; assigned moderator only their categories (uncategorized =
  // staff/global only).
  const scoped = !!actor && !isStaffActor(actor) && !actor.moderatorCategories.includes("");
  const cats = scoped ? actor!.moderatorCategories.filter(Boolean) : [];
  const ph = cats.map(() => "?").join(",");
  const postScope = scoped ? (cats.length ? ` AND p.category_id IN (${ph})` : " AND 1 = 0") : "";
  const commentScope = scoped ? (cats.length
    ? ` AND cm.post_id IN (SELECT id FROM community_posts WHERE category_id IN (${ph}))` : " AND 1 = 0") : "";
  const reportScope = scoped ? (cats.length
    ? ` AND ((r.target_type = 'post' AND r.target_id IN (SELECT id FROM community_posts WHERE category_id IN (${ph})))
        OR (r.target_type = 'comment' AND r.target_id IN (SELECT cm2.id FROM community_comments cm2
             JOIN community_posts p2 ON p2.id = cm2.post_id WHERE p2.category_id IN (${ph}))))`
    : " AND 1 = 0") : "";
  const scopeBinds = scoped && cats.length ? cats : [];
  // Distinct waiting targets with their earliest waiting-since time.
  const countRow = await db.prepare(
    `SELECT COUNT(*) AS n FROM (
       SELECT kind, id FROM (${queueTargetsSql(postScope, commentScope, reportScope)})
       GROUP BY kind, id
     )`,
  ).bind(COMMUNITY_ID, ...scopeBinds, COMMUNITY_ID, ...scopeBinds, COMMUNITY_ID, ...scopeBinds, ...scopeBinds).first<{ n: number }>();
  const total = countRow?.n ?? 0;
  const { pages, page: current, offset } = pageMeta(total, page, limit);
  // Stage 4 priority: VIP authors' held/reported items review first,
  // then Premium, then Standard; oldest waiting first within a tier.
  // Author comes from the target row itself (report rows join back to
  // their post/comment), tier from the one-plan membership state.
  const targets = await db.prepare(
    `SELECT kind, id, MIN(since) AS since, MAX(author_id) AS author_id FROM (
       ${queueTargetsSql(postScope, commentScope, reportScope)}
     ) GROUP BY kind, id
     ORDER BY ${priorityRankSql(effectiveTierSql(`'${COMMUNITY_ID}'`, "author_id"))} DESC,
              since ASC, id ASC LIMIT ? OFFSET ?`,
  ).bind(COMMUNITY_ID, ...scopeBinds, COMMUNITY_ID, ...scopeBinds, COMMUNITY_ID, ...scopeBinds, ...scopeBinds, limit, offset)
    .all<{ kind: string; id: string; since: string }>();
  const rows = targets.results ?? [];
  const postIds = rows.filter((r) => r.kind === "post").map((r) => r.id);
  const commentIds = rows.filter((r) => r.kind === "comment").map((r) => r.id);
  const posts = postIds.length
    ? (await db.prepare(`${POST_SELECT} WHERE p.id IN (${postIds.map(() => "?").join(",")})`).bind(...postIds).all<PostRow>()).results ?? []
    : [];
  const comments = commentIds.length
    ? (await db.prepare(
        `SELECT cm.id, cm.parent_id, cm.author_id, COALESCE(pr.display_name, '') AS author_name,
                COALESCE(pr.avatar_url, '') AS author_avatar_url,
                CASE WHEN cm.deleted_at IS NULL THEN cm.body ELSE '' END AS body, CASE WHEN cm.deleted_at IS NULL THEN cm.body_pt ELSE '' END AS body_pt, cm.status, cm.created_at, cm.deleted_at, 0 AS like_count, cm.post_id, p.title AS post_title, cm.hold_reason, p.category_id, c2.label AS category_label
         FROM community_comments cm
         JOIN community_posts p ON p.id = cm.post_id
         LEFT JOIN community_categories c2 ON c2.id = p.category_id
         LEFT JOIN community_profiles pr ON pr.user_id = cm.author_id
         WHERE cm.id IN (${commentIds.map(() => "?").join(",")})`,
      ).bind(...commentIds).all<CommentRow & { post_title: string; hold_reason?: string; category_id?: string | null; category_label?: string | null }>()).results ?? []
    : [];
  // Open reports for this page's targets, grouped.
  const reportRows = rows.length
    ? (await db.prepare(
        `SELECT r.id, r.target_type, r.target_id, r.reason, r.weight, r.reporter_id, r.created_at,
                COALESCE(pr.display_name, '') AS reporter_name
         FROM community_reports r
         LEFT JOIN community_profiles pr ON pr.user_id = r.reporter_id
         WHERE r.community_id = ? AND r.status = 'open'
           AND r.target_id IN (${rows.map(() => "?").join(",")})
         ORDER BY r.created_at ASC`,
      ).bind(COMMUNITY_ID, ...rows.map((r) => r.id))
        .all<QueueReport & { target_type: string; target_id: string }>()).results ?? []
    : [];
  const reportsByTarget = new Map<string, QueueReport[]>();
  for (const r of reportRows) {
    const key = `${r.target_type}:${r.target_id}`;
    (reportsByTarget.get(key) ?? reportsByTarget.set(key, []).get(key)!).push(r);
  }
  const order = new Map(rows.map((r, i) => [r.id, i]));
  posts.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  comments.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const postById = new Map(posts.map((p) => [p.id, p]));
  const commentById = new Map(comments.map((c) => [c.id, c]));
  // hold_reason/status for posts (not in POST_SELECT).
  const postMeta = postIds.length
    ? new Map(((await db.prepare(
        `SELECT id, status, hold_reason, category_id FROM community_posts WHERE id IN (${postIds.map(() => "?").join(",")})`,
      ).bind(...postIds).all<{ id: string; status: string; hold_reason: string; category_id: string | null }>()).results ?? [])
        .map((r) => [r.id, r]))
    : new Map<string, { status: string; hold_reason: string; category_id: string | null }>();
  const authorIds = [...new Set([...posts.map((x) => x.author_id), ...comments.map((x) => x.author_id)])];
  const historyByAuthor = new Map<string, QueueItem["author_history"]>();
  if (authorIds.length) {
    const hrows = (await db.prepare(
      `SELECT m.user_id, m.joined_at, m.trusted, COALESCE(m.approved_count, 0) AS approved_count,
         (SELECT COUNT(*) FROM community_posts WHERE community_id = m.community_id AND author_id = m.user_id AND status = 'published' AND deleted_at IS NULL) AS posts_published,
         (SELECT COUNT(*) FROM community_posts WHERE community_id = m.community_id AND author_id = m.user_id AND status = 'hidden') AS posts_hidden,
         (SELECT COUNT(*) FROM community_comments WHERE community_id = m.community_id AND author_id = m.user_id AND status = 'published' AND deleted_at IS NULL) AS comments_published,
         (SELECT COUNT(*) FROM community_comments WHERE community_id = m.community_id AND author_id = m.user_id AND status = 'hidden') AS comments_hidden,
         (SELECT COUNT(*) FROM community_reports r WHERE r.community_id = m.community_id AND (
            (r.target_type = 'post' AND r.target_id IN (SELECT id FROM community_posts WHERE author_id = m.user_id)) OR
            (r.target_type = 'comment' AND r.target_id IN (SELECT id FROM community_comments WHERE author_id = m.user_id)))) AS reports_received,
         (SELECT COUNT(*) FROM community_member_sanctions WHERE community_id = m.community_id AND user_id = m.user_id) AS sanctions,
         (SELECT COUNT(*) FROM community_member_sanctions WHERE community_id = m.community_id AND user_id = m.user_id AND kind = 'warn') AS warnings
       FROM community_memberships m
       WHERE m.community_id = ? AND m.user_id IN (${authorIds.map(() => "?").join(",")})`,
    ).bind(COMMUNITY_ID, ...authorIds).all<any>().catch(() => ({ results: [] as any[] }))).results ?? [];
    for (const h of hrows) historyByAuthor.set(h.user_id, h);
  }
  const emptyHistory = { joined_at: null, trusted: 0, approved_count: 0, posts_published: 0, posts_hidden: 0,
    comments_published: 0, comments_hidden: 0, reports_received: 0, sanctions: 0, warnings: 0 };
  const items: QueueItem[] = rows.flatMap((r): QueueItem[] => {
    const reports = reportsByTarget.get(`${r.kind}:${r.id}`) ?? [];
    const base = {
      report_count: reports.length,
      report_weight: reports.reduce((n, x) => n + (x.weight ?? 1), 0),
      reports,
    };
    if (r.kind === "post") {
      const p = postById.get(r.id);
      if (!p) return [];
      const d = postDisplay(p.title, p.body);
      const meta = postMeta.get(p.id);
      return [{ kind: "post" as const, id: p.id, author_id: p.author_id, author_name: p.author_name,
        title: d.title, excerpt: d.body.slice(0, 240),
        // PT matches the stored body; legacy title-embed re-derivation
        // (d.body !== p.body) falls back to the plain excerpt.
        excerpt_pt: d.body === p.body ? p.body_pt : undefined,
        category_label: p.category_label,
        post_id: p.id, post_title: d.title, created_at: p.created_at,
        status: meta?.status ?? p.status, hold_reason: meta?.hold_reason ?? "", category_id: meta?.category_id ?? null,
        author_history: historyByAuthor.get(p.author_id) ?? emptyHistory, ...base }];
    }
    const c = commentById.get(r.id);
    return c ? [{ kind: "comment" as const, id: c.id, author_id: c.author_id, author_name: c.author_name,
      title: bodyExcerpt(c.body, c.body_pt, 120) || postDisplay(c.body.split("\n")[0] ?? "", "").title,
      excerpt: c.body.slice(0, 240), excerpt_pt: c.body_pt,
      category_label: c.category_label ?? null,
      post_id: (c as { post_id?: string }).post_id ?? "",
      post_title: postDisplay(c.post_title, "").title, created_at: c.created_at,
      status: c.status, hold_reason: c.hold_reason ?? "", category_id: c.category_id ?? null,
      author_history: historyByAuthor.get(c.author_id) ?? emptyHistory, ...base }] : [];
  });
  const signals = scoped ? [] : await (await import("./evasion")).listReviewSignals().catch(() => []);
  const mentionNames = await mentionNamesRecord(items.map((i) => i.excerpt_pt)).catch(() => ({}));
  for (const item of items) item.mention_names = mentionNames;
  return { posts, comments, items, total, page: current, pages, signals };
}

/** Resolve every open report on a target + tell reporters the outcome. */
async function resolveReports(
  actor: string, targetType: "post" | "comment", targetId: string,
  resolution: "actioned" | "dismissed", href: string,
  opts: MutationOpts = {}, title?: string,
): Promise<void> {
  const db = await getDb();
  const open = (await db.prepare(
    `SELECT id, reporter_id FROM community_reports
     WHERE community_id = ? AND target_type = ? AND target_id = ? AND status = 'open'`,
  ).bind(COMMUNITY_ID, targetType, targetId).all<{ id: string; reporter_id: string }>()).results ?? [];
  if (!open.length) return;
  await db.prepare(
    `UPDATE community_reports SET status = 'resolved', resolution = ?,
       resolved_by = ?, resolved_at = ?
     WHERE community_id = ? AND target_type = ? AND target_id = ? AND status = 'open'`,
  ).bind(resolution, actor, now(), COMMUNITY_ID, targetType, targetId).run();
  const what = title
    ? targetType === "post"
      ? `the post "${cleanTitle(title)}"` : `the comment on "${cleanTitle(title)}"`
    : `that ${targetType}`;
  const text = resolution === "actioned"
    ? `Thanks for reporting — a moderator reviewed ${what} and took action.`
    : `Thanks for reporting — a moderator reviewed ${what} and kept it.`;
  const reporterIds = [...new Set(open.map((r) => r.reporter_id))];
  await sideEffect(opts, (async () => {
    for (const reporterId of reporterIds)
      await notifyEvent({
        kind: "moderation", actorId: actor,
        recipients: [{ user_id: reporterId, email: "" }],
        text, href,
        dedupeKey: `report-resolved:${targetType}:${targetId}:${resolution}:${reporterId}`,
      }).catch(() => {});
  })());
}

/** THE one trust door (Fase 2): Overview "Trust author", Manage
 *  Members trust/untrust, bulk trust/untrust and MCP
 *  set_member_trusted all land here — same flag, same approved
 *  floor, same queued-content approval, same notice, same audit
 *  action. Trusting approves everything of theirs still queued
 *  (never auto-hidden reported content); untrusting only clears
 *  the flag, published content stays published. */
export async function setMemberTrust(
  actor: string, userId: string, trusted: boolean,
  opts: { reason?: string; actorContext?: ActorContext; defer?: DeferFn } = {},
): Promise<void> {
  const db = await getDb();
  if (opts.actorContext && !canModerateCategory(opts.actorContext, null) && !opts.actorContext.moderatorCategories.includes(""))
    throw new Error("Category moderators cannot trust members globally.");
  await db
    .prepare(trusted
      ? "UPDATE community_memberships SET trusted = 1, approved_count = MAX(approved_count, ?) WHERE community_id = ? AND user_id = ?"
      : "UPDATE community_memberships SET trusted = 0 WHERE community_id = ? AND user_id = ?")
    .bind(...(trusted ? [TRUST_APPROVALS, COMMUNITY_ID, userId] : [COMMUNITY_ID, userId]))
    .run();
  if (!trusted) {
    await logAdmin(actor, "member.untrust", userId, "", opts.reason ?? "");
    return;
  }
  // Trusting also approves everything of theirs still queued (audit M8),
  // but never resurrects auto-hidden reported content. Held mentions
  // notify only now that the content is published (ED-19).
  const heldPosts = (await db.prepare(
    `SELECT p.id, p.slug, p.title, p.body, p.body_pt, p.gate_tier, p.gate_level,
            c.slug AS category_slug,
            c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level
       FROM community_posts p LEFT JOIN community_categories c ON c.id = p.category_id
      WHERE p.community_id = ? AND p.author_id = ? AND p.status = 'pending'`,
  ).bind(COMMUNITY_ID, userId).all<any>().catch(() => ({ results: [] as any[] }))).results ?? [];
  const heldComments = (await db.prepare(
    `SELECT cm.id, cm.post_id, cm.parent_id, cm.body, cm.body_pt, p.gate_tier, p.gate_level,
            p.author_id AS post_author_id, p.slug AS post_slug, p.title AS post_title,
            (SELECT author_id FROM community_comments WHERE id = cm.parent_id) AS parent_author_id,
            c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level
       FROM community_comments cm JOIN community_posts p ON p.id = cm.post_id
       LEFT JOIN community_categories c ON c.id = p.category_id
      WHERE cm.community_id = ? AND cm.author_id = ? AND cm.status = 'pending'`,
  ).bind(COMMUNITY_ID, userId).all<any>().catch(() => ({ results: [] as any[] }))).results ?? [];
  await db.prepare("UPDATE community_posts SET status = 'published', hold_reason = '', updated_at = ? WHERE community_id = ? AND author_id = ? AND status = 'pending'").bind(now(), COMMUNITY_ID, userId).run();
  await db.prepare("UPDATE community_comments SET status = 'published', hold_reason = '' WHERE community_id = ? AND author_id = ? AND status = 'pending'").bind(COMMUNITY_ID, userId).run();
  for (const held of heldPosts) {
    await notifyStoredMentions({ actorId: userId, body_pt: held.body_pt,
      kind: "post", href: `${COMMUNITY_PATH}/feed/${held.slug ?? held.id}`,
      contentKey: `post:${held.id}`, defer: opts.defer, postId: held.id,
      gate: postGate(held), title: held.title, excerpt: held.body });
    // Category-subscriber mail deleted in Batch 2 — nothing here.
  }
  for (const held of heldComments) {
    await notifyStoredMentions({ actorId: userId, body_pt: held.body_pt,
      kind: "comment", href: `${COMMUNITY_PATH}/feed/${held.post_slug ?? held.post_id}?comment=${held.id}`,
      contentKey: `comment:${held.id}`, gate: postGate(held), postId: held.post_id, defer: opts.defer,
      excludeIds: [held.post_author_id, held.parent_author_id].filter(Boolean),
      title: held.post_title, excerpt: held.body });
    // Stage 7: pending comment approved via trust — post/parent
    // authors get the bell + email they missed while it was held.
    await notifyCommentRecipients({ commentId: held.id, authorId: userId,
      postId: held.post_id, postSlug: held.post_slug,
      postAuthorId: held.post_author_id, parentAuthorId: held.parent_author_id,
      hasParent: !!held.parent_id, defer: opts.defer,
      postTitle: held.post_title, commentBody: held.body });
  }
  // Stage 7: the author themself hears their queued content was
  // approved (single approve already bells + emails the author;
  // trust used to publish silently). One summary, deduped per batch.
  const heldCount = heldPosts.length + heldComments.length;
  if (heldCount) {
    const firstHeldId = heldPosts[0]?.id ?? heldComments[0]?.id;
    const titles = [
      ...heldPosts.map((h: any) => `post "${cleanTitle(h.title) || "Untitled post"}"`),
      ...heldComments.map((h: any) => `comment on "${cleanTitle(h.post_title) || "a post"}"`),
    ];
    const shown = titles.slice(0, 5).join(", ")
      + (titles.length > 5 ? `, and ${titles.length - 5} more` : "");
    const firstHref = heldPosts[0]
      ? `${COMMUNITY_PATH}/feed/${heldPosts[0].slug ?? heldPosts[0].id}`
      : `${COMMUNITY_PATH}/feed/${heldComments[0].post_slug ?? heldComments[0].post_id}?comment=${heldComments[0].id}`;
    const text = `You are now a trusted member — your queued ${heldCount === 1 ? "item was" : `${heldCount} items were`} approved and ${heldCount === 1 ? "is" : "are"} now visible: ${shown}.`;
    const body = `${text} Your future posts publish immediately.${opts.reason?.trim() ? ` Reason: ${opts.reason.trim()}` : ""}`;
    await sideEffect(opts, (async () => notifyEvent({
      kind: "moderation", actorId: actor,
      recipients: [{ user_id: userId, email: await emailForUser(userId).catch(() => "") }],
      text, href: firstHref,
      email: { subject: `Approved and now visible: ${shown}`,
        body, ctaLabel: "View your content", ctaPath: firstHref },
      emailKind: "moderation_decision",
      dedupeKey: `trust-approve:${firstHeldId}:${heldCount}`,
    }))().catch(() => {}));
  }
  await logAdmin(actor, trusted ? "member.trust" : "member.untrust", userId, "", opts.reason ?? "");
}

export async function moderate(
  action: "approve" | "hide" | "pin" | "unpin" | "trust" | "dismiss" | "restore",
  targetType: "post" | "comment" | "member",
  targetId: string,
  actor = "moderator",
  opts: { skipQueue?: boolean; reason?: string; actorContext?: ActorContext;
    defer?: DeferFn } = {},
): Promise<ModerationQueue> {
  const db = await getDb();
  if (action === "trust" && targetType === "member") {
    await setMemberTrust(actor, targetId, true, opts);
  } else if (targetType === "post" || targetType === "comment") {
    const table = targetType === "post" ? "community_posts" : "community_comments";
    const row = await db.prepare(
      targetType === "post"
        ? `SELECT p.author_id, p.status, p.slug, p.title, p.title AS post_title, p.body, p.id AS post_id, p.category_id,
                  p.body_pt, p.gate_tier, p.gate_level, c.slug AS category_slug, c.label AS category_label,
                  c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level
             FROM community_posts p LEFT JOIN community_categories c ON c.id = p.category_id
            WHERE p.id = ?`
        : `SELECT cm.author_id, cm.status, cm.post_id, cm.parent_id, p.category_id, cm.body, cm.body_pt,
                  p.author_id AS post_author_id, p.slug, p.title AS post_title, c.label AS category_label,
                  (SELECT author_id FROM community_comments WHERE id = cm.parent_id) AS parent_author_id,
                  p.gate_tier, p.gate_level,
                  c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level
             FROM community_comments cm JOIN community_posts p ON p.id = cm.post_id
             LEFT JOIN community_categories c ON c.id = p.category_id
            WHERE cm.id = ?`,
    ).bind(targetId).first<{ author_id: string; status: string; slug?: string | null;
      title?: string | null; post_title?: string | null; body?: string | null;
      category_slug?: string | null; category_label?: string | null;
      parent_id?: string | null; post_author_id?: string | null;
      parent_author_id?: string | null;
      post_id: string; category_id?: string | null; body_pt?: string | null;
      gate_tier?: string | null; gate_level?: number | null;
      category_gate_tier?: string | null; category_gate_level?: number | null }>();
    if (opts.actorContext && !canModerateCategory(opts.actorContext, row?.category_id ?? null))
      throw new Error("This content is outside your moderator category.");
    const href = targetType === "comment"
      ? `${COMMUNITY_PATH}/feed/${row?.slug ?? row?.post_id ?? targetId}?comment=${targetId}`
      : `${COMMUNITY_PATH}/feed/${row?.slug ?? row?.post_id ?? targetId}`;
    const contentTitle = cleanTitle(row?.post_title ?? row?.title);
    const what = targetType === "post"
      ? `post "${contentTitle || "Untitled post"}"`
      : `comment on "${contentTitle || "a post"}"`;
    if (action === "restore") {
      // Deliberate restore of hidden content: back to published, no
      // trust farming, reports resolved as dismissed (kept).
      const extra = targetType === "post" ? ", updated_at = ?" : "";
      const binds = targetType === "post" ? [now(), targetId] : [targetId];
      await db.prepare(`UPDATE ${table} SET status = 'published', hold_reason = '', deleted_at = NULL${extra} WHERE id = ? AND status = 'hidden'`).bind(...binds).run();
      await resolveReports(actor, targetType, targetId, "dismissed", href, opts, contentTitle);
      if (row) {
        await sideEffect(opts, notifyEvent({
          kind: "moderation", actorId: actor,
          recipients: [{ user_id: row.author_id, email: "" }],
          text: `Your ${what} was restored and is visible again.${opts.reason?.trim() ? ` Reason: ${opts.reason.trim()}` : ""}`, href,
          dedupeKey: `moderation-restore:${targetType}:${targetId}:${new Date().toISOString().slice(0, 10)}`,
        }).catch(() => {}));
        await notifyStoredMentions({ actorId: row.author_id, body_pt: row.body_pt ?? null,
          kind: targetType, href, contentKey: `${targetType}:${targetId}`,
          gate: postGate(row), postId: row.post_id, defer: opts.defer,
          excludeIds: [row.post_author_id, row.parent_author_id].filter(Boolean) as string[],
          title: contentTitle, excerpt: row.body ?? undefined });
      }
    } else if (action === "dismiss") {
      // Keep content as-is; reports are reviewed and closed.
      await resolveReports(actor, targetType, targetId, "dismissed", href, opts, contentTitle);
    } else if (action === "approve" || action === "hide") {
      const status = action === "approve" ? "published" : "hidden";
      const extra = targetType === "post" ? ", updated_at = ?" : "";
      const binds = targetType === "post" ? [status, now(), targetId] : [status, targetId];
      await db.prepare(`UPDATE ${table} SET status = ?, hold_reason = ''${extra} WHERE id = ?`).bind(...binds).run();
      await resolveReports(actor, targetType, targetId,
        action === "hide" ? "actioned" : "dismissed", href, opts, contentTitle);
      // Gradual trust: each approval counts; 3 approvals -> trusted.
      // Only pending->published counts (re-approving reported published
      // content must not farm trust).
      if (action === "approve" && row && row.status === "pending") {
        const m = await db.prepare(
          "SELECT approved_count, trusted FROM community_memberships WHERE community_id = ? AND user_id = ?",
        ).bind(COMMUNITY_ID, row.author_id).first<{ approved_count: number; trusted: number }>();
        if (m && m.trusted !== 1) {
          const next = trustAfterApproval(m.approved_count ?? 0);
          await db.prepare(
            "UPDATE community_memberships SET approved_count = ?, trusted = ? WHERE community_id = ? AND user_id = ?",
          ).bind(next.count, next.trusted ? 1 : 0, COMMUNITY_ID, row.author_id).run();
          if (next.trusted) await sideEffect(opts, notifyEvent({
            kind: "moderation", actorId: actor,
            recipients: [{ user_id: row.author_id, email: "" }],
            text: `You are now a trusted member — your ${what} was approved and your posts publish immediately.`, href,
            dedupeKey: `trusted:${row.author_id}`,
          }).catch(() => {}));
        }
      }
      // Held content approved: mentions notify now, not while pending.
      // Stage 7: the content's recipients too — a pending comment's
      // post/parent authors (bell + summary email) were skipped at
      // create and used to hear nothing on approval. Author below.
      // (Category-subscriber mail deleted in Batch 2.)
      if (action === "approve" && row && row.status === "pending") {
        await notifyStoredMentions({ actorId: row.author_id, body_pt: row.body_pt ?? null,
          kind: targetType, href, contentKey: `${targetType}:${targetId}`,
          gate: postGate(row), postId: row.post_id, defer: opts.defer,
          excludeIds: [row.post_author_id, row.parent_author_id].filter(Boolean) as string[],
          title: contentTitle, excerpt: row.body ?? undefined });
        if (targetType === "comment" && row.post_author_id)
          await notifyCommentRecipients({ commentId: targetId, authorId: row.author_id,
            postId: row.post_id, postSlug: row.slug,
            postAuthorId: row.post_author_id, parentAuthorId: row.parent_author_id,
            hasParent: !!row.parent_id, defer: opts.defer,
            postTitle: contentTitle, commentBody: row.body ?? undefined });
      }
      if (row && row.status !== status) {
        const category = row.category_label ? ` in ${row.category_label}` : "";
        const reasonLine = opts.reason?.trim() ? ` Reason: ${opts.reason.trim()}` : "";
        const text = action === "approve"
          ? `Your ${what}${category} was approved and is now visible.${reasonLine}`
          : `Your ${what}${category} was hidden by a moderator.${reasonLine}`;
        const subject = action === "approve"
          ? `Approved: your ${what}`
          : `Hidden by a moderator: your ${what}`;
        await sideEffect(opts, (async () => notifyEvent({
          kind: "moderation", actorId: actor,
          recipients: [{ user_id: row.author_id, email: await emailForUser(row.author_id).catch(() => "") }],
          text, href,
          email: { subject, body: text,
            ctaLabel: targetType === "post" ? "View your post" : "View your comment",
            ctaPath: href },
          emailKind: "moderation_decision",
          dedupeKey: `moderation:${targetType}:${targetId}:${action}`,
        }))().catch(() => {}));
      }
    } else if (targetType === "post" && (action === "pin" || action === "unpin")) {
      await db.prepare("UPDATE community_posts SET pinned = ?, updated_at = ? WHERE id = ?")
        .bind(action === "pin" ? 1 : 0, now(), targetId).run();
    }
    await logAdmin(actor, `moderation.${action}`, `${targetType}:${targetId}`,
      row ? `author:${row.author_id} was:${row.status}` : "", opts.reason ?? "");
  }
  return opts.skipQueue ? { posts: [], comments: [], items: [] } : moderationQueue(1, opts.actorContext);
}

// Bulk approve/hide for the queue (audit C8). Resolves attached reports
// and notifies authors/reporters, same as single moderate().
export async function moderateBulk(
  action: "approve" | "hide" | "restore",
  items: { target_type: "post" | "comment"; target_id: string }[],
  actor = "moderator",
  opts: { reason?: string; actorContext?: ActorContext; defer?: DeferFn } = {},
): Promise<{ count: number }> {
  let count = 0;
  for (const item of items.slice(0, 500)) {
    await moderate(action, item.target_type, item.target_id, actor,
      { skipQueue: true, reason: opts.reason, actorContext: opts.actorContext,
        defer: opts.defer });
    count++;
  }
  await logAdmin(actor, `moderation.bulk-${action}`, `${count} items`,
    items.slice(0, 100).map((i) => `${i.target_type}:${i.target_id}`).join(","), opts.reason ?? "");
  return { count };
}

/** Hidden content list (restore path): moderator-hidden, auto-hidden,
 *  and author-banned content, scoped like the queue. */
export async function hiddenContent(page = 1, actor?: ActorContext) {
  const db = await getDb();
  const scoped = !!actor && !isStaffActor(actor) && !actor.moderatorCategories.includes("");
  const cats = scoped ? actor!.moderatorCategories.filter(Boolean) : [];
  const ph = cats.map(() => "?").join(",");
  const postScope = scoped ? (cats.length ? ` AND p.category_id IN (${ph})` : " AND 1 = 0") : "";
  const commentScope = scoped ? (cats.length
    ? ` AND p.category_id IN (${ph})` : " AND 1 = 0") : "";
  const binds = scoped && cats.length ? cats : [];
  const limit = 20;
  const countRow = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM community_posts p WHERE p.community_id = ? AND p.status = 'hidden'${postScope})
          + (SELECT COUNT(*) FROM community_comments cm JOIN community_posts p ON p.id = cm.post_id
             WHERE cm.community_id = ? AND cm.status = 'hidden'${commentScope}) AS n`,
  ).bind(COMMUNITY_ID, ...binds, COMMUNITY_ID, ...binds).first<{ n: number }>();
  const total = countRow?.n ?? 0;
  const { pages, page: current, offset } = pageMeta(total, page, limit);
  const rows = await db.prepare(
    `SELECT kind, id, author_id, author_name, title, excerpt, excerpt_pt, category_id, category_label,
            hold_reason, created_at FROM (
       SELECT 'post' AS kind, p.id, p.author_id, COALESCE(pr.display_name, '') AS author_name,
              p.title, substr(p.body, 1, 240) AS excerpt, p.body_pt AS excerpt_pt, p.category_id,
              c.label AS category_label, p.hold_reason, p.created_at
       FROM community_posts p
       LEFT JOIN community_profiles pr ON pr.user_id = p.author_id
       LEFT JOIN community_categories c ON c.id = p.category_id
       WHERE p.community_id = ? AND p.status = 'hidden'${postScope}
       UNION ALL
       SELECT 'comment', cm.id, cm.author_id, COALESCE(pr.display_name, ''),
              substr(cm.body, 1, 120), substr(cm.body, 1, 240), cm.body_pt, p.category_id,
              c.label, cm.hold_reason, cm.created_at
       FROM community_comments cm
       JOIN community_posts p ON p.id = cm.post_id
       LEFT JOIN community_profiles pr ON pr.user_id = cm.author_id
       LEFT JOIN community_categories c ON c.id = p.category_id
       WHERE cm.community_id = ? AND cm.status = 'hidden'${commentScope}
     ) ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  ).bind(COMMUNITY_ID, ...binds, COMMUNITY_ID, ...binds, limit, offset)
    .all<{ excerpt_pt?: string; mention_names?: Record<string, string | null> }>();
  const items = rows.results ?? [];
  const names = await mentionNamesRecord(items.map((i) => i.excerpt_pt)).catch(() => ({}));
  for (const item of items) item.mention_names = names;
  return { items, total, page: current, pages };
}

// Staff pin/unpin from the member surface (Skool: owner pins from feed).
export async function setPinned(role: number, postId: string, pinned: boolean, actor = "staff", reason = ""): Promise<boolean> {
  if (!canRoleNumber(role, "gate.view")) return false;
  const db = await getDb();
  const post = await db.prepare("SELECT id, pinned FROM community_posts WHERE id = ? AND status = 'published'")
    .bind(postId).first<{ id: string; pinned: number }>();
  if (!post) return false;
  // Skool pins at most 3 posts to the feed.
  if (pinned && post.pinned !== 1) {
    const row = await db.prepare(
      "SELECT COUNT(*) AS n FROM community_posts WHERE community_id = ? AND pinned = 1 AND status = 'published' AND deleted_at IS NULL",
    ).bind(COMMUNITY_ID).first<{ n: number }>();
    if ((row?.n ?? 0) >= 3) throw new Error("You can pin up to 3 posts. Unpin one first.");
  }
  await db.prepare("UPDATE community_posts SET pinned = ?, updated_at = ? WHERE id = ?")
    .bind(pinned ? 1 : 0, new Date().toISOString(), postId).run();
  await logAdmin(actor, pinned ? "moderation.pin" : "moderation.unpin", `post:${postId}`, "", reason);
  return true;
}

// Pin one top-level comment to the top of its post (post author or staff).
// commentId null unpins. Server-enforced; UI button is only a mirror.
export async function setPinnedComment(
  user: { id: string; role: number }, postId: string, commentId: string | null, reason = "",
): Promise<boolean> {
  const db = await getDb();
  const post = await db.prepare(
    "SELECT author_id FROM community_posts WHERE id = ? AND status = 'published' AND deleted_at IS NULL",
  ).bind(postId).first<{ author_id: string }>();
  if (!post || (post.author_id !== user.id && !canRoleNumber(user.role, "gate.view"))) return false;
  if (commentId) {
    const c = await db.prepare(
      `SELECT id FROM community_comments WHERE id = ? AND post_id = ? AND parent_id IS NULL
         AND status = 'published' AND deleted_at IS NULL`,
    ).bind(commentId, postId).first<{ id: string }>();
    if (!c) return false;
  }
  await db.prepare("UPDATE community_posts SET pinned_comment_id = ? WHERE id = ?")
    .bind(commentId, postId).run();
  if (post.author_id !== user.id)
    await logAdmin(user.id, commentId ? "moderation.pin-comment" : "moderation.unpin-comment",
      `post:${postId}`, commentId ? `comment:${commentId}` : "", reason);
  return true;
}

export async function deletePost(userId: string, role: number, postId: string): Promise<boolean> {
  const db = await getDb();
  const post = await db.prepare("SELECT author_id FROM community_posts WHERE id = ?")
    .bind(postId).first<{ author_id: string }>();
  if (!post) return false;
  if (post.author_id !== userId && !canRoleNumber(role, "gate.view")) return false;
  await db.prepare("UPDATE community_posts SET status = 'hidden', deleted_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), postId).run();
  if (post.author_id !== userId) await logAdmin(userId, "moderation.delete", `post:${postId}`, `author:${post.author_id}`);
  return true;
}

/** Pure: does an edit need to go back into the hold queue? Spam verdict
 *  or newly added links by an untrusted author. Unit-tested. */
export function editNeedsHold(input: {
  spamHold: boolean; oldLinks: number; newLinks: number; trusted: boolean; role: number;
}): boolean {
  if (canRoleNumber(input.role, "gate.view") || input.trusted) return false;
  return input.spamHold || input.newLinks > input.oldLinks;
}

async function editVerdict(
  author: { id: string; role: number }, oldText: string, newText: string,
  mentionCount?: number,
): Promise<ModerationVerdict> {
  const { checkSpam, countLinks, parseWatchedWords } = await import("./spam");
  const db = await getDb();
  const [m, row] = await Promise.all([
    db.prepare(
      "SELECT trusted, joined_at, COALESCE(evasion_review, 0) AS evasion_review FROM community_memberships WHERE community_id = ? AND user_id = ?",
    ).bind(COMMUNITY_ID, author.id).first<{ trusted: number; joined_at: string; evasion_review: number }>(),
    db.prepare("SELECT watched_words, automod_enabled, automod_blocked_domains, automod_hold_shorteners, automod_mention_limit FROM community WHERE id = ?")
      .bind(COMMUNITY_ID).first<any>().catch(() => null),
  ]);
  if (!canRoleNumber(author.role, "gate.view") && m?.evasion_review === 1)
    return { status: "pending", hold_reason: "evasion review: identity signal awaiting moderator" };
  const spam = checkSpam(newText, { joinedAt: m?.joined_at, trusted: m?.trusted === 1,
    watchedWords: parseWatchedWords(row?.watched_words) });
  if (!canRoleNumber(author.role, "gate.view")) {
    const { evaluateAutoMod, automodConfigFromRow } = await import("./automod");
    const auto = evaluateAutoMod(newText, automodConfigFromRow(row), { trusted: m?.trusted === 1, mentionCount });
    if (auto.hold) return { status: "pending", hold_reason: auto.reasons.join("; ") };
  }
  if (editNeedsHold({
    spamHold: spam.hold, oldLinks: countLinks(oldText), newLinks: countLinks(newText),
    trusted: m?.trusted === 1, role: author.role,
  })) {
    return { status: "pending", hold_reason: spam.hold ? `spam: ${spam.reason}` : "edit: added links" };
  }
  return { status: "published", hold_reason: "" };
}

export async function editComment(
  userId: string, commentId: string, body: string, role = 0, body_pt?: string,
  opts: MutationOpts = {},
): Promise<{ ok: boolean; status?: string; body?: string; body_pt?: string;
  mention_names?: Record<string, string | null> }> {
  const text = body.trim();
  // C7: edit limit = create limit (was 2,000 vs 5,000).
  if (!text || text.length > COMMENT_MAX_CHARS) return { ok: false };
  await assertCanWrite({ id: userId, role });
  await assertPlanCanWrite(userId, role);
  const db = await getDb();
  const row = await db.prepare(
    `SELECT cm.author_id, cm.body, cm.body_pt, cm.status, cm.post_id,
            p.title AS post_title, p.slug AS post_slug,
            p.gate_tier, p.gate_level,
            c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level
       FROM community_comments cm JOIN community_posts p ON p.id = cm.post_id
       LEFT JOIN community_categories c ON c.id = p.category_id
      WHERE cm.id = ? AND cm.deleted_at IS NULL`,
  ).bind(commentId).first<any>();
  if (!row || row.author_id !== userId) return { ok: false };
  // Edit re-check (Contract 1): a clean published comment edited into
  // spam/link-flood goes back to the hold queue, never stays live.
  const rich = await resolveMemberMentions(normalizeRichBody(text, body_pt, "member"));
  const verdict = row.status === "hidden"
    ? { status: "hidden", hold_reason: "" }
    : await editVerdict({ id: userId, role }, row.body, rich.body, rich.mentionCount);
  await db.prepare("UPDATE community_comments SET body = ?, body_pt = ?, status = ?, hold_reason = ?, content_fingerprint = ? WHERE id = ?")
    .bind(rich.body, rich.body_pt, verdict.status, verdict.hold_reason,
      (await import("./automod")).contentFingerprint(text), commentId).run();
  if (verdict.status === "published" && rich.memberIds.length) {
    let oldIds = new Set<string>();
    try { oldIds = new Set(collectMemberMentions(JSON.parse(row.body_pt ?? "[]")).map((m) => m.id)); }
    catch { /* legacy row */ }
    const fresh = row.status === "published"
      ? rich.memberIds.filter((id) => !oldIds.has(id)) : rich.memberIds;
    await sideEffect(opts, (async () => {
      const recipients = await mentionRecipients(fresh, postGate(row), row.post_id);
      await notifyMentions({ actorId: userId, memberIds: recipients, kind: "comment",
        href: `${COMMUNITY_PATH}/feed/${row.post_slug ?? row.post_id}?comment=${commentId}`,
        contentKey: `comment:${commentId}`,
        title: row.post_title, excerpt: rich.body });
    })());
  }
  return { ok: true, status: verdict.status, body: rich.body,
    body_pt: rich.body_pt, mention_names: rich.mentionNames };
}
export async function deleteComment(userId: string, role: number, commentId: string): Promise<boolean> {
  const db = await getDb();
  const row = await db.prepare("SELECT author_id FROM community_comments WHERE id = ? AND deleted_at IS NULL")
    .bind(commentId).first<{ author_id: string }>();
  if (!row || (row.author_id !== userId && !canRoleNumber(role, "gate.view"))) return false;
  await db.prepare("UPDATE community_comments SET deleted_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), commentId).run();
  if (row.author_id !== userId) await logAdmin(userId, "moderation.delete", `comment:${commentId}`, `author:${row.author_id}`);
  return true;
}

// Edit own post only (author, never staff-on-behalf). Sets edited_at
// label. Edit re-check: spam/new-link edits of a published post go
// back to the hold queue; grace read-only is enforced.
export async function editPost(
  userId: string,
  input: { post_id: string; title: string; body: string; body_pt?: string; image_url?: string },
  role = 0,
  opts: MutationOpts = {},
): Promise<{ ok: boolean; status?: string }> {
  await assertCanWrite({ id: userId, role });
  await assertPlanCanWrite(userId, role);
  const db = await getDb();
  const row = await db.prepare(
    `SELECT p.author_id, p.image_url, p.title, p.body, p.body_pt, p.status, p.slug,
            p.gate_tier, p.gate_level,
            c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level
       FROM community_posts p LEFT JOIN community_categories c ON c.id = p.category_id
      WHERE p.id = ? AND p.deleted_at IS NULL`,
  ).bind(input.post_id).first<any>();
  if (!row || row.author_id !== userId) return { ok: false };
  const rich = await resolveMemberMentions(
    normalizeRichBody(input.body, input.body_pt, "member"));
  input = { ...input, body: rich.body };
  const verdict = row.status === "hidden"
    ? { status: "hidden", hold_reason: "" }
    : await editVerdict({ id: userId, role }, `${row.title} ${row.body}`,
        `${input.title} ${input.body}`, rich.mentionCount);
  await db.prepare(
    "UPDATE community_posts SET title = ?, body = ?, body_pt = ?, image_url = ?, edited_at = ?, updated_at = ?, status = ?, hold_reason = ?, content_fingerprint = ? WHERE id = ?",
  ).bind(input.title, input.body, rich.body_pt, input.image_url ?? row.image_url ?? "", now(), now(),
    verdict.status, verdict.hold_reason,
    (await import("./automod")).contentFingerprint(`${input.title} ${input.body}`), input.post_id).run();
  if (verdict.status === "published" && rich.memberIds.length) {
    let oldIds = new Set<string>();
    try { oldIds = new Set(collectMemberMentions(JSON.parse(row.body_pt ?? "[]")).map((m) => m.id)); }
    catch { /* legacy row */ }
    const fresh = row.status === "published"
      ? rich.memberIds.filter((id) => !oldIds.has(id)) : rich.memberIds;
    await sideEffect(opts, (async () => {
      const recipients = await mentionRecipients(fresh, postGate(row), input.post_id);
      await notifyMentions({ actorId: userId, memberIds: recipients, kind: "post",
        href: `${COMMUNITY_PATH}/feed/${row.slug ?? input.post_id}`,
        contentKey: `post:${input.post_id}`,
        title: input.title, excerpt: rich.body });
    })());
  }
  return { ok: true, status: verdict.status };
}
