// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const index = read("../../../src/pages/community/[slug]/index.astro");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const postModal = read("../../../src/components/community/PostModal.astro");
const comment = read("../../../src/components/community/CommentThread.astro");
const api = read("../../../src/pages/api/community/feed.ts");

describe("instant post contract", () => {
  test("comment input stretches to the right edge", () => {
    expect(comment).toContain("grid-template-columns: 28px minmax(0, 1fr) 44px");
    expect(comment).toContain("#comment-form [data-wys] { grid-area: editor;");
  });
  test("no More category button, pills slide", () => {
    expect(index).not.toContain("pills-more");
    expect(index).not.toContain("pill--extra");
    expect(index).not.toContain("More…");
  });
  test("post opens instantly from card data, comments behind", () => {
    expect(layout).toContain("instantFromCard");
    expect(layout).toContain("Loading comments…");
    expect(layout).toContain("fetchPostPartial");
    expect(layout).toContain("pointerover");
  });
  test("instant paint geometry matches fragment, not scoped classes", () => {
    // Fragment classes are Astro-scoped; JS nodes reusing them render
    // unstyled and the swap flickers (Henry video 2026-12-17).
    expect(layout).toContain("cm-instant__title");
    expect(layout).toContain(":global(#cm-post-content .cm-instant){padding:28px 36px 40px");
    expect(layout).not.toContain('wrap.className = "cm-postmodal-content"');
    expect(layout).not.toContain('h.className = "title"');
  });
  test("partial fragment is read-only, no membership writes", () => {
    expect(index).toContain("if (user && postPartialEarly)");
    expect(postModal).not.toContain("memberLevel(user.id)");
  });
  test("partial fragment skips the whole feed render", () => {
    expect(index).toContain("postPartialEarly");
    expect(index).toContain("privateGate || postPartialEarly ? Promise.resolve({ posts: []");
  });
  test("approve/hide/trust optimistic, no reload, queue not recomputed", () => {
    expect(index).toContain("Optimistic moderation");
    expect(index).not.toContain('if (res.ok) location.reload(); else el.disabled = false;\n    });\n  });\n  const form');
    expect(postModal).toContain("delegated once");
    expect(api).toContain("skipQueue: true");
  });
});

describe("composer fill contract", () => {
  const wys = read("../src/wysiwyg.ts");
  test("editor mount stretches so body box fills modal height", () => {
    expect(wys).toContain('mount.className = "wys__mount"');
    expect(wys).toContain(".wys__mount{flex:1 1 auto");
    expect(wys).toContain(".wys__mount>.wys__box{flex:1 1 auto;min-height:0}");
  });
});
