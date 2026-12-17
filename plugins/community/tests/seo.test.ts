// @ts-ignore bun:test types not installed
import { describe, expect, test } from "bun:test";
import { robotsFor, robotsTxt, communityJsonLd, cacheControlFor, llmsTxt, postJsonLd, feedJsonLd, DISCOVERY_CACHE_CONTROL, AI_CRAWLERS } from "../src/seo";

describe("seo visibility", () => {
  test("public indexable has no robots restriction", () => {
    expect(robotsFor("public", true)).toBeUndefined();
  });
  test("private always noindex", () => {
    expect(robotsFor("private", true)).toContain("noindex");
    expect(robotsFor("private", false)).toContain("noindex");
  });
  test("public non-indexable noindex", () => {
    expect(robotsFor("public", false)).toContain("noindex");
  });
  test("robots.txt private disallows community, public does not", () => {
    expect(robotsTxt("https://x.com", "private")).toContain("Disallow: /community/");
    expect(robotsTxt("https://x.com", "public")).not.toContain("Disallow: /community/");
    expect(robotsTxt("https://x.com", "public")).toContain("Sitemap: https://x.com/sitemap.xml");
  });
  test("json-ld aggregate rating only with reviews", () => {
    const base = { name: "SDQ", description: "d", url: "https://x.com/community/sdq", memberCount: 2 };
    expect(communityJsonLd(base).aggregateRating).toBeUndefined();
    const withRating = communityJsonLd({ ...base, rating: { average: 4.666, count: 3 } });
    expect((withRating.aggregateRating as { ratingValue: number }).ratingValue).toBe(4.7);
  });
});

describe("cache headers (P1)", () => {
  test("anonymous public is shared-cacheable briefly", () => {
    expect(cacheControlFor("public", false)).toContain("s-maxage=30");
  });
  test("logged-in and private are never stored", () => {
    expect(cacheControlFor("public", true)).toBe("private, no-store");
    expect(cacheControlFor("private", false)).toBe("private, no-store");
    expect(cacheControlFor("private", true)).toBe("private, no-store");
  });
});

describe("AEO/GEO discovery", () => {
  test("robots explicitly allows AI crawlers when public, disallows community when private", () => {
    const pub = robotsTxt("https://x.com", "public");
    for (const bot of AI_CRAWLERS) expect(pub).toContain(`User-agent: ${bot}`);
    expect(pub).not.toContain("Disallow: /community/");
    const priv = robotsTxt("https://x.com", "private");
    expect(priv.split("Disallow: /community/").length).toBe(AI_CRAWLERS.length + 2);
  });
  test("discovery cache never serves stale", () => {
    expect(DISCOVERY_CACHE_CONTROL).toContain("s-maxage=60");
    expect(DISCOVERY_CACHE_CONTROL).not.toContain("stale-while-revalidate");
  });
  test("llms.txt includes community only when public", () => {
    const c = { name: "SDQ", description: "Quest", visibility: "public", path: "/community/sdq" };
    const pub = llmsTxt("https://x.com", c, [{ title: "Hello", url: "https://x.com/community/sdq/feed/1" }]);
    expect(pub).toContain("SDQ"); expect(pub).toContain("/community/sdq/feed/1");
    const priv = llmsTxt("https://x.com", { ...c, visibility: "private" }, [{ title: "Hello", url: "https://x.com/community/sdq/feed/1" }]);
    expect(priv).not.toContain("SDQ"); expect(priv).not.toContain("/community/");
  });
  test("post/feed json-ld carry discussion signals", () => {
    const post = postJsonLd({ title: "T", body: "a\n b", url: "https://x.com/p", author: "A", datePublished: "2026-01-01", commentCount: 3, likeCount: 2 });
    expect(post["@type"]).toBe("DiscussionForumPosting");
    expect(post.commentCount).toBe(3); expect(post.text).toBe("a b");
    const feed = feedJsonLd({ name: "SDQ", description: "d", url: "https://x.com/community/sdq", posts: [{ title: "T", url: "https://x.com/p" }] });
    expect((feed.mainEntity as { numberOfItems: number }).numberOfItems).toBe(1);
  });
});

import { cacheHeadersFor, cacheTagsForPath, cacheVariantFor, hasAuthCookie } from "../src/seo";
import { readFileSync } from "node:fs";

describe("Kontrak B cache variant: auth cookie only splits", () => {
  const pub = { visibility: "public", loggedIn: false, pathname: "/community/sdq/classroom" };
  test("anon + irrelevant cookie stays shared-cacheable", () => {
    const h = cacheHeadersFor({ ...pub, cookieHeader: "theme=dark; _ga=xyz; sdq_invite=abc" });
    expect(h["Cache-Control"]).toContain("s-maxage=30");
    expect(h["Cache-Tag"]).toBe("community,community-classroom");
  });
  test("auth cookie is private even when session does not resolve", () => {
    for (const c of [
      "better-auth.session_token=abc",
      "__Secure-better-auth.session_token=abc; theme=dark",
      "better-auth.session_data=abc",
      "astro-session=abc",
    ]) {
      expect(hasAuthCookie(c)).toBe(true);
      expect(cacheHeadersFor({ ...pub, cookieHeader: c })["Cache-Control"])
        .toBe("private, no-store");
    }
  });
  test("signed-in member never shared; lookalike cookie names do not split", () => {
    expect(cacheVariantFor({ loggedIn: true })).toBe("member");
    expect(hasAuthCookie("xbetter-auth.session_token=abc")).toBe(false);
    expect(hasAuthCookie("better-auth.session_tokenx=abc")).toBe(false);
    expect(hasAuthCookie(null)).toBe(false);
  });
  test("personal surfaces never shared, 5 new surfaces tagged", () => {
    for (const p of ["profile", "notifications", "checkout", "manage", "sign-in"])
      expect(cacheHeadersFor({ ...pub, pathname: `/community/sdq/${p}` })["Cache-Control"])
        .toBe("private, no-store");
    for (const [p, tag] of [["classroom", "community-classroom"], ["calendar", "community-calendar"],
      ["members", "community-members"], ["quests", "community-quests"],
      ["leaderboard", "community-leaderboard"]] as const)
      expect(cacheTagsForPath(`/community/sdq/${p}`)).toEqual(["community", tag]);
  });
  test("routeRules cover the 5 public surfaces, no personal surface", () => {
    const cfg = readFileSync(new URL("../../../astro.config.mjs", import.meta.url), "utf8");
    for (const p of ["classroom", "calendar", "members", "quests", "leaderboard"])
      expect(cfg).toContain(`"/community/[slug]/${p}": { maxAge: 30, swr: 60`);
    for (const p of ["profile", "notifications", "checkout", "manage", "sign-in"])
      expect(cfg).not.toContain(`"/community/[slug]/${p}"`);
  });
});
