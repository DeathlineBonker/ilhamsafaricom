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

// --- M1.4 cascade-aware CSS guard -------------------------------------
// The lightbox P0 shipped because guards asserted a good rule EXISTS
// somewhere in the file while a later/stronger rule (white
// --color-bg !important, un-reset centering translate) actually won.
// These helpers parse CommunityLayout's <style> blocks IN ORDER,
// track @media context, specificity (Astro-scoped selectors carry a
// cid attribute = +1 class level; :global(...) does not), !important
// and source order, then ask which declaration WINS for the lightbox
// dialog at a given viewport. A competing rule added anywhere fails
// here even if the good rule still exists.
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
const layoutRules: CssRule[] = (() => {
  const state = { order: 0, block: 0 };
  return [...layout.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .flatMap((m) => parseCss(m[1].replace(/\/\*[\s\S]*?\*\//g, ""), state));
})();
const mediaApplies = (query: string, w: number, h: number): boolean =>
  splitTop(query, ",").some((alt) =>
    alt.split(/\band\b/).every((part) => {
      const m = part.trim().match(
        /^\(\s*(max|min)-(width|height)\s*:\s*([\d.]+)px\s*\)$/);
      if (m) {
        const v = m[2] === "width" ? w : h; const n = Number(m[3]);
        return m[1] === "max" ? v <= n : v >= n;
      }
      const o = part.trim().match(/^\(\s*orientation\s*:\s*(landscape|portrait)\s*\)$/);
      if (o) return o[1] === "landscape" ? w > h : h >= w;
      return false; // unknown feature: never silently counts as applying
    }));
const unwrapGlobal = (sel: string): string =>
  sel.replace(/:global\(/g, "(").replace(/^\((.*)\)$/, "$1");
const lastCompound = (sel: string): string => {
  const s = unwrapGlobal(sel.trim());
  let depth = 0; let cut = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && /[\s>+~]/.test(ch)) cut = i + 1;
  }
  return s.slice(cut).trim();
};
// Does this selector style the lightbox dialog ITSELF (not its img,
// X, stage child or ::backdrop)? Generic `.cm dialog` counts;
// `:not(.cm__lightbox)` exclusions do not.
const targetsLightbox = (sel: string): boolean => {
  const c = lastCompound(sel);
  if (c.includes("::")) return false;
  if (/:not\([^)]*\.cm__lightbox/.test(c)) return false;
  const bare = c.replace(/:not\([^)]*\)/g, "");
  const classes = [...bare.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const tag = bare.match(/^[a-z][\w-]*/i)?.[0]?.toLowerCase();
  if (bare.includes("#")) return false;
  if (classes.length === 1 && classes[0] === "cm__lightbox")
    return !tag || tag === "dialog";
  return tag === "dialog" && classes.length === 0;
};
const specificity = (sel: string): [number, number, number] => {
  const scoped = !sel.includes(":global("); // Astro cid attribute
  const s = unwrapGlobal(sel);
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length
    + (scoped ? 1 : 0);
  const elements = (s.replace(/[#.:][\w-]+(\([^)]*\))?/g, " ")
    .match(/[a-z][\w-]*/gi) ?? []).length
    + (s.match(/::[\w-]+/g) ?? []).length;
  return [ids, classes, elements];
};
const winningDecl = (prop: string, w: number, h: number) => {
  const cands = layoutRules.flatMap((r) =>
    r.media.every((q) => mediaApplies(q, w, h))
      ? r.selectors.filter(targetsLightbox).flatMap((sel) =>
          r.decls.filter((d) => d.prop === prop)
            .map((d) => ({ ...d, sel, spec: specificity(sel),
              order: r.order, media: r.media })))
      : []);
  return cands.sort((a, b) =>
    Number(a.important) - Number(b.important)
    || a.spec[0] - b.spec[0] || a.spec[1] - b.spec[1]
    || a.spec[2] - b.spec[2] || a.order - b.order).at(-1);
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

describe("skool modal structure (Henry 2026-12-17)", () => {
  test("bigger full-height modal, full-width body, no empty right space", () => {
    // Henry 2026-12-17 evening: 1120px, viewport-tall column.
    expect(layout).toContain("width:min(1120px,100vw)");
    expect(layout).toContain("height:var(--vvh,100dvh)");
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
    expect(modalCss).toContain("position: static;");
    expect(modalCss).toContain("margin: auto -36px -40px");
    expect(modalCss).not.toContain("#comment-form{\n    position:fixed");
    expect(modalCss).not.toContain("position: sticky; bottom: 0; z-index: 5");
    expect(modalCss).not.toContain("padding-bottom:118px");
    // Form is the last element of the thread markup.
    expect(comment.indexOf('id="comment-form"')).toBeGreaterThan(
      comment.indexOf("data-more-comments"));
    // Reply brings the bottom input into view before focusing.
    expect(comment).toContain('form.scrollIntoView({ block: "end"');
  });
  test("mobile/tablet media plays in fullscreen lightbox stage", () => {
    expect(layout).toContain('matchMedia("(max-width: 1024px)")');
    expect(layout).toContain("cm-lightbox-media");
    // Geometry itself is cascade-checked in the M1.4 describe below
    // (winning rule per viewport), not by string presence here.
    // Closing the stage removes the player node (no background audio).
    expect(layout).toContain('lightbox?.addEventListener("close"');
    expect(layout).toContain("lightboxStage?.replaceChildren()");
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
  test("lightbox cascade: black stage + translate none WIN ≤1024", () => {
    // No rule anywhere may paint the stage with the page background
    // under !important — that exact rule shipped the white stage
    // while a black rule also existed in the file.
    const bgPaints = layoutRules.flatMap((r) =>
      r.selectors.filter(targetsLightbox).flatMap((sel) =>
        r.decls.filter((d) => d.prop === "background-color")
          .map((d) => ({ sel, ...d, media: r.media }))));
    expect(bgPaints.filter((d) =>
      d.important && d.value.includes("var(--color-bg"))).toEqual([]);
    // Winning declaration per viewport (phone, tablet, tablet
    // ceiling, short landscape): black, un-shifted, full-bleed.
    for (const [w, h] of [[390, 844], [768, 1024], [1024, 768], [844, 390]]) {
      const bg = winningDecl("background-color", w, h);
      expect(bg?.value, `bg @${w}x${h} via ${bg?.sel}`).toMatch(
        /^(#000|#000000|black|rgb\(0[\s,]+0[\s,]+0)/i);
      const tr = winningDecl("translate", w, h);
      expect(tr?.value, `translate @${w}x${h} via ${tr?.sel}`).toBe("none");
      expect(winningDecl("width", w, h)?.value).toBe("100dvw");
      expect(winningDecl("max-width", w, h)?.value).toBe("100dvw");
    }
    // The ≤1024 winner comes from the one owner block (below), and
    // desktop keeps the transparent dialog (no black box >1024).
    expect(winningDecl("background-color", 1280, 800)?.value)
      .toBe("transparent");
  });
  test("one lightbox responsive owner; allowlist only shrinks", () => {
    // Media blocks that style the lightbox itself: exactly the
    // ≤1024 stage owner plus the generic phone work-class geometry.
    // A third block (the old parallel lightbox layer) fails here.
    const owners = new Map<number, string>();
    for (const r of layoutRules)
      if (r.mediaBlock >= 0 && r.selectors.some(targetsLightbox))
        owners.set(r.mediaBlock, r.media.join(" and "));
    const queries = [...owners.values()]
      .map((q) => q.replace(/\s+/g, "")).sort();
    expect(queries).toEqual([
      "(max-width:1024px)",
      "(max-width:640px),(orientation:landscape)and(max-height:500px)",
    ]);
    // Stage paint/position (background, translate) is owned by the
    // ≤1024 block alone inside that range: the phone block may size
    // the work dialog but never repaint or re-shift the stage.
    const stageDecls = layoutRules.filter((r) => r.mediaBlock >= 0
      && r.selectors.some(targetsLightbox)
      && r.decls.some((d) => ["background-color", "translate"]
        .includes(d.prop) && !(d.prop === "translate"
          && r.selectors.every((s) => !s.includes("cm__lightbox")))));
    for (const r of stageDecls)
      expect(r.media.join(" ").replace(/\s+/g, ""))
        .toBe("(max-width:1024px)");
  });
  test("lightbox opens from modal body images, tap letterbox closes", () => {
    // Delegated document handler; body/comment images inside the
    // post modal are in the selector (they opened nothing before).
    const handler = layout.slice(
      layout.indexOf("// Image lightbox"),
      layout.indexOf('lightbox?.addEventListener("close"'));
    expect(handler).toContain('document.addEventListener("click"');
    expect(handler).toContain(".cm-postmodal-content .body img");
    expect(handler).toContain(".cm-postmodal-content .comment__body img");
    expect(handler).toContain("openLightboxImage(img.currentSrc || img.src");
    // Tap on dialog, stage letterbox or the image itself closes —
    // target===dialog alone trapped the reader (stage fills it).
    expect(handler).toContain(
      "t === lightbox || t === lightboxStage || t === lightboxImg");
  });
  test("lightbox player is full stage width on phone/tablet", () => {
    // Henry screenshot 2026-12-17 20:44: video ~77% wide. Root
    // cause: stage grid had no definite column, so the implicit
    // auto track sized to the player and its percentage width
    // collapsed to the iframe intrinsic ~300px. Guard the exact
    // geometry in the <=1024 owner: definite 1fr column, player
    // width:100% (full width portrait), height cap via max-width
    // (16/9 landscape) — never width:min(100%,...) again.
    const stage = layoutRules.filter((r) =>
      r.media.join(" ").replace(/\s+/g, "") === "(max-width:1024px)"
      && r.selectors.some((s) => s.trim() === "#cm-lightbox-media"));
    expect(stage).toHaveLength(1);
    const stageDecl = (p: string) =>
      stage[0].decls.find((d) => d.prop === p)?.value;
    expect(stageDecl("grid-template-columns")).toBe("minmax(0,1fr)");
    expect(stageDecl("width")).toBe("100%");
    const player = layoutRules.filter((r) =>
      r.media.join(" ").replace(/\s+/g, "") === "(max-width:1024px)"
      && r.selectors.some((s) => s.includes("#cm-lightbox-media iframe")));
    expect(player).toHaveLength(1);
    const playerDecl = (p: string) =>
      player[0].decls.find((d) => d.prop === p)?.value;
    expect(playerDecl("width")).toBe("100%");
    expect(playerDecl("max-width")).toContain("*16/9");
    expect(layout).not.toContain("width:min(100%,calc((var(--vvh");
  });
  test("hung request cannot lock buttons; toast never eats taps", () => {
    expect(memberApi).toContain("AbortSignal.timeout");
    expect(toast).toContain("pointer-events:none");
    expect(comment).toContain("finally { likeBtn.disabled = false; }");
  });
});
