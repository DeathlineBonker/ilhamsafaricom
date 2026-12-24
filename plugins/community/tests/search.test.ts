// Search one system (Henry, 2026-12-24): one realtime controller,
// one endpoint with two scopes, one community orchestration door.
// Behaviour first; source checks are absence/scope guards only
// (a second bar, a second cache, a scope leak must not return).
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { meaningfulSearchLength } from "../src/search";
import {
  meaningfulSearchLength as boxMeaningful, normalizeSearchQuery,
  SearchQueryCache, SEARCH_CACHE_MAX, SEARCH_DEBOUNCE_MS,
  SEARCH_MIN_MEANINGFUL, SEARCH_SKELETON_MS,
} from "../../../src/lib/search-box";

const read = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

describe("realtime threshold: 2 meaningful characters", () => {
  test("AI/UI/UX search; one character and punctuation stay quiet", () => {
    for (const q of ["AI", "UI", "UX", "a b", "é2", "  ai  "])
      expect(meaningfulSearchLength(q)).toBeGreaterThanOrEqual(2);
    for (const q of ["", "a", "a !", "!!", " ", "—"])
      expect(meaningfulSearchLength(q)).toBeLessThan(2);
    // Client and server count identically — one rule, two doors
    // would drift; the endpoint imports the plugin counter and
    // the controller mirrors it for the quiet-panel decision.
    for (const q of ["AI", "a !", "café", "x"])
      expect(boxMeaningful(q)).toBe(meaningfulSearchLength(q));
  });
  test("locked timing: debounce 200ms, skeleton after 150ms", () => {
    expect(SEARCH_MIN_MEANINGFUL).toBe(2);
    expect(SEARCH_DEBOUNCE_MS).toBe(200);
    expect(SEARCH_SKELETON_MS).toBe(150);
    expect(SEARCH_CACHE_MAX).toBe(30);
  });
  test("normalize folds case/space so backspace hits the cache", () => {
    expect(normalizeSearchQuery("  Case   Study ")).toBe("case study");
    expect(normalizeSearchQuery("AI")).toBe(normalizeSearchQuery(" ai "));
  });
  test("LRU keeps the last 30 and refreshes on read", () => {
    const cache = new SearchQueryCache<number>(3);
    cache.set("a", 1); cache.set("b", 2); cache.set("c", 3);
    expect(cache.get("a")).toBe(1); // a is now newest
    cache.set("d", 4); // evicts b, the oldest untouched
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.size).toBe(3);
  });
});

describe("scope cannot leak", () => {
  const endpoint = read("src/pages/api/search.ts");
  const door = read("plugins/community/src/search.ts");
  test("site scope reads EmDash pages/posts only", () => {
    expect(/collections:\s*\["pages",\s*"posts"\]/.test(endpoint)).toBe(true);
    // No community table/door on the site path: the only community
    // call is the preview door behind scope=community.
    expect(endpoint.match(/searchCommunityPreview\(/g)).toHaveLength(1);
    expect(endpoint).not.toContain("listPosts");
    expect(endpoint).not.toContain("listMembers");
  });
  test("community scope reuses page ritual + owner door, no own query", () => {
    expect(/communityPageContext\(/.test(endpoint)).toBe(true);
    expect(endpoint).not.toContain("prepare(");
    expect(door).not.toContain("prepare(");
    // Gate doors inherited, never re-decided with raw tier checks.
    expect(/listPosts\(/.test(door)).toBe(true);
    expect(/hydrateSearchPosts\(/.test(door)).toBe(true);
    expect(door).not.toMatch(/tier\s*===\s*"(premium|vip)"/);
  });
  test("preview rows never carry email or lesson content", () => {
    expect(door).not.toContain("m.email");
    expect(door).not.toContain("search_email");
    expect(door).not.toContain("lesson");
    // Members group exists only for an active-member viewer.
    expect(/isActiveMember\)\s*\{[^}]*groups\.push/.test(door)).toBe(true);
  });
  test("below threshold: endpoint answers empty before any search", () => {
    const gate = endpoint.indexOf("meaningfulSearchLength(q) < 2");
    const firstSearch = Math.min(
      endpoint.indexOf("await sitePreview(q"), endpoint.indexOf("searchCommunityPreview({"));
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(firstSearch);
  });
});

describe("one box per surface, second bar dead", () => {
  const communityPage = read("src/pages/community/[slug]/search.astro");
  const layout = read("src/layouts/CommunityLayout.astro");
  const base = read("src/layouts/Base.astro");
  const sitePage = read("src/components/SearchPage.astro");
  test("community search page has no form of its own", () => {
    expect(communityPage).not.toContain("<form");
    expect(communityPage).not.toContain("sr__form");
    // Orchestration moved to the owner door, not copied in page.
    expect(communityPage).not.toContain("readSearchCache");
    expect(communityPage).not.toContain("listPosts(");
  });
  test("every surface declares the one controller + its scope", () => {
    expect(/data-search-scope="community"/.test(layout)).toBe(true);
    expect(/data-search-scope="site"/.test(base)).toBe(true);
    expect(/data-search-scope="site"/.test(sitePage)).toBe(true);
    // Full pages update in place; header/overlay preview.
    expect(/data-search-results-target/.test(layout)).toBe(true);
    expect(/data-search-results-target/.test(sitePage)).toBe(true);
    expect(base).not.toContain("data-search-results-target");
  });
  test("controller: stale answers die, Escape via the one stack", () => {
    const box = read("src/lib/search-box.ts");
    expect(/AbortController/.test(box)).toBe(true);
    expect(/pushEscape\(/.test(box)).toBe(true);
    // Raw fetch stays with the api owner (api-one-g guard).
    expect(box).not.toMatch(/(^|[^.\w])fetch\(/);
    expect(/apiFetch\(/.test(box)).toBe(true);
    // Inline URL sync through the one url-state door.
    expect(box).not.toContain("replaceState(null");
    expect(/replaceUrl\(/.test(box)).toBe(true);
  });
});
