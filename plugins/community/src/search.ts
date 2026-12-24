// Search domain owner (Henry, 2026-12-24): ONE community search
// orchestration door. The full search page and the realtime
// preview endpoint are both consumers; neither re-implements
// cache/tab/count/hydrate logic. Scope is community only by
// construction — site search never enters this module, and this
// module never reads EmDash pages/posts.
//
// Gate safety is inherited, not re-decided here: posts come from
// listPosts/hydrateSearchPosts (the feed gate clause), courses are
// catalog-searchable with their gate label (Henry decision, the
// gated content itself stays behind the course door), members
// are active-only
// and only for an active-member viewer. The KV cache stores IDs +
// totals only and re-hydrates through those same doors.
import { canRoleNumber } from "./capability";
import { hydrateSearchCourses, searchCourses } from "./classroom";
import { coursePath, postPath, COMMUNITY_PATH } from "./constants";
import { hydrateSearchPosts, listPosts, type FeedPostRow } from "./feed";
import { hydrateSearchMembers, listMembers } from "./members";
import { bodyExcerpt } from "./portable";
import {
  gateLabel, resolveGate, TIER_LABELS,
  type CourseRow, type GateResult, type MemberRow, type TierSlot,
} from "./rules";
import {
  readSearchCache, searchCacheKey, searchKvFromEnv, writeSearchCache,
} from "./search-cache";

export type CommunitySearchTab = "community" | "classroom" | "members";
export const COMMUNITY_SEARCH_PER_PAGE = 20;
export const COMMUNITY_SEARCH_PREVIEW_PER_KIND = 5;

export interface CommunitySearchViewer {
  userId?: string | null;
  role?: number;
  isOwner?: boolean;
  isActiveMember: boolean;
  tier: string;
  level: number;
}

export interface CommunitySearchResult {
  feed: { posts: FeedPostRow[]; total: number; hasMore: boolean; nextCursor: string | null };
  coursePage: { courses: CourseRow[]; total: number; page: number; pages: number };
  courseGates: GateResult[];
  members: { members: MemberRow[]; total: number; page: number; page_size: number };
  counts: { community: number; classroom: number; members: number };
  cacheState: "NOQUERY" | "BYPASS" | "NOKV" | "HIT" | "MISS";
}

export interface SearchPreviewItem {
  title: string;
  excerpt: string;
  href: string;
  meta: string;
}
export interface SearchPreviewGroup {
  kind: string;
  label: string;
  total: number;
  items: SearchPreviewItem[];
}

/** Meaningful characters only (letters/numbers): the realtime
 *  threshold is 2, so "AI"/"UI"/"UX" search and "a !" does not. */
export function meaningfulSearchLength(query: string): number {
  return [...query].filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
}

interface OrchestrateOpts {
  q: string;
  tab: CommunitySearchTab;
  page?: number;
  cursor?: string | null;
  perPage: number;
  /** "active" hydrates only the visible tab (full page);
   *  "all" hydrates every kind (realtime preview rows). */
  hydrate: "active" | "all";
  viewer: CommunitySearchViewer;
  env?: Record<string, unknown> | null;
  waitUntil?: (p: Promise<unknown>) => void;
}

async function orchestrate(opts: OrchestrateOpts): Promise<CommunitySearchResult> {
  const q = opts.q.trim().slice(0, 100);
  const tab = opts.tab;
  const pageParam = Math.max(1, Math.min(500, Math.floor(opts.page ?? 1) || 1));
  const perPage = opts.perPage;
  const cursorParam = tab === "community" && opts.hydrate === "active"
    ? opts.cursor ?? null : null;
  const staff = canRoleNumber(opts.viewer.role, "gate.view",
    { isOwner: opts.viewer.isOwner });
  const viewer = {
    userId: opts.viewer.userId, tier: opts.viewer.tier,
    level: opts.viewer.level, activeMember: opts.viewer.isActiveMember,
    staff,
  };
  const empty: CommunitySearchResult = {
    feed: { posts: [], total: 0, hasMore: false, nextCursor: null },
    coursePage: { courses: [], total: 0, page: 1, pages: 1 },
    courseGates: [],
    members: { members: [], total: 0, page: 1, page_size: perPage },
    counts: { community: 0, classroom: 0, members: 0 },
    cacheState: "NOQUERY",
  };
  if (!q) return empty;

  // Cursor pages never read/write the page-keyed ID cache: their
  // slice is named by the cursor, not by a page number. Preview
  // slices get their own key ("preview") so a 5-row slice can
  // never serve as a 20-row page or the reverse.
  const cacheKey = !cursorParam ? searchCacheKey(
    q, opts.hydrate === "all" ? "preview" : tab, pageParam,
    { activeMember: opts.viewer.isActiveMember, userId: opts.viewer.userId,
      tier: opts.viewer.tier, level: opts.viewer.level, staff }) : null;
  const searchKv = cacheKey ? searchKvFromEnv(opts.env) : null;
  const cached = await readSearchCache(searchKv, cacheKey);
  const cacheState = staff ? "BYPASS" : !searchKv ? "NOKV" : cached ? "HIT" : "MISS";
  const wantPosts = opts.hydrate === "all" || tab === "community";
  const wantCourses = opts.hydrate === "all" || tab === "classroom";
  const wantMembers = opts.viewer.isActiveMember
    && (opts.hydrate === "all" || tab === "members");

  const [feed, coursePage, members] = cached
    ? await Promise.all([
        wantPosts
          ? hydrateSearchPosts(cached.postIds, viewer)
              // Cache stores IDs+total only, no cursor: a cached
              // slice continues by page (nextCursor null +
              // hasMore), a fresh slice by cursor. Client dedupes.
              .then((posts) => ({ posts, total: cached.feedTotal,
                hasMore: cached.feedHasMore, nextCursor: null }))
          : Promise.resolve({ posts: [], total: cached.feedTotal,
              hasMore: cached.feedHasMore, nextCursor: null }),
        wantCourses
          ? hydrateSearchCourses(cached.courseIds, opts.viewer.userId ?? null)
              .then((courses) => ({ courses, total: cached.courseTotal,
                page: pageParam,
                pages: Math.max(1, Math.ceil(cached.courseTotal / perPage)) }))
          : Promise.resolve({ courses: [], total: cached.courseTotal,
              page: pageParam,
              pages: Math.max(1, Math.ceil(cached.courseTotal / perPage)) }),
        wantMembers
          ? hydrateSearchMembers(cached.memberIds)
              .then((rows) => ({ members: rows, total: cached.memberTotal,
                page: pageParam, page_size: perPage }))
          : Promise.resolve({ members: [],
              total: opts.viewer.isActiveMember ? cached.memberTotal : 0,
              page: pageParam, page_size: perPage }),
      ])
    : await Promise.all([
        listPosts(null, wantPosts ? pageParam : 1, perPage, q, "default",
          viewer, { countOnly: !wantPosts,
            // Honest community count: exact COUNT on the surface
            // that shows it; a non-active tab keeps the capped
            // countOnly badge (100+).
            exactTotal: wantPosts, cursor: cursorParam }),
        searchCourses(opts.viewer.userId ?? null, q,
          wantCourses ? pageParam : 1, perPage,
          { countOnly: !wantCourses }),
        opts.viewer.isActiveMember
          ? listMembers({ search: q, status: "active",
              page: wantMembers ? pageParam : 1, page_size: perPage,
              countOnly: !wantMembers })
          : Promise.resolve({ members: [], total: 0, page: 1, page_size: perPage }),
      ]).then(async (result) => {
        const [f, c, m] = result;
        // Cache write never blocks the response (waitUntil when present).
        const write = writeSearchCache(searchKv, cacheKey, {
          postIds: f.posts.map((p) => p.id), feedTotal: f.total,
          feedHasMore: f.hasMore,
          courseIds: c.courses.map((x) => x.id), courseTotal: c.total,
          memberIds: m.members.map((x) => x.user_id), memberTotal: m.total,
        }).catch(() => null);
        if (opts.waitUntil) opts.waitUntil(write); else void write;
        return result;
      });

  const courseGates = coursePage.courses.map((c) => resolveGate([c],
    { loggedIn: !!opts.viewer.userId,
      activeMember: opts.viewer.isActiveMember, tier: opts.viewer.tier,
      level: opts.viewer.level, staff, override: false }));
  return {
    feed, coursePage, courseGates, members,
    counts: { community: feed.total, classroom: coursePage.total,
      members: members.total },
    cacheState,
  };
}

/** Full search page: one active tab hydrated, counts for all. */
export function searchCommunityPage(opts: {
  q: string;
  tab: CommunitySearchTab;
  page?: number;
  cursor?: string | null;
  viewer: CommunitySearchViewer;
  env?: Record<string, unknown> | null;
  waitUntil?: (p: Promise<unknown>) => void;
}): Promise<CommunitySearchResult> {
  return orchestrate({ ...opts, perPage: COMMUNITY_SEARCH_PER_PAGE,
    hydrate: "active" });
}

/** Realtime preview: top rows per kind + honest counts, light
 *  rows only (title/excerpt/href/meta) — never a full card, never
 *  an email, never locked post content (the feed gate clause
 *  already excluded it). */
export async function searchCommunityPreview(opts: {
  q: string;
  viewer: CommunitySearchViewer;
  env?: Record<string, unknown> | null;
  waitUntil?: (p: Promise<unknown>) => void;
}): Promise<{ groups: SearchPreviewGroup[]; total: number }> {
  const r = await orchestrate({ q: opts.q, tab: "community", page: 1,
    perPage: COMMUNITY_SEARCH_PREVIEW_PER_KIND, hydrate: "all",
    viewer: opts.viewer, env: opts.env, waitUntil: opts.waitUntil });
  const groups: SearchPreviewGroup[] = [
    { kind: "community", label: "Community", total: r.counts.community,
      items: r.feed.posts.map((p) => ({
        title: p.title || "Untitled post",
        excerpt: bodyExcerpt(p.body, p.body_pt, 140),
        href: postPath(p.slug || p.id),
        meta: p.category_label || "Post",
      })) },
    { kind: "classroom", label: "Classroom", total: r.counts.classroom,
      items: r.coursePage.courses.map((c, i) => ({
        title: c.title,
        excerpt: bodyExcerpt(c.description, c.description_pt, 140),
        href: coursePath(c.id),
        meta: r.courseGates[i]?.allowed ? "Course"
          : gateLabel(r.courseGates[i].gate),
      })) },
  ];
  if (opts.viewer.isActiveMember) {
    groups.push({ kind: "members", label: "Members",
      total: r.counts.members,
      items: r.members.members.map((m) => ({
        title: m.display_name || "Member",
        excerpt: "",
        href: m.display_name
          ? `${COMMUNITY_PATH}/members?q=${encodeURIComponent(m.display_name)}`
          : `${COMMUNITY_PATH}/members`,
        meta: TIER_LABELS[m.tier as TierSlot] ?? "Member",
      })) });
  }
  return { groups,
    total: groups.reduce((n, g) => n + g.total, 0) };
}
