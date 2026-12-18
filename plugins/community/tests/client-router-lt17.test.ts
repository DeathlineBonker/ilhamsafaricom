// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { onPageLoad } from "../src/page-init";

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
  test("prefetch never site-wide; exactly 8 tabs marked", () => {
    expect(read("astro.config.mjs")).not.toContain("prefetchAll: true");
    const layout = read("src/layouts/CommunityLayout.astro");
    expect(layout.match(/data-astro-prefetch="hover"/g)?.length).toBe(8);
    // manual tab intent prefetch (body discarded) is gone
    expect(layout).not.toContain("Tab prefetch on intent only");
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
