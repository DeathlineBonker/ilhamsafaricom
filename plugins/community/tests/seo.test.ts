// @ts-ignore bun:test types not installed
import { describe, expect, test } from "bun:test";
import { previewImageFor, isKnownOgBanner, ogImageAltFor, OG_WEBSITE_IMAGE, OG_COMMUNITY_IMAGE, OG_IMAGE_WIDTH, OG_IMAGE_HEIGHT, metaDescriptionFor, robotsFor, robotsTxt, communityJsonLd, cacheControlFor, llmsTxt, feedJsonLd, DISCOVERY_CACHE_CONTROL, AI_CRAWLERS, indexableForTab, courseJsonLd, breadcrumbJsonLd, itemListJsonLd, indexableCommunityPaths, eventJsonLd, plansJsonLd, videoObjectJsonLd } from "../src/seo";
import { manifestForHostname } from "../src/constants";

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
  test("robots.txt private disallows community; public only closes auth/money paths", () => {
    expect(robotsTxt("https://ilhamsafari.com", "private")).toContain("Disallow: /community/\n");
    const pub = robotsTxt("https://ilhamsafari.com", "public");
    expect(pub).not.toContain("Disallow: /community/\n");
    for (const path of ["/api/", "/pay/", "/community/*/sign-in", "/community/*/join",
      "/community/*/manage", "/community/*/checkout"]) {
      expect(pub).toContain(`Disallow: ${path}`);
    }
    expect(robotsTxt("https://www.ilhamsafari.com", "public")).toContain("Sitemap: https://ilhamsafari.com/sitemap.xml");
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
    const pub = robotsTxt("https://ilhamsafari.com", "public");
    for (const bot of AI_CRAWLERS) expect(pub).toContain(`User-agent: ${bot}`);
    expect(pub).not.toContain("Disallow: /community/\n");
    const priv = robotsTxt("https://ilhamsafari.com", "private");
    expect(priv.split("Disallow: /community/\n").length).toBe(AI_CRAWLERS.length + 2);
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
  test("feed json-ld carries discussion signals", () => {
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

describe("phase H1 indexable default + JSON-LD builders", () => {
  test("public tabs indexable by default; members/personal never", () => {
    for (const tab of ["community", "classroom", "calendar", "quests", "leaderboard", "about", "plans"]) {
      expect(indexableForTab(tab), tab).toBe(true);
    }
    for (const tab of ["members", "manage", "none", ""]) {
      expect(indexableForTab(tab), tab).toBe(false);
    }
    // Private visibility still wins over any indexable tab.
    expect(robotsFor("private", indexableForTab("classroom"))).toContain("noindex");
  });
  test("course JSON-LD carries only supplied visible data", () => {
    const ld = courseJsonLd({
      name: "Foundations", description: "d", url: "https://x.com/c/1",
      providerName: "SDQ", providerUrl: "https://x.com/about",
      outcome: "Ship a site", educationalLevel: "Praktik",
      topics: ["Web"], modules: ["Start"], hasFreePreview: true,
    });
    expect(ld["@type"]).toBe("Course");
    expect(ld.isAccessibleForFree).toBe(true);
    expect(ld.teaches).toBe("Ship a site");
    expect(ld.educationalLevel).toBe("Praktik");
    const bare = courseJsonLd({
      name: "C", description: "", url: "https://x.com/c/2",
      providerName: "SDQ", providerUrl: "https://x.com/about",
    });
    expect(bare.isAccessibleForFree).toBeUndefined();
    expect(bare.image).toBeUndefined();
    expect(bare.syllabusSections).toBeUndefined();
  });
  test("breadcrumb + item list positions are 1-based and honest", () => {
    const crumbs = breadcrumbJsonLd([
      { name: "SDQ", url: "https://x.com/community/sdq" },
      { name: "Classroom", url: "https://x.com/community/sdq/classroom" },
    ]) as { itemListElement: { position: number; name: string }[] };
    expect(crumbs.itemListElement.map((i) => i.position)).toEqual([1, 2]);
    const list = itemListJsonLd({
      name: "Courses", url: "https://x.com/classroom",
      items: [{ name: "A", url: "https://x.com/c/a" }],
    }) as { numberOfItems: number };
    expect(list.numberOfItems).toBe(1);
  });
  test("llms.txt lists indexable surfaces and courses when public", () => {
    const c = { name: "SDQ", description: "Quest", visibility: "public", path: "/community/sdq" };
    const pub = llmsTxt("https://x.com", c, [],
      [{ title: "Foundations", url: "https://x.com/community/sdq/classroom/c1" }]);
    for (const surface of ["/classroom", "/quests", "/calendar", "/plans", "/about"]) {
      expect(pub).toContain(`/community/sdq${surface}`);
    }
    expect(pub).toContain("Foundations");
    const priv = llmsTxt("https://x.com", { ...c, visibility: "private" }, [],
      [{ title: "Foundations", url: "https://x.com/community/sdq/classroom/c1" }]);
    expect(priv).not.toContain("Foundations");
    expect(priv).not.toContain("/community/");
  });
});

describe("phase H2 indexable paths + JSON-LD builders", () => {
  test("indexable paths derive from the same tabs robots allows", () => {
    const paths = indexableCommunityPaths("/community/sdq");
    expect(paths).toEqual([
      "/community/sdq", "/community/sdq/classroom",
      "/community/sdq/calendar", "/community/sdq/quests",
      "/community/sdq/leaderboard", "/community/sdq/about",
      "/community/sdq/plans",
    ]);
    // Every path's tab is indexable and no personal surface appears.
    for (const p of paths) {
      const tab = p === "/community/sdq" ? "community" : p.split("/").pop()!;
      expect(indexableForTab(tab), p).toBe(true);
    }
    expect(indexableCommunityPaths("/community/sdq/")).toEqual(paths);
  });
  test("llms.txt lists leaderboard and every indexable path when public", () => {
    const c = { name: "SDQ", description: "Quest", visibility: "public", path: "/community/sdq" };
    const pub = llmsTxt("https://x.com", c);
    expect(pub).toContain("[Leaderboard](https://x.com/community/sdq/leaderboard)");
    for (const p of indexableCommunityPaths("/community/sdq").slice(1)) {
      expect(pub).toContain(`https://x.com${p}`);
    }
    const priv = llmsTxt("https://x.com", { ...c, visibility: "private" });
    expect(priv).not.toContain("leaderboard");
  });
  test("community JSON-LD sameAs/founder only from supplied visible data", () => {
    const base = { name: "SDQ", description: "d", url: "https://x.com/community/sdq/about", memberCount: 2 };
    const bare = communityJsonLd(base);
    expect(bare.sameAs).toBeUndefined();
    expect(bare.founder).toBeUndefined();
    const full = communityJsonLd({
      ...base,
      sameAs: ["https://youtube.com/@sdq", "https://youtube.com/@sdq",
        "http://insecure.example", "javascript:alert(1)", ""],
      founderName: "  Henry  ",
    });
    expect(full.sameAs).toEqual(["https://youtube.com/@sdq"]);
    expect(full.founder).toEqual({ "@type": "Person", name: "Henry" });
    expect(communityJsonLd({ ...base, founderName: " " }).founder).toBeUndefined();
  });
  test("event JSON-LD carries only supplied fields, location typed by shape", () => {
    const ld = eventJsonLd({
      name: "Live session", description: "  Weekly   practice ",
      url: "https://x.com/community/sdq/calendar",
      startDate: "2026-12-21T12:00:00.000Z", endDate: "2026-12-21T13:00:00.000Z",
      location: "Online", organizerName: "SDQ",
      organizerUrl: "https://x.com/community/sdq/about",
      isAccessibleForFree: true,
    });
    expect(ld["@type"]).toBe("Event");
    expect(ld.description).toBe("Weekly practice");
    expect(ld.location).toEqual({ "@type": "Place", name: "Online" });
    expect(ld.isAccessibleForFree).toBe(true);
    expect(ld.image).toBeUndefined();
    const virtual = eventJsonLd({
      name: "E", url: "https://x.com/c", startDate: "s", endDate: "e",
      location: "https://meet.example/room",
      organizerName: "SDQ", organizerUrl: "https://x.com/about",
    });
    expect(virtual.location).toEqual(
      { "@type": "VirtualLocation", url: "https://meet.example/room" });
    expect(virtual.description).toBeUndefined();
    expect(virtual.isAccessibleForFree).toBeUndefined();
  });
  test("plans JSON-LD offers are exactly the supplied sold set, IDR priced", () => {
    const ld = plansJsonLd({
      name: "SDQ membership plans", url: "https://x.com/community/sdq/plans",
      description: "Standard is free to join. Premium costs Rp100.000/month.",
      offers: [
        { name: "Standard membership", priceIdr: 0, durationDays: null, url: "https://x.com/community/sdq/plans" },
        { name: "Premium membership — Monthly", priceIdr: 100000, durationDays: 30, url: "https://x.com/community/sdq/plans" },
        { name: "Premium membership — Lifetime", priceIdr: 1500000, durationDays: null, url: "https://x.com/community/sdq/plans" },
      ],
    }) as { numberOfItems: number; itemListElement: { position: number; item: Record<string, unknown> }[] };
    expect(ld.numberOfItems).toBe(3);
    expect(ld.itemListElement.map((i) => i.position)).toEqual([1, 2, 3]);
    const premium = ld.itemListElement[1].item;
    expect(premium["@type"]).toBe("Offer");
    expect(premium.price).toBe(100000);
    expect(premium.priceCurrency).toBe("IDR");
    expect(premium.eligibleDuration).toBe("P30D");
    // Lifetime/free carry no invented duration.
    expect(ld.itemListElement[0].item.eligibleDuration).toBeUndefined();
    expect(ld.itemListElement[2].item.eligibleDuration).toBeUndefined();
  });
  test("video object JSON-LD omits every unsupplied field", () => {
    const embed = videoObjectJsonLd({
      name: "SDQ", description: "About the community",
      embedUrl: "https://www.youtube-nocookie.com/embed/abc12345678?rel=0",
      thumbnailUrl: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
    });
    expect(embed["@type"]).toBe("VideoObject");
    expect(embed.embedUrl).toContain("youtube-nocookie");
    expect(embed.contentUrl).toBeUndefined();
    const upload = videoObjectJsonLd({
      name: "Intro", contentUrl: "https://x.com/api/community/media/community/v1.mp4",
    });
    expect(upload.contentUrl).toContain(".mp4");
    expect(upload.embedUrl).toBeUndefined();
    expect(upload.thumbnailUrl).toBeUndefined();
    expect(upload.description).toBeUndefined();
  });
});

import {
  absoluteSeoUrl, canonicalOrigin, canonicalUrl, isIndexableHost,
  serializeJsonLd,
} from "../src/seo";
import { inviteVerdictFor } from "../src/invites";

describe("batch P auth/SEO honesty", () => {
  test("canonical is production from any host; only production indexes", () => {
    expect(canonicalOrigin()).toBe("https://ilhamsafari.com");
    expect(canonicalUrl("/community/sdq")).toBe(
      "https://ilhamsafari.com/community/sdq");
    expect(isIndexableHost("ilhamsafari.com")).toBe(true);
    expect(isIndexableHost("www.ilhamsafari.com")).toBe(true);
    for (const host of ["dev.ilhamsafari.com", "localhost", "x.com", "", null])
      expect(isIndexableHost(host)).toBe(false);
    // Staging render of a public indexable tab is still noindex.
    expect(robotsFor("public", true, "dev.ilhamsafari.com"))
      .toContain("noindex");
    expect(robotsFor("public", true, "ilhamsafari.com")).toBeUndefined();
  });
  test("seo urls canonicalize own hosts, keep external hosts", () => {
    expect(absoluteSeoUrl("/community/sdq", "https://dev.ilhamsafari.com"))
      .toBe("https://ilhamsafari.com/community/sdq");
    expect(absoluteSeoUrl(
      "https://dev.ilhamsafari.com/api/community/media/x.png"))
      .toBe("https://ilhamsafari.com/api/community/media/x.png");
    expect(absoluteSeoUrl("https://www.ilhamsafari.com/about"))
      .toBe("https://ilhamsafari.com/about");
    expect(absoluteSeoUrl("https://i.ytimg.com/vi/abc/hq.jpg"))
      .toBe("https://i.ytimg.com/vi/abc/hq.jpg");
    expect(absoluteSeoUrl(null)).toBe("");
  });
  test("staging robots disallows everything, offers no sitemap", () => {
    const staging = robotsTxt("https://dev.ilhamsafari.com", "public");
    expect(staging).not.toContain("Allow:");
    expect(staging).not.toContain("Sitemap:");
    expect(staging.split("Disallow: /\n").length)
      .toBe(AI_CRAWLERS.length + 2);
  });
  test("json-ld serialization cannot break out of the script tag", () => {
    const evil = serializeJsonLd({
      name: "</script><script>alert(1)</script>",
      description: "a & b < c",
    });
    expect(evil).not.toContain("</script>");
    expect(evil).not.toContain("<");
    expect(JSON.parse(evil).name)
      .toBe("</script><script>alert(1)</script>");
  });
  test("invite verdict separates wrong email from a dead link", () => {
    const row = {
      id: "1", code: "abc", tier: "premium" as const,
      email: "invited@example.com", max_uses: 1, uses: 0,
      status: "active", created_at: "2026-01-01T00:00:00.000Z",
      expires_at: null, duration_days: 30,
    };
    expect(inviteVerdictFor(row, "invited@example.com")).toBe("ok");
    expect(inviteVerdictFor(row, "other@example.com"))
      .toBe("email-mismatch");
    expect(inviteVerdictFor({ ...row, status: "revoked" },
      "other@example.com")).toBe("unusable");
    expect(inviteVerdictFor(null, "other@example.com")).toBe("unusable");
  });
  test("dead patterns stay dead: request-host canonical, fail-open robots, raw json-ld", () => {
    const read = (rel: string) =>
      readFileSync(new URL(rel, import.meta.url), "utf8");
    expect(read("../../../src/layouts/Base.astro"))
      .not.toContain("Astro.url.origin}${Astro.url.pathname}");
    expect(read("../../../src/layouts/Base.astro"))
      .not.toContain("JSON.stringify(jsonLd)");
    expect(read("../../../src/pages/robots.txt.ts"))
      .not.toContain('?? "public"');
  });
});

describe("share preview image choice (OG/icon package)", () => {
  test("community preview is always the 1200x630 banner (Pola B)", () => {
    // Cover (1600x900) / page image must not make tab shares a
    // different image or ratio than Privacy/Terms.
    expect(previewImageFor({ surface: "community", image: "/cover.jpg" })).toBe(OG_COMMUNITY_IMAGE);
    expect(previewImageFor({ surface: "community" })).toBe(OG_COMMUNITY_IMAGE);
    expect(previewImageFor({ surface: "community", image: "/course.jpg" })).toBe(OG_COMMUNITY_IMAGE);
    expect(OG_IMAGE_WIDTH).toBe(1200);
    expect(OG_IMAGE_HEIGHT).toBe(630);
  });
  test("website preview falls back to website banner", () => {
    expect(previewImageFor({ surface: "website" })).toBe(OG_WEBSITE_IMAGE);
    expect(previewImageFor({ surface: "website", image: "/hero.jpg" })).toBe("/hero.jpg");
  });
  test("Fase 3D dims/alt only when true: exact banner path, own alt", () => {
    expect(isKnownOgBanner(OG_WEBSITE_IMAGE)).toBe(true);
    expect(isKnownOgBanner(`https://ilhamsafari.com${OG_COMMUNITY_IMAGE}`)).toBe(true);
    expect(isKnownOgBanner("https://sdq.nulis.in" + OG_COMMUNITY_IMAGE)).toBe(true);
    // Not guessed from empty/unknown images, old banner is dead.
    expect(isKnownOgBanner("")).toBe(false);
    expect(isKnownOgBanner(null)).toBe(false);
    expect(isKnownOgBanner("/hero.jpg")).toBe(false);
    expect(isKnownOgBanner("/brand/og-community-2026-12-27-1200x630.jpg")).toBe(false);
    expect(ogImageAltFor({ image: OG_WEBSITE_IMAGE, brandName: "Brand" })).toBe("Brand");
    expect(ogImageAltFor({ image: "/hero.jpg", imageAlt: "Hero alt", brandName: "Brand" })).toBe("Hero alt");
    expect(ogImageAltFor({ image: "/hero.jpg", brandName: "Brand" })).toBeNull();
  });
  test("Fase 3D one writer per og/twitter/canonical/description tag", () => {
    // Source count with reason: a second writer is exactly how
    // duplicate og tags ship; behaviour is the live HTML check.
    const { readFileSync } = require("node:fs");
    const base = readFileSync(new URL("../../../src/layouts/Base.astro", import.meta.url), "utf8");
    for (const tag of ['property="og:type"', 'property="og:title"',
      'name="twitter:card"', 'rel="canonical"', 'name="description"'])
      expect(base.split(tag).length - 1, tag).toBe(1);
    expect(base).toContain("pageType: ogType");
    expect(base).toContain("articleMeta:");
    for (const p of ["../../../src/pages/posts/[slug].astro",
      "../../../src/pages/id/posts/[slug].astro"]) {
      const post = readFileSync(new URL(p, import.meta.url), "utf8");
      expect(post).toContain('ogType="article"');
      expect(post).toContain("publishedTime:");
      expect(post).toContain("author:");
    }
  });
});

describe("community staging hostname (Fase 1 sdq-dev)", () => {
  test("sdq-dev is noindex, robots disallow, canonical stays production", () => {
    expect(isIndexableHost("sdq-dev.nulis.in")).toBe(false);
    expect(robotsFor("public", true, "sdq-dev.nulis.in")).toBe("noindex, nofollow");
    const robots = robotsTxt("https://sdq-dev.nulis.in", "public");
    expect(robots).toContain("Disallow: /");
    expect(robots).not.toContain("Sitemap:");
    expect(canonicalOrigin()).toBe("https://ilhamsafari.com");
    expect(previewImageFor({ surface: "community" })).toBe(OG_COMMUNITY_IMAGE);
  });
});

import {
  canonicalUrlFor, fullTitleFor, manifestHrefFor, siteNameForSurface,
} from "../src/seo";

describe("brand hostname seo (Fase 1B)", () => {
  test("community title/site_name carry no website brand", () => {
    const base = { websiteSiteName: "ILHAMSAFARI", separator: "|" };
    expect(fullTitleFor({ ...base, title: "Classroom", surface: "community" }))
      .toBe("Classroom | Self Dev Quest");
    expect(fullTitleFor({ ...base, title: "Self Dev Quest", surface: "community" }))
      .toBe("Self Dev Quest");
    expect(fullTitleFor({ ...base, surface: "community", hostname: "sdq-dev.nulis.in" }))
      .toBe("Self Dev Quest");
    expect(fullTitleFor({ ...base, title: "Home", surface: "website" }))
      .toBe("Home | ILHAMSAFARI");
    expect(siteNameForSurface("community", null, "ILHAMSAFARI"))
      .toBe("Self Dev Quest");
    expect(siteNameForSurface("website", "sdq-dev.nulis.in", "ILHAMSAFARI"))
      .toBe("Self Dev Quest");
    expect(siteNameForSurface("website", "dev.ilhamsafari.com", "ILHAMSAFARI"))
      .toBe("ILHAMSAFARI");
  });
  test("canonical + manifest per host; staging noindex, production indexes", () => {
    expect(canonicalUrlFor("/community/sdq", "sdq-dev.nulis.in"))
      .toBe("https://sdq-dev.nulis.in/");
    expect(canonicalUrlFor("/community/sdq/classroom", "sdq-dev.nulis.in"))
      .toBe("https://sdq-dev.nulis.in/classroom");
    expect(canonicalUrlFor("/community/sdq/sign-in", "sdq.nulis.in"))
      .toBe("https://sdq.nulis.in/sign-in");
    expect(canonicalUrlFor("/community/sdq", "sdq.nulis.in"))
      .toBe("https://sdq.nulis.in/");
    expect(canonicalUrlFor("/community/sdq/classroom", "sdq.nulis.in"))
      .toBe("https://sdq.nulis.in/classroom");
    expect(robotsFor("public", true, "sdq.nulis.in")).toBeUndefined();
    expect(canonicalUrlFor("/", "dev.ilhamsafari.com"))
      .toBe("https://ilhamsafari.com/");
    expect(manifestHrefFor("community")).toBe("/manifest-community.webmanifest");
    expect(manifestHrefFor("website", "sdq-dev.nulis.in"))
      .toBe("/manifest-community.webmanifest");
    expect(manifestHrefFor("website", "ilhamsafari.com"))
      .toBe("/manifest.webmanifest");
    expect(isIndexableHost("sdq.nulis.in")).toBe(true);
    expect(isIndexableHost("sdq-dev.nulis.in")).toBe(false);
    expect(robotsFor("public", true, "sdq-dev.nulis.in"))
      .toBe("noindex, nofollow");
    const robots = robotsTxt("https://sdq.nulis.in", "public");
    expect(robots).toContain("Sitemap: https://sdq.nulis.in/sitemap.xml");
    expect(robots).toContain("Disallow: /sign-in");
    expect(robots).not.toContain("ilhamsafari.com");
  });
  test("og urls absolutize on the community host, short path", () => {
    expect(absoluteSeoUrl("/brand/og-community-2026-12-28-1200x630.jpg",
      "https://sdq-dev.nulis.in"))
      .toBe("https://sdq-dev.nulis.in/brand/og-community-2026-12-28-1200x630.jpg");
    expect(absoluteSeoUrl("https://sdq-dev.nulis.in/community/sdq/about"))
      .toBe("https://sdq-dev.nulis.in/about");
    expect(absoluteSeoUrl("/brand/og-website-2026-12-27-1200x630.jpg",
      "https://dev.ilhamsafari.com"))
      .toBe("https://ilhamsafari.com/brand/og-website-2026-12-27-1200x630.jpg");
  });
});

describe("Fase 2C-2 personal deployment seo", () => {
  test("personal manifest is website brand, never SDQ", () => {
    const manifest = JSON.parse(manifestForHostname("dev.ilhamsafari.com"));
    expect(manifest.name).toBe("Ilham Safari");
    expect(JSON.stringify(manifest)).not.toContain("Self Dev Quest");
  });
});

describe("Pola B meta: per-tab description + sign-in title", () => {
  const base = { communitySurface: true, communityName: "Self Dev Quest",
    description: "Small wins, steady growth.",
    fallback: "A community for people building a normal, capable life." };
  test("tab description beats the tagline", () => {
    expect(metaDescriptionFor({ ...base, pathname: "/community/sdq/classroom" }))
      .toContain("Courses and lessons in Self Dev Quest");
    expect(metaDescriptionFor({ ...base, pathname: "/quests" }))
      .toContain("Practice quests in Self Dev Quest");
    expect(metaDescriptionFor({ ...base, pathname: "/calendar" }))
      .toContain("Upcoming events in Self Dev Quest");
  });
  test("plans/feed keep their own, about uses community description, private stays", () => {
    expect(metaDescriptionFor({ ...base, pathname: "/plans", description: "Plans from Rp100.000" }))
      .toBe("Plans from Rp100.000");
    expect(metaDescriptionFor({ ...base, pathname: "/about" })).toBe(base.fallback);
    expect(metaDescriptionFor({ ...base, pathname: "/classroom", description: "Private community" }))
      .toBe("Private community");
    expect(metaDescriptionFor({ ...base, communitySurface: false, pathname: "/privacy" }))
      .toBe(base.description);
  });
  test("sign-in title names the door", () => {
    const t = { websiteSiteName: "ILHAMSAFARI", separator: "|", surface: "community" as const };
    expect(fullTitleFor({ ...t, title: "Self Dev Quest", pathname: "/community/sdq/sign-in" }))
      .toBe("Sign in | Self Dev Quest");
    expect(fullTitleFor({ ...t, title: "Classroom", pathname: "/community/sdq/classroom" }))
      .toBe("Classroom | Self Dev Quest");
  });
});
