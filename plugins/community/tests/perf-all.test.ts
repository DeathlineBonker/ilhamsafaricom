// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const postcard = read("../src/postcard-actions.ts");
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
  test("A: partial always canonical feed endpoint, edit forwarded", () => {
    expect(layout).toContain("`${communityBase}?post=${encodeURIComponent(slug)}&partial=1${extra}`");
    expect(layout).not.toContain("`${location.pathname}?post=");
    expect(layout).toContain('url.searchParams.get("edit") === "1"');
  });
  test("A: fragment scripts load once, no cache-bust re-execution", () => {
    expect(layout).toContain("loadedFragmentScripts");
    expect(layout).not.toContain('"pm=" + Date.now()');
  });
  test("A: editor inside post modal stays lazy until intent", () => {
    expect(editorLoader).toContain('el.closest("#cm-post-modal")');
  });
  test("A: history race guard + cache invalidation, clear only on viewer change", () => {
    expect(layout).toContain("expectedPopstates");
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
