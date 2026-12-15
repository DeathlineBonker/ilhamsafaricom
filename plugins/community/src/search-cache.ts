// Search result cache (orchestrate step 1): hot queries are answered
// from Cloudflare KV for 45s instead of re-running FTS + counts on the
// single-threaded D1 queue for every concurrent searcher.
//
// Gate safety, by construction:
// - Only ordered IDs + totals are cached, never titles/bodies/emails.
//   On a hit the IDs are re-hydrated from D1 through the same gate
//   clauses as a fresh search, so a post hidden or re-gated inside the
//   45s window disappears instead of leaking from KV.
// - The key carries the audience (active tier + level, or visitor), so
//   a VIP result set is never served to a Standard member.
// - Staff bypass entirely (staff see past gates; their result set must
//   never become anyone else's cache entry).
// - Fail-open: missing binding / KV error = plain uncached search.
//
// EmDash built-in cache assessment (Docs MCP, route-caching +
// object-cache): neither is enabled in astro.config.mjs today (no
// cache provider, no objectCache adapter; marketing pages already
// pass cacheHints, community pages do not). Route cache serves
// anonymous renders only and object cache mainly signed-in editors,
// so neither fixes member search concurrency — this KV layer does.
// Enabling route cache for anonymous marketing/feed pages is a
// separate, measured step; do not enable it blindly for community
// surfaces that render per-member state.
export const SEARCH_CACHE_TTL_SECONDS = 45;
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
  const who = audience.activeMember
    ? `m:${audience.tier ?? "standard"}:${Math.max(0, Math.floor(audience.level ?? 1))}`
    : "visitor";
  return `search:v1:${who}:${tab}:${Math.max(1, Math.floor(page))}:${encodeURIComponent(q)}`;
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
