// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  normalizeSearchQuery, parseCachedSearch, readSearchCache, searchCacheKey,
  writeSearchCache, SEARCH_CACHE_TTL_SECONDS, type CachedSearch, type SearchKv,
} from "../src/search-cache";

const member = { activeMember: true, userId: "u1", tier: "premium", level: 3 };
const payload: CachedSearch = {
  postIds: ["p1", "p2"], feedTotal: 42, feedHasMore: true,
  courseIds: ["c1"], courseTotal: 1, memberIds: ["u1"], memberTotal: 1,
};

describe("search cache key", () => {
  test("normalizes query so hot variants share one entry", () => {
    expect(normalizeSearchQuery("  Community   Quest ")).toBe("community quest");
    expect(searchCacheKey(" Community ", "community", 1, member))
      .toBe(searchCacheKey("community", "community", 1, member));
  });
  test("audience is in the key: VIP never serves Standard or visitor", () => {
    const vip = searchCacheKey("q", "community", 1, { activeMember: true, userId: "u1", tier: "vip", level: 3 });
    const std = searchCacheKey("q", "community", 1, { activeMember: true, userId: "u1", tier: "standard", level: 3 });
    const visitor = searchCacheKey("q", "community", 1, { activeMember: false });
    const level2 = searchCacheKey("q", "community", 1, { activeMember: true, userId: "u1", tier: "vip", level: 2 });
    expect(new Set([vip, std, visitor, level2]).size).toBe(4);
  });
  test("tab and page are in the key", () => {
    expect(searchCacheKey("q", "members", 1, member)).not.toBe(searchCacheKey("q", "community", 1, member));
    expect(searchCacheKey("q", "community", 2, member)).not.toBe(searchCacheKey("q", "community", 1, member));
  });
  test("page is clamped into the key: page 0/-3/1.9 share page 1", () => {
    // Pagination contract: an out-of-range page must never mint a
    // distinct cache entry for the same first page, and a fractional
    // page floors instead of fragmenting the cache.
    const first = searchCacheKey("q", "community", 1, member);
    expect(searchCacheKey("q", "community", 0, member)).toBe(first);
    expect(searchCacheKey("q", "community", -3, member)).toBe(first);
    expect(searchCacheKey("q", "community", 1.9, member)).toBe(first);
    expect(searchCacheKey("q", "community", 2.9, member))
      .toBe(searchCacheKey("q", "community", 2, member));
  });
  test("key is versioned so a shape change cannot serve stale pages", () => {
    expect(searchCacheKey("q", "community", 1, member)).toMatch(/^search:v\d+:/);
  });
  test("preview slice has its own key, same audience rules", () => {
    // Search one system (2026-12-24): the realtime preview hydrates
    // 5 rows/kind through this same cache; its slice is keyed
    // "preview" so it can never serve as a 20-row page or reverse.
    const preview = searchCacheKey("q", "preview", 1, member);
    expect(preview).not.toBe(searchCacheKey("q", "community", 1, member));
    expect(preview).not.toBe(searchCacheKey("q", "preview", 1,
      { activeMember: false }));
    expect(searchCacheKey("q", "preview", 1, { ...member, staff: true }))
      .toBeNull();
  });
  test("staff and empty query bypass the cache entirely", () => {
    expect(searchCacheKey("q", "community", 1, { ...member, staff: true })).toBeNull();
    expect(searchCacheKey("   ", "community", 1, member)).toBeNull();
  });
});

describe("search cache payload", () => {
  test("round-trips IDs + totals only", () => {
    expect(parseCachedSearch(JSON.stringify(payload))).toEqual(payload);
  });
  test("malformed payloads are misses, never errors", () => {
    expect(parseCachedSearch(null)).toBeNull();
    expect(parseCachedSearch("not json")).toBeNull();
    expect(parseCachedSearch(JSON.stringify({ ...payload, postIds: "p1" }))).toBeNull();
    expect(parseCachedSearch(JSON.stringify({ ...payload, feedTotal: -1 }))).toBeNull();
    expect(parseCachedSearch(JSON.stringify({ ...payload, memberIds: [42] }))).toBeNull();
    // An unbounded id list is not a page; reject rather than hydrate it.
    expect(parseCachedSearch(JSON.stringify({
      ...payload, postIds: Array.from({ length: 101 }, (_, i) => `p${i}`),
    }))).toBeNull();
  });
  test("feedHasMore only true when stored true (no invented next page)", () => {
    expect(parseCachedSearch(JSON.stringify({ ...payload, feedHasMore: undefined }))
      ?.feedHasMore).toBe(false);
    expect(parseCachedSearch(JSON.stringify({ ...payload, feedHasMore: "yes" }))
      ?.feedHasMore).toBe(false);
    expect(parseCachedSearch(JSON.stringify(payload))?.feedHasMore).toBe(true);
  });
  test("KV read/write fail open, TTL at KV minimum 60s", async () => {
    const store = new Map<string, string>();
    let ttl = 0;
    const kv: SearchKv = {
      get: async (k) => store.get(k) ?? null,
      put: async (k, v, opts) => { ttl = opts?.expirationTtl ?? 0; store.set(k, v); },
    };
    await writeSearchCache(kv, "k", payload);
    expect(ttl).toBe(SEARCH_CACHE_TTL_SECONDS);
    // Regression: KV put throws below 60 and the fail-open catch hid
    // it -- hit rate was 0% live at 45.
    expect(SEARCH_CACHE_TTL_SECONDS).toBeGreaterThanOrEqual(60);
    expect(await readSearchCache(kv, "k")).toEqual(payload);
    const broken: SearchKv = {
      get: async () => { throw new Error("kv down"); },
      put: async () => { throw new Error("kv down"); },
    };
    expect(await readSearchCache(broken, "k")).toBeNull();
    await writeSearchCache(broken, "k", payload); // must not throw
    expect(await readSearchCache(null, "k")).toBeNull();
  });
});
