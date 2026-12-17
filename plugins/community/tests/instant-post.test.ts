// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const index = read("../../../src/pages/community/[slug]/index.astro");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const postModal = read("../../../src/components/community/PostModal.astro");
const comment = read("../../../src/components/community/CommentThread.astro");
const modalCss = read("../../../src/styles/post-modal.css");
const postCard = read("../../../src/components/community/PostCard.astro");
const feed = read("../src/feed.ts");
const api = read("../../../src/pages/api/community/feed.ts");

describe("instant post contract", () => {
  test("comment input stretches to the right edge", () => {
    expect(modalCss).toContain("grid-template-columns: 28px minmax(0, 1fr) 44px");
    expect(modalCss).toContain("#comment-form [data-wys] { grid-area: editor;");
  });
  test("no More category button, pills slide", () => {
    expect(index).not.toContain("pills-more");
    expect(index).not.toContain("pill--extra");
    expect(index).not.toContain("More…");
  });
  test("post modal is ONE render system: no instant paint (contract A)", () => {
    // Two renders of the same post (JS instant from card vs fragment)
    // differ in element order/body/chrome — the swap always jumped
    // (Henry videos 2026-12-17). The fragment is the only post UI.
    expect(layout).not.toContain("instantFromCard");
    expect(layout).not.toContain("cm-instant");
    expect(layout).toContain("fetchPostPartial");
    expect(layout).toContain("pointerover");
    // Viewport+idle prefetch, bounded, Save-Data gated; TTL cache;
    // warm click swaps synchronously, cold click one skeleton swap.
    expect(layout).toContain("IntersectionObserver");
    expect(layout).toContain("requestIdleCallback");
    expect(layout).toContain("saveData");
    expect(layout).toContain("POST_CACHE_TTL = 60_000");
    expect(layout).toContain("warmPostHtml");
    expect(layout).toContain("cm-post-skeleton");
  });
  test("fragment CSS is global via layout, styled on every surface", () => {
    expect(layout).toContain('import "../styles/post-modal.css"');
    expect(layout).toContain('import "../styles/share-button.css"');
    expect(modalCss).toContain(".cm-postmodal-content{padding:28px 36px 40px");
    expect(postModal).not.toContain("<style>");
    expect(comment).not.toContain("<style>");
  });
  test("liked_by_me truthful at paint on card and modal", () => {
    expect(feed).toContain("AS liked_by_me");
    expect(feed).toContain("getPostForModal");
    expect(postCard).toContain("post.liked_by_me === 1");
    expect(postModal).toContain("post.liked_by_me === 1");
  });
  test("comment raw payload only ships for own comments", () => {
    expect(comment).toContain("viewerId === c.author_id ? c.body : undefined");
    expect(comment).toContain("viewerId === r.author_id ? r.body : undefined");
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
