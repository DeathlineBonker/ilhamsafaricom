// Search result cache (orchestrate step 1): hot queries are answered
// from Cloudflare KV for 60s instead of re-running FTS + counts on the
// single-threaded D1 queue for every concurrent searcher.
//
// Gate safety, by construction:
// - Only ordered IDs + totals are cached, never titles/bodies/emails.
//   On a hit the IDs are re-hydrated from D1 through the same gate
//   clauses as a fresh search, so a post hidden or re-gated inside the
//   60s window disappears instead of leaking from KV.
// - The key carries the audience. Visitors share one entry; active
//   members are keyed per user, because results also depend on
//   authorship (own gated posts) and per-member overrides — a shared
//   tier+level entry leaked the writer's total and shorted pages for
//   everyone else. Hydration still re-checks gates in D1.
// - Staff bypass entirely (staff see past gates; their result set must
//   never become anyone else's cache entry).
// - Fail-open: missing binding / KV error = plain uncached search.
//
// Visitor full-answer edge cache is Astro route caching
// (cacheCloudflare in astro.config.mjs, routeRules for feed/plans/
// about/search): anonymous hits never run the Worker. This KV layer
// remains for signed-in member search, which route cache must not
// serve.
// Cloudflare KV rejects expirationTtl < 60 (put throws, caught by the
// fail-open write) -- 45 here meant the cache NEVER wrote and hit rate
// was 0% live. 60 is the platform minimum.
export const SEARCH_CACHE_TTL_SECONDS = 60;
export const SEARCH_CACHE_BINDING = "SEARCH_CACHE_KV";

export interface SearchKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

export interface CachedSearch {
  postIds: string[];
  feedTotal: number;
  feedHasMore: boolean;
  courseIds: string[];
  courseTotal: number;
  memberIds: string[];
  memberTotal: number;
}

export interface SearchAudience {
  activeMember: boolean;
  userId?: string | null;
  tier?: string;
  level?: number;
  staff?: boolean;
}

export function normalizeSearchQuery(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 100);
}

/** Pure: cache key, or null when this viewer must not use the cache. */
export function searchCacheKey(
  query: string,
  tab: string,
  page: number,
  audience: SearchAudience,
): string | null {
  if (audience.staff) return null;
  const q = normalizeSearchQuery(query);
  if (!q) return null;
  if (audience.activeMember && !audience.userId) return null;
  const who = audience.activeMember
    ? `m:${audience.userId}:${audience.tier ?? "standard"}:${Math.max(0, Math.floor(audience.level ?? 1))}`
    : "visitor";
  return `search:v2:${who}:${tab}:${Math.max(1, Math.floor(page))}:${encodeURIComponent(q)}`;
}

function isIdList(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= 100 && v.every((x) => typeof x === "string" && x.length <= 64);
}

/** Pure: validate a cached payload; anything malformed is a miss. */
export function parseCachedSearch(raw: string | null): CachedSearch | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!isIdList(v.postIds) || !isIdList(v.courseIds) || !isIdList(v.memberIds)) return null;
    for (const k of ["feedTotal", "courseTotal", "memberTotal"]) {
      if (typeof v[k] !== "number" || !Number.isFinite(v[k]) || (v[k] as number) < 0) return null;
    }
    return {
      postIds: v.postIds, courseIds: v.courseIds, memberIds: v.memberIds,
      feedTotal: v.feedTotal as number, courseTotal: v.courseTotal as number,
      memberTotal: v.memberTotal as number, feedHasMore: v.feedHasMore === true,
    };
  } catch {
    return null;
  }
}

export function searchKvFromEnv(env: Record<string, unknown> | null | undefined): SearchKv | null {
  const kv = env?.[SEARCH_CACHE_BINDING] as SearchKv | undefined;
  return kv && typeof kv.get === "function" && typeof kv.put === "function" ? kv : null;
}

export async function readSearchCache(kv: SearchKv | null, key: string | null): Promise<CachedSearch | null> {
  if (!kv || !key) return null;
  try {
    return parseCachedSearch(await kv.get(key));
  } catch {
    return null; // fail open to D1
  }
}

export async function writeSearchCache(
  kv: SearchKv | null, key: string | null, value: CachedSearch,
): Promise<void> {
  if (!kv || !key) return;
  try {
    await kv.put(key, JSON.stringify(value), { expirationTtl: SEARCH_CACHE_TTL_SECONDS });
  } catch {
    // Cache write failure must never fail the search itself.
  }
}
