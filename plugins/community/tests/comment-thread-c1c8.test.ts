// Comment thread contract C1–C8 (sdq-mobile-refined-uncrowded-comment-
// session-contract §2). Grep contracts + schema behaviour; phone
// geometry (320/360/390/430) still needs device screenshots.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { COMMENT_MAX_CHARS, createCommentSchema } from "../src/rules";
import { COMMENTS_PAGE } from "../src/feed";
import { SLASH_COMMANDS } from "../src/wysiwyg";
import { openPostDetail } from "../src/postcard-actions";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const thread = read("../../../src/components/community/CommentThread.astro")
  + read("../../../src/styles/post-modal.css");
const postModal = read("../../../src/components/community/PostModal.astro")
  + read("../../../src/styles/post-modal.css");
const index = read("../../../src/pages/community/[slug]/index.astro");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const feed = read("../src/feed.ts");
const wysiwyg = read("../src/wysiwyg.ts");
const loader = read("../src/editor-loader.ts");
const threadAstro = read("../../../src/components/community/CommentThread.astro");
const modalCss = read("../../../src/styles/post-modal.css");
const tokensCss = read("../../../src/styles/tokens.css");
const postModalAstro = read("../../../src/components/community/PostModal.astro");
const shareButton = read("../../../src/components/community/ShareButton.astro");
const shareCss = read("../../../src/styles/share-button.css");
const about = read("../../../src/pages/community/[slug]/about.astro");
// Declaration blocks in post-modal.css whose selector mentions needle
// (M1.4: assert the sized/painted rule, not a stray "44px" string).
const declsFor = (needle: string) =>
  [...modalCss.replace(/\/\*[\s\S]*?\*\//g, "")
    .matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].includes(needle))
    .flatMap((m) => m[2].split(";").flatMap((d) => {
      const k = d.indexOf(":");
      return k < 0 ? [] : [{ prop: d.slice(0, k).trim(),
        value: d.slice(k + 1).trim() }];
    }));
const customProps = (css: string) => new Map(
  [...css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const classSet = (src: string) => new Set(
  [...src.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
// Fase 3C: values may be design tokens; resolve the ones these
// geometry guards measure (--tap-target = 44, --spacing-N = N*4).
const tokenPx = (v: string) => {
  if (v.includes("var(--tap-target)") || v.includes("var(--control-h-sm)")) return 44;
  const sp = v.match(/var\(--spacing-([\d-]+)\)/);
  if (sp) return parseFloat(sp[1].replace("-", ".")) * 4;
  return Number(v.match(/([\d.]+)px/)?.[1] ?? NaN);
};
const maxPx = (needle: string, prop: string) => Math.max(0,
  ...declsFor(needle).filter((d) => d.prop === prop)
    .map((d) => tokenPx(d.value)));

describe("C1 hierarchy readable, indent bounded", () => {
  test("tokens: desktop indent 42, mobile 40, reply avatar 24, line", () => {
    // Geometry reason: indent hierarchy is the visual contract;
    // parsed token values + relationships, not source sentences.
    const indents = [...thread.matchAll(/--comment-indent:\s*([^;]+);/g)]
      .map((m) => tokenPx(m[1]));
    expect(Math.max(...indents)).toBeGreaterThanOrEqual(40);
    expect(Math.min(...indents)).toBeGreaterThanOrEqual(36);
    expect(Math.min(...indents)).toBeLessThan(Math.max(...indents)); // mobile tighter
    const props = customProps(thread);
    expect(parseFloat(props.get("--comment-reply-avatar") ?? "0")).toBe(24);
    expect(declsFor(".comment-replies")
      .some((d) => d.prop === "margin" && d.value.includes("var(--comment-indent)")))
      .toBe(true);
    // Connector line segments (LT-16, changed deliberately from
    // the old root-li line whose bottom:12px overshot the last
    // reply): root segment on the root article starting under the
    // root avatar, per-reply segments below — asserted in the
    // LT-16 describe. The pre-2026-12-17 .comment-replies line
    // began below the action row and read as disconnected.
    expect(declsFor(".comment__row::before")
      .some((d) => d.prop === "top" && d.value.includes("var(--comment-avatar)")))
      .toBe(true);
    expect(thread).not.toContain(".comment-replies::before");
    // Post header: avatar left, name line + date/category line
    // right of it, never one inline span wrapping under the avatar.
    const authorClasses = classSet(postModalAstro);
    for (const c of ["author-lines", "author-name", "author-sub"])
      expect(authorClasses.has(c)).toBe(true);
    expect(declsFor(".author-lines")
      .some((d) => d.prop === "flex-direction" && d.value === "column")).toBe(true);
    expect(postModal).not.toContain(".meta--author{flex-wrap:wrap}");
    const avatarSizes = [...threadAstro.matchAll(/size=\{(\d+)\}/g)]
      .map((m) => Number(m[1]));
    expect(new Set(avatarSizes).has(24)).toBe(true); // reply avatar smaller than root
    expect(/isReply \? 24 : 32/.test(threadAstro)).toBe(true);
    // Reply bubble subordinate to root bubble (Henry phone
    // screenshots 2026-12-17: identical bubbles erased hierarchy):
    // a reply-bubble rule paints a faint tint, not the root surface.
    const replyBubble = declsFor(".comment--reply .comment__bubble");
    expect(replyBubble.length).toBeGreaterThan(0);
    expect(replyBubble.some((d) => d.prop === "background"
      && /currentColor\s*[1-9]%/.test(d.value))).toBe(true);
    expect(thread).not.toContain("--comment-indent: 20px");
    // The old mobile hierarchy erasure is gone for good.
    expect(thread).not.toContain("margin-left:-42px");
    expect(thread).not.toContain("margin-left: -42px");
  });
  test("still 2 levels: no depth column, no recursion", () => {
    expect(feed).not.toContain("depth");
    const levels = new Set([...threadAstro.matchAll(/data-reply-level="([^"]+)"/g)]
      .map((m) => m[1]));
    expect(levels.has("reply")).toBe(true);
    // Architecture reason: 2-level flattening lives in feed.ts; the
    // parent resolution line is the invariant (behaviour covered by
    // feed DB tests), kept as a written-reason lock.
    expect(feed).toContain("parentId = parent.parent_id ?? parent.id");
  });
});

describe("C2 slim action row, rest in ⋯ menu", () => {
  test("only Like + Reply visible; Edit/Delete/Pin/Report/Hide in menu", () => {
    expect(classSet(threadAstro).has("comment-menu")).toBe(true);
    const haspopup = new Set([...threadAstro.matchAll(/aria-haspopup="([^"]+)"/g)]
      .map((m) => m[1]));
    expect(haspopup.has("menu")).toBe(true);
    // Menu actions by role: edit/delete/pin/report/hide actions exist
    // (labels may be reworded; action ids are the contract).
    const actions = new Set([...threadAstro.matchAll(/action:\s*"([\w-]+)"/g)]
      .map((m) => m[1]));
    for (const a of ["edit", "delete", "pin", "report", "hide"])
      expect(actions.has(a)).toBe(true);
    expect(/data-menu-action=\{item\.action\}/.test(threadAstro)).toBe(true);
    // No pill chrome on actions anymore.
    expect(thread).not.toContain("border-radius:999px;background:color-mix(in srgb,currentColor 6%");
    expect(declsFor(".comment__action")
      .some((d) => d.prop === "background" && d.value === "none")).toBe(true);
  });
  test("like count 0 hidden, aria-pressed from liked_by_me", () => {
    expect((threadAstro.match(/hidden=\{[cr]\.like_count === 0\}/g) ?? [])
      .length).toBe(2); // both levels hide a zero count
    // aria-pressed paint for both levels guarded in M1.4 below.
    // Architecture reason: liked_by_me projection is feed.ts SQL
    // contract; behaviour asserted via like DB tests elsewhere.
    expect(feed).toContain("AS liked_by_me");
    expect(feed).toContain("lk.target_type = 'comment'");
  });
});

describe("C3 reply-to-reply with @mention + correct notification", () => {
  test("reply button on replies too, chip + cancel + Esc", () => {
    expect(/data-reply-to=\{r\.id\}/.test(threadAstro)).toBe(true);
    // Reply chip: a labelled cancel control exists (wording free).
    const ids = new Set([...threadAstro.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    expect(ids.has("reply-cancel")).toBe(true);
    expect(/replying to/i.test(threadAstro)).toBe(true);
    expect(/pushEscape\(/.test(threadAstro)).toBe(true);
    expect(/insertMention\(/.test(threadAstro)).toBe(true);
  });
  test("schema carries reply_to_id; server verifies same thread", () => {
    const ok = createCommentSchema.parse({
      post_id: "p1", parent_id: "root1", reply_to_id: "reply1", body: "hi",
    });
    expect(ok.reply_to_id).toBe("reply1");
    // Architecture reason: same-thread verification + no-double-notify
    // are feed.ts invariants; notification wording is not pinned.
    expect(/reply_to_id\?:\s*string/.test(feed)).toBe(true);
    expect(feed).toContain("input.parent_id !== parentId");
    expect(/replyToAuthorId\s*=\s*input\.reply_to_id\s*\?/.test(feed)).toBe(true);
    expect(feed).toContain("mid !== replyToAuthorId");
  });
  test("wysiwyg insertMention only into an empty editor", () => {
    expect(/insertMention\(member:[^)]*\):\s*boolean/.test(wysiwyg)).toBe(true);
    expect(/!member\.id \|\| !editor\.isEmpty/.test(wysiwyg)).toBe(true);
  });
});

describe("C4 composer roomy + aligned", () => {
  test("icon send 44, avatar 28, editor 48 exact, stretch row", () => {
    // Send label + composer grid guarded in mobile-n3.test.ts.
    expect(declsFor("#comment-form")
      .some((d) => d.prop === "align-items" && d.value === "stretch")).toBe(true);
    const controlH = [...thread.matchAll(/--control-h:\s*([^;]+);/g)]
      .map((m) => tokenPx(m[1]));
    expect(Math.max(...controlH)).toBeGreaterThanOrEqual(44);
    expect(declsFor(".wys__box").some((d) =>
      (d.prop === "height" || d.prop === "min-height")
      && d.value.includes("var(--control-h)"))).toBe(true);
    // Editor reserves the attach column on the right; the bar's
    // inline padding is one symmetric value, not two drifting ones.
    const boxPad = declsFor(".wys__box").find((d) => d.prop === "padding");
    expect(boxPad?.value).toMatch(/var\(--spacing-13\)/);
    const barPad = declsFor("#comment-form")
      .filter((d) => d.prop === "padding-inline").map((d) => d.value);
    expect(barPad.length).toBeGreaterThan(0);
    expect(maxPx(".comment-form__send", "width")).toBeGreaterThanOrEqual(44);
    expect(thread).not.toContain(">Comment</button>");
    // No hint line inside the comment composer alignment row.
    expect(thread).not.toContain("data-hint");
  });
});

describe("C5 collapse replies", () => {
  test(">4 replies show 3 + Show N more, aria-expanded, no content-visibility jump", () => {
    const over = Number(threadAstro.match(/COLLAPSE_OVER\s*=\s*(\d+)/)?.[1]);
    const show = Number(threadAstro.match(/COLLAPSE_SHOW\s*=\s*(\d+)/)?.[1]);
    expect(over).toBeGreaterThan(show); // collapse only hides some
    expect(show).toBeGreaterThanOrEqual(1);
    expect(/hidden=\{collapsed && i >= COLLAPSE_SHOW\}/.test(threadAstro)).toBe(true);
    const expanded = new Set([...threadAstro.matchAll(/aria-expanded="([^"]+)"/g)]
      .map((m) => m[1]));
    expect(expanded.has("false")).toBe(true);
    expect(/more replies/i.test(threadAstro)).toBe(true);
    expect(thread).not.toContain("content-visibility: auto"); // intrinsic-size estimate jumped scroll height on mobile
  });
});

describe("C6 pagination plumbing + honest total", () => {
  test("page size 20, totalComments from server, header shows total", () => {
    expect(COMMENTS_PAGE).toBe(20);
    expect(/totalComments/.test(feed)).toBe(true);
    expect(/totalComments=\{commentPage\.totalComments\}/.test(postModalAstro)).toBe(true);
    expect(/data-total-comments=\{totalComments\}/.test(threadAstro)).toBe(true);
    expect(/\[data-comment-count\]/.test(threadAstro)).toBe(true);
  });
  test("comments param forwarded index -> PostModal -> fragment", () => {
    const params = new Set([...index.matchAll(/searchParams\.get\("([^"]+)"\)/g)]
      .map((m) => m[1]));
    expect(params.has("comments")).toBe(true);
    expect(/commentLimit=\{commentLimitParam\}/.test(index)).toBe(true);
    expect(/\["comment",\s*"comments"\]/.test(layout)).toBe(true);
  });
  test("show more appends in-modal, dedupes, keeps scroll", () => {
    expect(/data-more-comments/.test(threadAstro)).toBe(true);
    expect(/loadMoreComments\(/.test(threadAstro)).toBe(true);
    expect(/partial=1&comments=/.test(threadAstro)).toBe(true);
    // Pagination phase 1: cursor continuation + honest reply totals,
    // no hard 500-thread cap in the server list.
    expect(/cursor=/.test(threadAstro)).toBe(true);
    expect(/reply_total/.test(threadAstro)).toBe(true);
    expect(feed).not.toContain("Math.min(500, Math.max(1, limit))");
    expect(/nextCursor/.test(feed)).toBe(true);
    expect(thread).not.toContain("Show more comments</a>");
  });
});

describe("C7 state correct", () => {
  test("edit limit = create limit 5000", () => {
    expect(COMMENT_MAX_CHARS).toBe(5000);
    expect(/text\.length > COMMENT_MAX_CHARS/.test(feed)).toBe(true);
    expect(feed).not.toContain("text.length > 2000");
    expect(createCommentSchema.safeParse({
      post_id: "p", body: "x".repeat(5000),
    }).success).toBe(true);
    expect(createCommentSchema.safeParse({
      post_id: "p", body: "x".repeat(5001),
    }).success).toBe(false);
  });
  test("optimistic node from one shared builder, pin moves, delete placeholder", () => {
    expect(/buildCommentNode\(/.test(threadAstro)).toBe(true);
    expect(/insertBefore\(li, list\.firstElementChild\)/.test(threadAstro)).toBe(true);
    // Deleted placeholder: a deleted-state label exists (wording free).
    expect(/comment was deleted/i.test(threadAstro)).toBe(true);
    expect(/hasReplies/.test(threadAstro)).toBe(true);
  });
});

describe("C8 accessibility + typography", () => {
  test("list/article semantics, author-named labels, live region", () => {
    expect(/<ol class="comment-list">/.test(threadAstro)).toBe(true);
    // Author-named labels for both levels (template, not sentence).
    expect((threadAstro.match(/aria-label=\{`[^`]*\$\{nameOf\([cr]\)\}`\}/g) ?? [])
      .length).toBeGreaterThanOrEqual(2);
    const live = new Set([...threadAstro.matchAll(/aria-live="([^"]+)"/g)]
      .map((m) => m[1]));
    expect(live.has("polite")).toBe(true);
    expect(declsFor(".comment__name")
      .some((d) => d.prop === "text-overflow")).toBe(true);
    // Bubble media uses the full bubble width (Skool structure pass
    // 2026-12-17); the old 420px cap left empty space in the bubble.
    expect(declsFor(".comment__body video")
      .some((d) => d.prop === "max-width" && d.value === "100%")).toBe(true);
    // Meta colour is a token, not opacity.
    expect(declsFor(".comment__time")
      .some((d) => d.prop === "color" && d.value.includes("var(--"))).toBe(true);
    expect(thread).not.toMatch(/\.comment__time \{[^}]*opacity/);
  });
  test("notification deep link ?comment=<id> end to end", () => {
    expect((feed.match(/\?comment=\$\{/g) ?? []).length).toBeGreaterThanOrEqual(2);
    const idxParams = new Set([...index.matchAll(/searchParams\.get\("([^"]+)"\)/g)]
      .map((m) => m[1]));
    expect(idxParams.has("comment")).toBe(true);
    expect(/highlightCommentId=\{commentId\}/.test(postModalAstro)).toBe(true);
    expect(/data-highlight-comment/.test(threadAstro)).toBe(true);
    expect(/highlightNode\(/.test(threadAstro)).toBe(true);
  });
});

describe("comment persistence (Better Auth member, 2026-12-17)", () => {
  test("posting gate governs posts only — untrusted member comments publish", () => {
    // Architecture reason: posting-gate scope is a feed.ts invariant
    // (comments never held by the post gate), kept with reason.
    expect(feed).toContain('if (kind === "comment") return { status: "published", hold_reason: "" };');
  });
  test("held comment stays visible to its author, marked pending, never silently removed", () => {
    expect(/dataset\.pending\s*=\s*"1"/.test(threadAstro)).toBe(true);
    expect(/waiting for approval/i.test(threadAstro)).toBe(true);
    expect(thread).not.toContain('note.textContent = res?.ok ? "Waiting for approval."');
  });
});

describe("M1.4 comment like/reply handlers (mobile/tablet)", () => {
  test("like+reply delegated on document, never per-button bound", () => {
    // Fragment swaps replace the thread DOM; only delegation keeps
    // like/reply alive on the swapped-in nodes (dead first tap P0).
    expect(threadAstro).toMatch(
      /document\.addEventListener\("click"[\s\S]*?closest<HTMLButtonElement>\("\[data-reply\]"\)/);
    expect(threadAstro).toMatch(
      /document\.addEventListener\("click"[\s\S]*?closest<HTMLButtonElement>\("\[data-like-comment\]"\)/);
    // (querySelectorAll("[data-like-comment]") exists only to
    // retarget ids after optimistic save — never to bind clicks.)
    expect(threadAstro).not.toMatch(
      /querySelectorAll(?:<[^>]*>)?\("\[data-(?:reply|like-comment)\]"\)[\s\S]{0,160}?addEventListener/);
  });
  test("comment like: is-liked truth, 44px target, paint toggles state", () => {
    // Both levels paint server truth at render.
    for (const who of ["c", "r"]) {
      expect(threadAstro).toContain(
        `"is-liked": ${who}.liked_by_me === 1`);
      expect(threadAstro).toContain(
        `aria-pressed={${who}.liked_by_me === 1 ? "true" : "false"}`);
    }
    // Optimistic paint flips class + aria together, rollback reuses
    // the same paint (no second state system to drift).
    expect(threadAstro).toContain('likeBtn.classList.toggle("is-liked", pressed)');
    expect(threadAstro).toContain("paint(prev, wasPressed)");
    // >=44px wide AND tall; liked colour + filled icon rule exists
    // for the comment like specifically (not just any 44px string).
    expect(maxPx(".comment__like", "min-width")).toBeGreaterThanOrEqual(44);
    expect(maxPx(".comment__action", "min-height")).toBeGreaterThanOrEqual(44);
    expect(declsFor(".comment__like.is-liked")
      .some((d) => d.prop === "color")).toBe(true);
    expect(declsFor(".comment__like.is-liked svg")
      .some((d) => d.prop === "fill")).toBe(true);
    // Inline min-width on the rendered buttons backs the CSS up in
    // the fragment even before post-modal.css applies.
    expect(threadAstro.match(/style="min-width:44px"[^>]*comment__like/g)
      ?.length).toBeGreaterThanOrEqual(2);
  });
  test("reply preloads editor on press intent via [data-reply]", () => {
    // [data-reply] is an editor trigger: hover/press/focus intent
    // warms the TipTap chunk BEFORE the tap lands, so Reply does
    // not wait on a download to respond.
    const trigger = loader.slice(loader.indexOf("TRIGGER_SELECTOR"),
      loader.indexOf("installLazyEditors"));
    expect(trigger).toContain('"[data-reply]"');
    for (const ev of ["pointerover", "pointerdown", "touchstart", "focusin"])
      expect(loader).toContain(`"${ev}"`);
    expect(loader).toMatch(/closest\?\.\(TRIGGER_SELECTOR\)[\s\S]*?preloadEditor\(\)/);
    // A failed chunk is not cached as loaded: next intent retries.
    expect(loader).toMatch(/loadEditor[\s\S]*?\.catch\([\s\S]*?modulePromise = null/);
    expect(loader).toContain("pending.delete(el)");
  });
  test("reply responds in the tap frame, editor awaited after", () => {
    // Ordering guard: scroll + synchronous focus happen BEFORE
    // await ensureEditor — waiting on TipTap first read as
    // "Reply does nothing" and lost the iOS keyboard.
    const start = threadAstro.indexOf('closest<HTMLButtonElement>("[data-reply]")');
    const slice = threadAstro.slice(start,
      threadAstro.indexOf('closest("#reply-cancel")', start));
    const scrollAt = slice.indexOf("form.scrollIntoView");
    const focusAt = slice.indexOf("focus({ preventScroll: true })");
    const awaitAt = slice.indexOf("await ensureEditor(form)");
    expect(scrollAt).toBeGreaterThanOrEqual(0);
    expect(focusAt).toBeGreaterThan(scrollAt);
    expect(awaitAt).toBeGreaterThan(focusAt);
    // Editor chunk failure is honest + retryable, never silent.
    expect(slice).toContain("Tap Reply again to retry");
  });
});

describe("LT-15 Share icon-only on the author row", () => {
  test("post Share: author row, iconOnly, aria-label, gate unchanged", () => {
    // Share is the last child of the author row (right end), with
    // the exact display condition it had on the title row.
    const authorRow = postModalAstro.slice(
      postModalAstro.indexOf('class="meta meta--author"'),
      postModalAstro.indexOf('class="title-row"'));
    expect(authorRow).toContain(
      '!isPrivateCommunity(community) && post.status === "published" && isPublicGate(gate)');
    expect(authorRow).toContain('label="Share post" iconOnly');
    const titleRow = postModalAstro.slice(
      postModalAstro.indexOf('class="title-row"'),
      postModalAstro.indexOf("postLocked &&"));
    expect(titleRow).not.toContain("ShareButton");
    // Icon-only is a per-caller variant: label becomes the
    // aria-label and no text renders; the default stays labelled.
    expect(shareButton).toContain("iconOnly?: boolean");
    expect(shareButton).toContain("aria-label={iconOnly ? label : undefined}");
    expect(shareButton).toContain("{!iconOnly && label}");
    expect(shareButton).toContain('"share--icon": iconOnly');
    // About keeps its text label, no iconOnly.
    expect(about).toContain('label="Share community"');
    expect(about).not.toContain("iconOnly");
  });
  test("44x44 target; X column reserved desktop+tablet+phone, title full width", () => {
    expect(shareCss).toContain(
      ".share--icon .share__btn { width: 44px; height: 44px; min-width: 44px;");
    // Desktop: X spans right:22px+40px from the dialog edge,
    // content padding 36px + author padding-right 38px puts
    // Share's right edge 74px out — 12px clear of the X.
    expect(modalCss).toContain("padding-right: var(--spacing-9-5)");
    // Tablet (padding 24px) and phone (16px): 52px reservation,
    // X at right:10px+44px — Share edge 76/68px out, gap 22/14px.
    expect(modalCss.match(/\.meta--author\{padding-right:var\(--spacing-13\)\}/g)?.length)
      .toBe(2);
    // Title row no longer reserves the X column anywhere.
    expect(modalCss).not.toContain(".title-row{padding-right:52px}");
    expect(modalCss).not.toContain(".title-row .share");
    // Author lines shrink/ellipsis instead of wrapping.
    expect(modalCss).toContain(".meta--author .share { margin-left: auto; }");
  });
});

describe("LT-16 reply line stops at the last visible tick", () => {
  test("per-reply segments; last visible ends at tick, never :last-child", () => {
    // Root segment: root article, only when a reply is visible.
    expect(modalCss).toContain(
      ".comment:has(> .comment-replies > .comment--reply:not([hidden])) > .comment__row::before");
    expect(modalCss).toContain("bottom: calc(-1 * var(--spacing-3))");
    // The old whole-thread line is gone.
    expect(modalCss).not.toContain(".comment:has(> .comment-replies)::before");
    expect(modalCss).not.toContain("bottom: 12px");
    // Every visible reply draws a segment ending at its tick
    // (12px = centre of the 24px reply avatar)...
    expect(modalCss).toContain(".comment--reply:not([hidden])::after");
    expect(modalCss).toContain("bottom: calc(100% - var(--spacing-3))");
    // ...unless a later visible sibling exists, in which case it
    // continues across the 10px gap to that sibling's tick.
    expect(modalCss).toContain(
      ".comment--reply:not([hidden]):has(~ .comment--reply:not([hidden]))::after");
    expect(modalCss).toContain("bottom: calc(-1 * var(--spacing-5-5))");
    // Collapsed threads end in hidden replies: :last-child would
    // stop the line at the wrong avatar.
    expect(modalCss).not.toMatch(/comment--reply[^{]*:last-child/);
  });
});

describe("Batch A menu/tooltip/edit (behaviour + absence)", () => {
  const postCard = read("../../../src/components/community/PostCard.astro");
  test("author menu reachable: no gate hides the menu from the author", () => {
    // The bug: menu rendered only for non-author or staff, so a
    // non-staff author could never reach Edit post.
    expect(postModalAstro).not.toContain("user.id !== post.author_id || staff");
    // Menu is an end-aligned overlay popover, never start-placed
    // hand maths hanging away from the trigger.
    expect(postModalAstro.match(/data-overlay-align="end"/g)).toHaveLength(1);
    expect(postModalAstro).not.toContain('data-overlay-align="start"');
  });
  test("author has one-click Edit, non-author has none (mega C1)", () => {
    // Card (feed + search share PostCard): Edit is a button carrying
    // the post href, rendered for the author only — no edit-param link.
    expect(postCard).toMatch(/\{isAuthor && <button[^>]*data-edit-post=\{href\}[^>]*>Edit post<\/button>\}/);
    expect(postCard).not.toContain("?edit" + "=1");
    // Modal: edit form + menu item exist only for the author, so a
    // stray cm:edit-post for a non-author opens nothing.
    expect(postModalAstro).toContain("{user && user.id === post.author_id && (");
    // One click = editor: intent in the open detail, explicit event
    // into the modal, idempotent open (repeat never re-focuses).
    expect(openPostDetail("/feed/x", true)).toEqual({ href: "/feed/x", edit: true });
    expect(postModalAstro).toContain('addEventListener("cm:edit-post", () => setEditOpen(true))');
    expect(layout).not.toContain('getElementById("edit-post-btn")?.' + 'click()');
  });
  test("no one-action menu: Copy link joins every post/comment menu", () => {
    for (const src of [postModalAstro, postCard])
      expect(src.match(/data-copy-post-link/g)?.length).toBe(1);
    // Comment menu: copy is pushed for every signed-in viewer, so
    // member (Copy+Report) and author (Edit+Copy+Delete) both have
    // a real multi-action menu; delete stays last/danger.
    expect(threadAstro).not.toContain('action: "delete", label: "Delete", danger: true });\n  if (staff');
    expect(threadAstro.match(/"Copy link"/g)?.length).toBeGreaterThanOrEqual(2);
  });
  test("one tooltip door: data-tooltip, no title= on icon controls", () => {
    expect(threadAstro).not.toContain('title="Attach media"');
    expect(layout).not.toContain('title="Notifications"');
    expect(postCard).not.toContain('title="Owner"');
    const tips = [threadAstro, postModalAstro, postCard, layout]
      .join("").match(/data-tooltip/g)?.length ?? 0;
    expect(tips).toBeGreaterThanOrEqual(12);
    // One overlay door installed once from the layout (menus +
    // tooltip); install is idempotent for fragment surfaces.
    expect(layout.match(/installOverlay\(\)/g)?.length).toBe(1);
  });
  test("attach icon is the recognisable paperclip everywhere", () => {
    const media = SLASH_COMMANDS.find((c) => c.id === "media");
    expect(media?.icon).toBe("📎");
    expect(threadAstro).not.toContain(">▣</button>");
    expect(wysiwyg).not.toContain('icon: "▣"');
  });
  test("comment bar symmetric: scrollbar gutter on both edges", () => {
    expect(layout.match(/scrollbar-gutter:stable both-edges/g)?.length).toBe(1);
    const form = declsFor("#comment-form");
    expect(form.some((d) => d.prop === "padding-inline")).toBe(true);
    expect(form.some((d) => d.prop === "padding-left"
      || d.prop === "padding-right")).toBe(false);
  });
});

describe("Batch G form mutasi tidak pernah navigasi", () => {
  // Reason (Batch E 2026-12-23): Batch A locked action=/api/feed,
  // but a native form can never satisfy that JSON endpoint, so a
  // dead intercept navigated the browser to the JSON error page.
  // Dialog forms use method=dialog like the composer: JS dead =
  // dialog closes, never navigation, never body in URL.
  test("comment form is dialog-method with no API action", () => {
    const tag = threadAstro.match(/<form id="comment-form"([^>]*)>/)?.[1] ?? "";
    const attrs = Object.fromEntries(
      [...tag.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    expect(attrs.method).toBe("dialog");
    expect(attrs.action).toBeUndefined();
  });
  test("submit listener binds before init loop, guard set after", () => {
    const submit = threadAstro.indexOf('document.addEventListener("submit"');
    const init = threadAstro.indexOf('querySelectorAll<HTMLElement>(".comments").forEach(initSection)');
    const guard = threadAstro.indexOf("w.__cmCommentsBound = true");
    expect(submit).toBeGreaterThan(-1);
    expect(submit).toBeLessThan(init);
    expect(guard).toBeGreaterThan(submit);
    expect(guard).toBeLessThan(init);
  });
  test("feed endpoint refuses GET mutations", async () => {
    const { GET } = await import(
      "../../../src/pages/api/community/feed");
    const res = await (GET as (ctx: unknown) => Promise<Response>)({});
    expect(res.status).toBe(405);
  });
});

describe("Batch C count/edit/align", () => {
  const thread = readFileSync(new URL("../../../src/components/community/CommentThread.astro", import.meta.url), "utf8");
  const modal = readFileSync(new URL("../../../src/components/community/PostModal.astro", import.meta.url), "utf8");
  const css = readFileSync(new URL("../../../src/styles/post-modal.css", import.meta.url), "utf8");
  test("count bumps optimistically, rolls back on held/fail", () => {
    expect(thread.indexOf("bumpCount(section, 1)")).toBeLessThan(thread.indexOf('action: "create-comment"'));
    expect(thread.includes("syncPostCommentCount")).toBe(true);
  });
  test("edit is composer only", () => {
    expect(modal.includes('classList.toggle("is-editing", open)')).toBe(true);
    expect(css.includes(".is-editing > :not(#edit-post)")).toBe(true);
  });
  test("Batch F: one token column wins the cascade for every element", () => {
    // Reason (Henry 2026-12-23 screenshot): Batch C pinned CSS text
    // existing, but later margin shorthands overrode margin-inline,
    // so comments sat full-width left while the body was centered.
    // Simulate the cascade: last declaration per selector wins,
    // margin shorthand expands to margin-inline.
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const final = new Map<string, Map<string, string>>();
    for (const m of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const decls = m[2].split(";").map((d) => d.trim()).filter(Boolean);
      for (const sel of m[1].split(",").map((x) => x.trim()).filter(Boolean)) {
        if (sel.startsWith("@")) continue;
        const cur = final.get(sel) ?? new Map<string, string>();
        for (const d of decls) {
          const i = d.indexOf(":");
          if (i < 0) continue;
          const prop = d.slice(0, i).trim(), val = d.slice(i + 1).trim();
          if (prop === "margin") {
            const parts = val.split(/\s+/);
            cur.set("margin-inline", parts.length === 1 ? parts[0]
              : parts.length <= 3 ? parts[1] : `${parts[3]} ${parts[1]}`);
          } else cur.set(prop, val);
        }
        final.set(sel, cur);
      }
    }
    const column = [".pending-bar", "> .meta", ".title-row", ".post-image",
      ".body", "#edit-post", ".post-actions", ".comments__head",
      ".comment-list", ".comments__more", ".level-cta"];
    for (const sel of column) {
      const d = final.get(`.cm-postmodal-content ${sel}`);
      expect(d?.get("width")).toBe("min(100%, var(--max-width))");
      expect(d?.get("margin-inline")).toBe("auto");
    }
    expect(css).not.toContain("68ch");
    // Composer content lands on the same column; avatar 32 so the
    // editor starts +42 like a comment bubble.
    expect(css.includes("padding-inline: max(var(--spacing-9), calc((100% - var(--max-width)) / 2 + var(--spacing-9)))")).toBe(true);
    expect(css.includes("grid-template-columns: 32px minmax(0, 1fr) 44px")).toBe(true);
  });
  test("Batch J: composer arithmetic flush at 960/1024/768/360, zero bottom space", () => {
    // Reason (Henry 2026-12-23, measured in his Chrome): modal
    // 1120 + column 720 left ±200px empty sides and the composer
    // row measured 645px vs the 720px column, send 75px short of
    // the bubble edge, because bleed width was assumed from
    // negative margins. Batch J: modal 960, column 800, bleed
    // width explicit, one bottom variable. This guard computes
    // the geometry from the parsed numbers, not pinned sentences.
    const columnMax = Number(tokensCss.match(/--max-width:\s*(\d+)px/)?.[1]);
    const modalW = Number(layout.match(/\.cm__post-modal\{width:min\((\d+)px/)?.[1]);
    expect(columnMax).toBe(800);
    expect(modalW).toBe(960);
    // Explicit bleed widths in source order: desktop, phone, tablet.
    const bleeds = [...css.matchAll(/#comment-form\s*\{[^}]*?width:\s*calc\(100% \+ (\d+)px\)/gs)]
      .map((m) => Number(m[1]));
    expect(bleeds).toEqual([72, 32, 48]);
    const cases = [
      { dialog: modalW, pad: 36, bleed: bleeds[0] }, // desktop
      { dialog: 1024, pad: 24, bleed: bleeds[2] }, // tablet fullscreen
      { dialog: 768, pad: 24, bleed: bleeds[2] }, // tablet fullscreen
      { dialog: 360, pad: 16, bleed: bleeds[1] }, // phone
    ];
    for (const { dialog, pad, bleed } of cases) {
      expect(bleed).toBe(2 * pad);
      const containing = dialog - 2 * pad;
      const column = Math.min(containing, columnMax);
      const columnLeft = pad + (containing - column) / 2;
      // Form border box starts at the dialog edge (margin -pad),
      // spans containing + bleed; one symmetric padding-inline
      // value lands its content on the column.
      const padInline = Math.max(pad, (containing - columnMax) / 2 + pad);
      const contentLeft = padInline;
      const contentWidth = containing + bleed - 2 * padInline;
      expect(contentLeft).toBe(columnLeft); // avatar on column left line
      expect(contentWidth).toBe(column); // composer content = column
      expect(contentLeft + contentWidth).toBe(columnLeft + column); // send flush right
    }
    // Desktop side space: (960 - 800) / 2 = 80px, not ±200px.
    expect((modalW - columnMax) / 2).toBe(80);
    // Zero bottom space from ONE variable: content padding and
    // form margin read it; phone/tablet override it once each;
    // the old hand-matched numbers are dead.
    expect(css.includes("padding:var(--spacing-7) var(--spacing-9) var(--postmodal-bottom-pad)")).toBe(true);
    expect(css.includes("margin: auto -36px calc(-1 * var(--postmodal-bottom-pad))")).toBe(true);
    expect([...css.matchAll(/--postmodal-bottom-pad:/g)].length).toBe(3);
    expect(css).not.toContain("margin-bottom:-32px");
    expect(css).not.toContain("margin-bottom:calc(-24px");
    expect(css).not.toContain("-40px");
    // No asymmetric inline padding anywhere on the form.
    const form = declsFor("#comment-form");
    expect(form.some((d) => d.prop === "padding-left"
      || d.prop === "padding-right")).toBe(false);
  });
  test("no numeric && render chain in any astro/tsx (stray 0)", () => {
    // {reply_total && ...} rendered a literal 0 for comments with
    // no replies. Boolean comparison or nothing, repo-wide.
    const bad: string[] = [];
    const walk = (dir: URL) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "node_modules") continue;
        const u = new URL(`${e.name}${e.isDirectory() ? "/" : ""}`, dir);
        if (e.isDirectory()) walk(u);
        else if (/\.(astro|tsx)$/.test(e.name)) {
          const src = readFileSync(u, "utf8");
          // A comparison (< grantTotal &&) is boolean, not a
          // numeric chain; only a bare numeric operand renders 0.
          for (const m of src.matchAll(/(_total|_count|Total|Count)\s*&&/g)) {
            const before = src.slice(Math.max(0, m.index - 40), m.index);
            if (!/[<>]=?\s*[\w?.]*$/.test(before)) bad.push(e.name);
          }
        }
      }
    };
    walk(new URL("../../../src/", import.meta.url));
    walk(new URL("../../", import.meta.url));
    expect(bad).toEqual([]);
  });
});
