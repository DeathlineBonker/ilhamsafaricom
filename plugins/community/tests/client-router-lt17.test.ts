// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { onPageLoad } from "../src/page-init";
import { isTabPath, PendingNav, TabHtmlCache } from "../src/tab-nav";

const read = (p: string) => readFileSync(p, "utf8");

// Behaviour: onPageLoad is the one re-wire door. With the router
// meta present init waits for astro:page-load and cleanup runs on
// astro:before-swap; without it (Manage/checkout/auth) init runs
// immediately, exactly as a plain script did before LT-17.
describe("LT-17 onPageLoad behaviour", () => {
  const fakeDocument = (router: boolean) => {
    const listeners = new Map<string, (() => void)[]>();
    return {
      listeners,
      querySelector: (sel: string) =>
        router && sel.includes("astro-view-transitions-enabled") ? {} : null,
      addEventListener: (type: string, fn: () => void) =>
        listeners.set(type, [...(listeners.get(type) ?? []), fn]),
      fire: (type: string) => listeners.get(type)?.forEach((fn) => fn()),
    };
  };
  const withDocument = (doc: unknown, fn: () => void) => {
    const g = globalThis as { document?: unknown };
    const prev = g.document;
    g.document = doc;
    try { fn(); } finally { g.document = prev; }
  };

  test("router page: init on page-load, cleanup on before-swap, re-init next page", () => {
    const doc = fakeDocument(true);
    withDocument(doc, () => {
      let inits = 0, cleanups = 0;
      onPageLoad(() => { inits++; return () => { cleanups++; }; });
      expect(inits).toBe(0);
      doc.fire("astro:page-load");
      expect(inits).toBe(1);
      doc.fire("astro:before-swap");
      expect(cleanups).toBe(1);
      doc.fire("astro:page-load");
      expect(inits).toBe(2);
      expect(cleanups).toBe(1); // no double cleanup
    });
  });

  test("no-router page: init immediately, no listeners", () => {
    const doc = fakeDocument(false);
    withDocument(doc, () => {
      let inits = 0;
      onPageLoad(() => { inits++; });
      expect(inits).toBe(1);
      expect(doc.listeners.size).toBe(0);
    });
  });
});

// Absence locks (Kontrak I allowlist): the boundaries that must
// stay dead/full-reload, and the manual systems LT-17 replaced.
describe("LT-17 boundaries stay full-reload", () => {
  test("prefetch never site-wide; hover link-prefetch stays dead", () => {
    expect(read("astro.config.mjs")).not.toContain("prefetchAll: true");
    const layout = read("src/layouts/CommunityLayout.astro");
    // <link rel=prefetch> cannot serve no-store member pages to
    // the router; tab-nav.ts idle-warms into memory instead.
    expect(layout).not.toContain('data-astro-prefetch="hover"');
  });

  test("auth/pay/marketing never mount the router", () => {
    expect(read("src/components/community/AuthCard.astro")).not.toContain("clientRouter");
    expect(read("src/pages/pay/[order].astro")).not.toContain("clientRouter");
    expect(read("src/layouts/Base.astro")).not.toContain("<ClientRouter fallback=\"swap\" />\n\t\t<main");
  });

  test("element-bound card/share handlers stay dead (delegated now)", () => {
    expect(read("plugins/community/src/postcard-actions.ts"))
      .not.toContain('querySelectorAll(".post__menu-btn").forEach');
    expect(read("src/components/community/ShareButton.astro"))
      .not.toContain('querySelectorAll("[data-share]").forEach');
  });
});

// LT-17 tab-nav behaviour: cache single-flight/TTL/redirect rules,
// pending block, exact tab paths. The browser wiring (capture
// click, before-preparation loader) is source-locked below.
describe("LT-17 tab HTML cache", () => {
  const res = (url: string, html = "<html>ok</html>", ok = true) => ({
    ok, url,
    headers: { get: () => "text/html; charset=utf-8" },
    text: async () => html,
  });

  test("warm is single-flight and fresh hits skip fetch", async () => {
    let calls = 0;
    const cache = new TabHtmlCache(async (url) => { calls++; return res(url); });
    const url = "https://x.test/community/sdq/classroom";
    const [a, b] = await Promise.all([cache.warm(url), cache.warm(url)]);
    expect(calls).toBe(1);
    expect(a?.html).toContain("ok");
    expect(b?.html).toContain("ok");
    expect(cache.fresh(url)).toContain("ok");
    await cache.warm(url);
    expect(calls).toBe(1);
  });

  test("TTL expiry and invalidation drop entries", async () => {
    let now = 0;
    const cache = new TabHtmlCache(async (url) => res(url), () => now, 30_000);
    const url = "https://x.test/community/sdq/plans";
    await cache.warm(url);
    now = 29_999;
    expect(cache.fresh(url)).not.toBeNull();
    now = 30_000;
    expect(cache.fresh(url)).toBeNull();
    await cache.warm(url);
    cache.invalidateAll();
    expect(cache.fresh(url)).toBeNull();
  });

  test("redirected or failed HTML is returned once, never cached", async () => {
    const cache = new TabHtmlCache(async () =>
      res("https://x.test/community/sdq/about"));
    const got = await cache.warm("https://x.test/community/sdq/classroom");
    expect(got?.finalUrl).toBe("/community/sdq/about");
    expect(cache.fresh("https://x.test/community/sdq/classroom")).toBeNull();
    const dead = new TabHtmlCache(async () => { throw new Error("down"); });
    expect(await dead.warm("https://x.test/community/sdq/plans")).toBeNull();
  });
});

describe("LT-17 pending + tab paths", () => {
  test("second tab click blocked until clear; begin moves target", () => {
    const pending = new PendingNav();
    expect(pending.blocksTabClick()).toBe(false);
    pending.begin("https://x.test/community/sdq/classroom");
    expect(pending.blocksTabClick()).toBe(true);
    pending.begin("https://x.test/community/sdq/search?q=a");
    expect(pending.pending).toContain("/search");
    pending.clear();
    expect(pending.blocksTabClick()).toBe(false);
  });

  test("only the 8 exact tab paths are cacheable tabs", () => {
    const base = "/community/sdq";
    for (const suffix of ["", "/classroom", "/calendar", "/members",
      "/quests", "/leaderboard", "/about", "/plans"])
      expect(isTabPath(base + suffix, base)).toBe(true);
    for (const path of ["/community/sdq/manage", "/community/sdq/checkout",
      "/community/sdq/feed/abc", "/community/sdq/classroom/course-1",
      "/community/other/plans", "/"])
      expect(isTabPath(path, base)).toBe(false);
  });

  test("community hostname: empty base matches short tab paths", () => {
    // Pola C: dataset.communityBase is "" on sdq/sdq-dev; tab
    // warm/pending must stay alive there, not disable itself.
    for (const path of ["/", "/classroom", "/calendar", "/members",
      "/quests", "/leaderboard", "/about", "/plans"])
      expect(isTabPath(path, "")).toBe(true);
    for (const path of ["/manage", "/checkout", "/feed/abc",
      "/classroom/course-1", "/community/sdq/quests"])
      expect(isTabPath(path, "")).toBe(false);
  });

});
