// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
import { openPostDetail, postCardClickAction } from "../src/postcard-actions";
const layout = read("../../../src/layouts/CommunityLayout.astro");
const postcard = read("../src/postcard-actions.ts");
const postCardAstro = read("../../../src/components/community/PostCard.astro");
const postModalAstro = read("../../../src/components/community/PostModal.astro");
const editorLoader = read("../src/editor-loader.ts");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(astro|ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("perf contract A-D", () => {
  test("A: one post path — card body opens modal, never navigates", () => {
    expect(postcard).toContain('new CustomEvent("cm:open-post"');
    expect(postcard).not.toContain('if (action === "open") location.href');
    expect(layout).toContain('document.addEventListener("cm:open-post"');
  });
  test("A: partial always canonical feed endpoint", () => {
    // Pola C: communityBase is "" on the community hostname, so
    // the modal fetch is born short (/?post=), long elsewhere.
    expect(layout).toContain('`${communityBase || "/"}?post=${encodeURIComponent(slug)}&partial=1${extra}`');
    expect(layout).toContain("data-community-base={base}");
    expect(layout).not.toContain("data-community-link-base");
    expect(layout).not.toContain("`${location.pathname}?post=");
  });
  test("A: edit intent only from the Edit item, one click (behaviour)", () => {
    const href = "/community/self-dev-quest/feed/hello";
    // Edit menu item: intent rides the open event.
    expect(openPostDetail(href, true)).toEqual({ href, edit: true });
    // Card-body click: no edit key at all, reader never lands in
    // the editor by accident.
    expect(openPostDetail(href)).toEqual({ href });
    expect(openPostDetail(href)).not.toHaveProperty("edit");
    expect(postCardClickAction({ interactive: false, hasSelection: false, modifier: false })).toBe("open");
    expect(postCardClickAction({ interactive: true, hasSelection: false, modifier: false })).toBe("ignore");
  });
  test("A: synthetic edit click + card edit-param link are dead (absence)", () => {
    // Architecture locks, reason: edit opens via the explicit
    // cm:edit-post event; a synthetic click on the modal menu item
    // or a edit-param card link reintroduces the two-click bug.
    expect(layout).not.toContain('getElementById("edit-post-btn")?.' + 'click()');
    expect(postCardAstro).not.toContain("?edit" + "=1");
    expect(postModalAstro).not.toContain("location.search");
    expect(postCardAstro).toMatch(/\{isAuthor && <button[^>]*data-edit-post=/);
    expect(layout).toContain('new CustomEvent("cm:edit-post"');
    expect(postModalAstro).toContain('addEventListener("cm:edit-post"');
    // Direct link: edit intent is read before the URL is cleaned.
    const direct = layout.slice(layout.indexOf("// Direct link:"));
    expect(direct.indexOf('directParams.get("edit")'))
      .toBeLessThan(direct.indexOf("replaceUrl"));
  });
  test("A: fragment scripts load once, no cache-bust re-execution", () => {
    expect(layout).toContain("loadedFragmentScripts");
    expect(layout).not.toContain('"pm=" + Date.now()');
  });
  test("A: editor inside post modal stays lazy until intent", () => {
    expect(editorLoader).toContain('el.closest("#cm-post-modal")');
  });
  test("A: history race guard + cache invalidation, clear only on viewer change", () => {
    // Scroll restoration revision: the old expected-popstate
    // counter is dead; consumption/anti-double-back flags own the
    // close A -> open B race instead. Acceptance 2026-12-24
    // semantics: pendingLayerCloseSeq marks a traversal-first
    // close request whose popstate closes the dialog (X/backdrop/
    // Escape/delete), popstateClosingSeq a traversal already
    // closing it — never close-first-then-back.
    expect(layout.includes("expectedPopstates")).toBe(false);
    expect(layout.includes("pendingLayerCloseSeq = postLayer.seq")).toBe(true);
    expect(layout.includes("popstateClosingSeq = pending")).toBe(true);
    expect(layout).not.toContain("new KeyboardEvent");
    expect(layout).toContain("cm:post-invalidate");
    // Fragment HTML is viewer-specific, so an account change must
    // clear it — but that is the ONLY clear: exactly one call,
    // guarded by the viewer actually changing (no blanket clear
    // on navigation/invalidation, which stays per-slug delete).
    expect([...layout.matchAll(/postCache\.clear\(\)/g)]).toHaveLength(1);
    expect(
      /if \(viewerNow !== postCacheViewer\) \{ postCacheViewer = viewerNow; postCache\.clear\(\); \}/
        .test(layout),
    ).toBe(true);
  });
  test("B: zero location.reload in member surfaces", () => {
    const root = new URL("../../../", import.meta.url).pathname;
    const files = [...walk(join(root, "src")), ...walk(join(root, "plugins/community/src"))];
    const offenders = files.filter((f) => readFileSync(f, "utf8").includes("location.reload"));
    expect(offenders).toEqual([]);
  });
  test("C: shell bell/settings lazy, not loaded per render", () => {
    expect(layout).not.toContain("listNotifications(Astro.locals.user.id");
    expect(layout).not.toContain("referralStats(Astro.locals.user.id");
    expect(layout).not.toContain("getPrefs(Astro.locals.user.id");
    expect(layout).toContain("/api/community/shell?part=bell");
    expect(layout).toContain("/api/community/shell?part=settings");
  });
});

describe("Fase 6 community cepat terukur", () => {
  // Reason: dead memberCount queries and unbounded idle-warm were
  // measured render cost with zero rendered output (contract
  // community-10x-cepat Fase 6); these locks keep them dead.
  test("6a: dead memberCount gone from the eight surfaces", () => {
    for (const p of ["index", "calendar", "quests", "leaderboard", "checkout", "profile"]) {
      const page = read(`../../../src/pages/community/[slug]/${p}.astro`);
      expect(page).not.toContain("countMembers");
      expect(page).not.toContain("memberCount=");
    }
    for (const p of ["classroom/index", "classroom/[course]"]) {
      const page = read(`../../../src/pages/community/[slug]/${p}.astro`);
      expect(page).not.toContain("countMembers");
      expect(page).not.toContain("memberCount=");
    }
  });
  test("6b/6c: gateOfferTruth one wave, skipped focus/non-member; pending cached", () => {
    expect(layout.includes("isMember && !focus")).toBe(true);
    expect(layout.includes('sharedCached("pending-counts"')).toBe(true);
    const board = read("../../../src/pages/community/[slug]/leaderboard.astro");
    expect(board.indexOf("const boardAllowed")).toBeLessThan(board.indexOf('leaderboard("7d"'));
    expect(board.includes("boardAllowed ? leaderboard")).toBe(true);
  });
  test("6d: idle-warm bounded 3 tabs + 3 posts", () => {
    const tabNav = read("../src/tab-nav.ts");
    expect(tabNav.includes("if (warmed >= 3) return;")).toBe(true);
    expect(layout.includes("let budget = 3;")).toBe(true);
  });
  test("6f: course detail anon route rule present", () => {
    const config = read("../../../astro.config.mjs");
    expect(config.includes('"/community/[slug]/classroom/[course]"')).toBe(true);
  });
});
