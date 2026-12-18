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

// CSS rule lookup for the live post modal. The M1.4 lightbox
// cascade helpers (winningDecl & co) died with the lightbox
// (media R2) and had zero callers; removed Kontrak I.
type CssDecl = { prop: string; value: string; important: boolean };
type CssRule = {
  selectors: string[]; decls: CssDecl[]; media: string[];
  order: number; mediaBlock: number; // -1 = no @media
};
const splitTop = (s: string, sep: string): string[] => {
  const out: string[] = []; let depth = 0; let cur = ""; let quote = "";
  for (const ch of s) {
    if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
};
const parseCss = (css: string, state: { order: number; block: number },
  media: string[] = [], mediaBlock = -1): CssRule[] => {
  const rules: CssRule[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const prelude = css.slice(i, open).trim();
    let depth = 1; let j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === "{") depth++; else if (css[j] === "}") depth--;
      j++;
    }
    const body = css.slice(open + 1, j - 1);
    if (/^@media\b/.test(prelude)) {
      const block = state.block++;
      rules.push(...parseCss(body, state,
        [...media, prelude.replace(/^@media\s*/, "").trim()], block));
    } else if (prelude && !prelude.startsWith("@")) {
      const decls = splitTop(body, ";").flatMap((d) => {
        const k = d.indexOf(":");
        if (k < 0) return [];
        const prop = d.slice(0, k).trim().toLowerCase();
        let value = d.slice(k + 1).trim();
        const important = /!important\s*$/.test(value);
        value = value.replace(/!important\s*$/, "").trim();
        // `background: <colour>` competes for background-color.
        const norm = prop === "background" &&
          /^(#[\da-f]+|var\(|rgb|hsl|transparent|black|white)/i.test(value)
          ? "background-color" : prop;
        return [{ prop: norm, value, important }];
      });
      rules.push({
        selectors: splitTop(prelude, ",").map((s) => s.trim()),
        decls, media, order: state.order++, mediaBlock,
      });
    }
    i = j;
  }
  return rules;
};
const px = (v: string | undefined) =>
  v ? Number(v.match(/([\d.]+)px/)?.[1] ?? NaN) : NaN;
// Small rule lookup for plain .css files (post-modal.css, card style):
// every declaration block whose selector mentions `needle`.
const declsFor = (css: string, needle: string): CssDecl[] =>
  parseCss(css.replace(/\/\*[\s\S]*?\*\//g, ""), { order: 0, block: 0 })
    .filter((r) => r.selectors.some((s) => s.includes(needle)))
    .flatMap((r) => r.decls);
const minPx = (decls: CssDecl[], prop: string) =>
  Math.max(0, ...decls.filter((d) => d.prop === prop).map((d) => px(d.value)));

describe("post modal contract (instant paint dead, Kontrak A)", () => {
  test("comment input stretches to the right edge", () => {
    // Composer grid guarded in mobile-n3.test.ts.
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
    // liked_by_me SQL guarded in comment-thread-c1c8.test.ts.
    expect(feed).toContain("getPostForModal");
    expect(postCard).toContain("post.liked_by_me === 1");
    expect(postModal).toContain("post.liked_by_me === 1");
  });
  test("comment raw payload only ships for own comments", () => {
    expect(comment).toContain("viewerId === c.author_id ? c.body : undefined");
    expect(comment).toContain("viewerId === r.author_id ? r.body : undefined");
  });
  test("partial fragment is read-only, no membership writes", () => {
    // Kontrak E: read-only snapshot is the page-ritual option.
    expect(index).toContain("snapshot: postPartialEarly ? { readOnly: true } : true");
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

describe("skool modal structure (Henry 2026-12-17)", () => {
  test("bigger full-height modal, full-width body, no empty right space", () => {
    // Henry 2026-12-17 evening: 1120px, viewport-tall column.
    expect(layout).toContain("width:min(1120px,100vw)");
    // Full-height --vvh guarded in mobile-n3.test.ts.
    expect(layout).not.toContain("width:min(800px");
    expect(modalCss).not.toContain("max-width: 68ch");
    expect(modalCss).not.toContain("max-width:min(68ch,100%)");
  });
  test("comments are bubbles, actions below, builder matches", () => {
    expect(comment).toContain('class="comment__bubble"');
    expect(comment).toContain('bubble.className = "comment__bubble"');
    expect(modalCss).toContain(".comment__bubble{");
  });
  test("latest pill pages in all threads then highlights newest", () => {
    expect(comment).toContain("data-latest-comments");
    expect(comment).toContain("syncLatestPill");
    expect(comment).toContain('section.dataset.hasMore === "1"');
    expect(modalCss).toContain(".comments__latest{");
  });
  test("comment input in flow below latest comment, never floating", () => {
    // Henry 2026-12-17 evening: scroll to the bottom, input under
    // the newest comment — not a fixed/sticky floating bar.
    // Static in-flow form + span margins guarded in mobile-n3.test.ts.
    expect(modalCss).not.toContain("#comment-form{\n    position:fixed");
    expect(modalCss).not.toContain("position: sticky; bottom: 0; z-index: 5");
    expect(modalCss).not.toContain("padding-bottom:118px");
    // Form is the last element of the thread markup.
    expect(comment.indexOf('id="comment-form"')).toBeGreaterThan(
      comment.indexOf("data-more-comments"));
    // Reply brings the bottom input into view before focusing.
    expect(comment).toContain('form.scrollIntoView({ block: "end"');
  });
  test("media plays inline + native fullscreen; lightbox destroyed (R2)", () => {
    expect(layout.toLowerCase()).not.toContain("lightbox");
    // MediaViewer mount guarded in tahap25-shell.test.ts.
  });
});

describe("mobile/tablet like+reply+bar (Henry 2026-12-17)", () => {
  const actions = read("../src/postcard-actions.ts");
  const memberApi = read("../src/member-api.ts");
  const toast = read("../src/toast.ts");
  test("fragment scripts marked loaded only after success, retry once", () => {
    // Ordering, not presence: the loaded-mark must sit inside the
    // load handler, after it registers and before resolve(true);
    // the error path must never mark, must retry once, then leave
    // the src unmarked so reopening retries.
    const start = layout.indexOf("const loadFragmentScript");
    const slice = layout.slice(start, layout.indexOf("const jobs", start));
    const loadAt = slice.indexOf('addEventListener("load"');
    const markAt = slice.indexOf("loadedFragmentScripts.add(src)");
    const errorAt = slice.indexOf('addEventListener("error"');
    expect(loadAt).toBeGreaterThanOrEqual(0);
    expect(markAt).toBeGreaterThan(loadAt);
    expect(markAt).toBeLessThan(errorAt);
    expect(slice.slice(errorAt)).not.toContain("loadedFragmentScripts.add");
    expect(slice).toContain("attempt < 1");
    expect(slice).toContain("loadFragmentScript(src, attempt + 1)");
    expect(slice).toContain("pendingFragmentScripts.delete(src)");
    // Handlers before paint: applyFragment awaits readiness and
    // refuses the swap before replaceChildren, never after.
    const apply = layout.slice(layout.indexOf("const applyFragment"),
      layout.indexOf("const warm = warmPostHtml"));
    const awaitAt = apply.indexOf("await runFragmentScripts(doc)");
    const swapAt = apply.indexOf("postContent.replaceChildren(frag)");
    expect(awaitAt).toBeGreaterThanOrEqual(0);
    expect(awaitAt).toBeLessThan(swapAt);
    expect(apply.indexOf('throw new Error("fragment scripts failed")'))
      .toBeLessThan(swapAt);
    // Prefetch warms the same handlers (first tap is never dead).
    expect(layout).toContain(
      "void runFragmentScripts(new DOMParser().parseFromString(html");
  });
  test("like delegated once, is-liked + 44px on card and modal", () => {
    // One delegated document handler (cards prepended after posting
    // work too), bound once — no per-button like binding to drift.
    expect(actions).toContain("__cmPostCardActionsBound");
    expect(actions).toMatch(
      /document\.addEventListener\("click"[\s\S]*?closest<HTMLButtonElement>\("\[data-like-post\]"\)/);
    expect(actions).not.toMatch(
      /querySelectorAll\("\[data-like-post\]"\)\.forEach/);
    // Modal like is delegated the same way in the fragment script.
    expect(postModal).toMatch(
      /document\.addEventListener\("click"[\s\S]*?closest<HTMLButtonElement>\("#like"\)/);
    // Server truth paints is-liked + aria-pressed on both surfaces;
    // sync toggles both so card and modal never disagree.
    for (const src of [postCard, postModal]) {
      expect(src).toContain('"is-liked": post.liked_by_me === 1');
      expect(src).toContain('aria-pressed={post.liked_by_me === 1');
    }
    expect(actions.match(/classList\.toggle\("is-liked"/g)?.length)
      .toBeGreaterThanOrEqual(2); // card buttons + modal button
    // >=44px both axes, and a visible liked colour/fill rule.
    const cardLike = declsFor(postCard, ".post__like");
    expect(minPx(cardLike, "min-width")).toBeGreaterThanOrEqual(44);
    expect(minPx(cardLike, "min-height")).toBeGreaterThanOrEqual(44);
    expect(declsFor(postCard, ".post__like.is-liked")
      .some((d) => d.prop === "color")).toBe(true);
    const modalLike = declsFor(modalCss, ".post-actions #like");
    expect(minPx(modalLike, "min-width")).toBeGreaterThanOrEqual(44);
    expect(minPx(declsFor(modalCss, ".post-actions button"), "min-height"))
      .toBeGreaterThanOrEqual(44);
    expect(declsFor(modalCss, "#like.is-liked")
      .some((d) => d.prop === "color")).toBe(true);
    expect(declsFor(modalCss, "#like.is-liked svg")
      .some((d) => d.prop === "fill")).toBe(true);
  });
  test("no bottom space: full-height flex, bar pinned by auto margin", () => {
    expect(modalCss).toContain("min-height:100%;display:flex;flex-direction:column");
    expect(modalCss).not.toContain("content-visibility: auto");
    expect(modalCss).not.toContain("#comment-form:focus-within");
    expect(comment).toContain('form.scrollIntoView({ block: "end" });');
  });
  test("viewer geometry has one owner in media.css, no lightbox cascade", () => {
    expect(layout.toLowerCase()).not.toContain("lightbox");
    // Viewer geometry guarded in media-viewer.test.ts.
    const mediaCss = read("../../../src/styles/media.css");
    expect(mediaCss).not.toContain("--kb-inset");
  });
  test("hung request cannot lock buttons; toast never eats taps", () => {
    // Kontrak G: timeout lives in the one foundation member-api wraps.
    expect(memberApi).toContain("src/lib/api");
    expect(read("../../../src/lib/api.ts")).toContain("AbortSignal.timeout");
    expect(toast).toContain("pointer-events:none");
    expect(comment).toContain("finally { likeBtn.disabled = false; }");
  });
});
