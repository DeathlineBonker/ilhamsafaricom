// @ts-ignore bun:test types not installed
import { describe, expect, test } from "bun:test";
import { robotsFor, robotsTxt, communityJsonLd, cacheControlFor } from "../src/seo";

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
    expect(cacheControlFor("public", false)).toContain("s-maxage=60");
  });
  test("logged-in and private are never stored", () => {
    expect(cacheControlFor("public", true)).toBe("private, no-store");
    expect(cacheControlFor("private", false)).toBe("private, no-store");
    expect(cacheControlFor("private", true)).toBe("private, no-store");
  });
});
