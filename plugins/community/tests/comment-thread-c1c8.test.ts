// Comment thread contract C1–C8 (sdq-mobile-refined-uncrowded-comment-
// session-contract §2). Grep contracts + schema behaviour; phone
// geometry (320/360/390/430) still needs device screenshots.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { COMMENT_MAX_CHARS, createCommentSchema } from "../src/rules";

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
const maxPx = (needle: string, prop: string) => Math.max(0,
  ...declsFor(needle).filter((d) => d.prop === prop)
    .map((d) => Number(d.value.match(/([\d.]+)px/)?.[1] ?? NaN)));

describe("C1 hierarchy readable, indent bounded", () => {
  test("tokens: desktop indent 42, mobile 40, reply avatar 24, line", () => {
    expect(thread).toContain("--comment-indent: 42px");
    expect(thread).toContain("--comment-indent: 40px");
    expect(thread).toContain("--comment-line-offset: 24px");
    expect(thread).toContain("--comment-reply-avatar: 24px");
    expect(thread).toContain("margin: 10px 0 0 var(--comment-indent)");
    // Connector line owned by the root comment, starting under the
    // root avatar — the old .comment-replies line began below the
    // action row and read as disconnected (Henry phone screenshot).
    expect(thread).toContain(".comment:has(> .comment-replies)::before");
    expect(thread).toContain("top: calc(var(--comment-avatar) + 4px)");
    expect(thread).not.toContain(".comment-replies::before");
    // Post header: avatar left, name line + date/category line
    // right of it, never one inline span wrapping under the avatar.
    expect(postModal).toContain('class="author-lines"');
    expect(postModal).toContain('class="author-name"');
    expect(postModal).toContain('class="author-sub"');
    expect(postModal).toContain("flex-direction: column");
    expect(postModal).not.toContain(".meta--author{flex-wrap:wrap}");
    expect(thread).toContain("size={24}");
    expect(thread).toContain("opts.isReply ? 24 : 32");
    // Reply bubble subordinate to root bubble (Henry phone
    // screenshots 2026-12-17: identical bubbles erased hierarchy).
    expect(thread).toContain(".comment--reply .comment__bubble");
    expect(thread).toContain("currentColor 3%");
    expect(thread).not.toContain("--comment-indent: 20px");
    // The old mobile hierarchy erasure is gone for good.
    expect(thread).not.toContain("margin-left:-42px");
    expect(thread).not.toContain("margin-left: -42px");
  });
  test("still 2 levels: no depth column, no recursion", () => {
    expect(feed).not.toContain("depth");
    expect(thread).toContain('data-reply-level="reply"');
    expect(feed).toContain("parentId = parent.parent_id ?? parent.id");
  });
});

describe("C2 slim action row, rest in ⋯ menu", () => {
  test("only Like + Reply visible; Edit/Delete/Pin/Report/Hide in menu", () => {
    expect(thread).toContain('class="comment-menu"');
    expect(thread).toContain('aria-haspopup="menu"');
    for (const label of ['"Edit"', '"Delete"', '"Pin"', '"Report"', '"Hide (moderation)"'])
      expect(thread).toContain(label);
    expect(thread).toContain("data-menu-action={item.action}");
    // No pill chrome on actions anymore.
    expect(thread).not.toContain("border-radius:999px;background:color-mix(in srgb,currentColor 6%");
    expect(thread).toContain(".comment__action {");
    expect(thread).toContain("background: none;");
  });
  test("like count 0 hidden, aria-pressed from liked_by_me", () => {
    expect(thread).toContain("hidden={c.like_count === 0}");
    expect(thread).toContain("hidden={r.like_count === 0}");
    expect(thread).toContain('aria-pressed={c.liked_by_me === 1 ? "true" : "false"}');
    expect(feed).toContain("AS liked_by_me");
    expect(feed).toContain("lk.target_type = 'comment'");
  });
});

describe("C3 reply-to-reply with @mention + correct notification", () => {
  test("reply button on replies too, chip + cancel + Esc", () => {
    expect(thread).toContain('data-reply-to={r.id}');
    expect(thread).toContain("Replying to");
    expect(thread).toContain('id="reply-cancel"');
    expect(thread).toContain("pushEscape");
    expect(thread).toContain("insertMention");
  });
  test("schema carries reply_to_id; server verifies same thread", () => {
    const ok = createCommentSchema.parse({
      post_id: "p1", parent_id: "root1", reply_to_id: "reply1", body: "hi",
    });
    expect(ok.reply_to_id).toBe("reply1");
    expect(feed).toContain("reply_to_id?: string");
    expect(feed).toContain("input.parent_id !== parentId");
    expect(feed).toContain("replyToAuthorId = input.reply_to_id ? parent.author_id");
    expect(feed).toContain('"replied to your comment"');
    // Mention prefill must not double-notify the answered person.
    expect(feed).toContain("mid !== replyToAuthorId");
  });
  test("wysiwyg insertMention only into an empty editor", () => {
    expect(wysiwyg).toContain("insertMention(member: { id: string; name: string }): boolean");
    expect(wysiwyg).toContain("if (!member.id || !editor.isEmpty) return false;");
  });
});

describe("C4 composer roomy + aligned", () => {
  test("icon send 44, avatar 28, editor 48 exact, stretch row", () => {
    expect(thread).toContain('aria-label="Send comment"');
    expect(thread).toContain("grid-template-columns: 28px minmax(0, 1fr) 44px");
    expect(thread).toContain("align-items: stretch");
    expect(thread).toContain("--control-h: 48px");
    expect(thread).toContain("height: var(--control-h); min-height: var(--control-h)");
    expect(thread).toContain("min-height: var(--control-h); padding: 11px 14px; line-height: 1.5");
    expect(thread).toContain("width: 44px; height: 44px");
    expect(thread).not.toContain(">Comment</button>");
    // No hint line inside the comment composer alignment row.
    expect(thread).not.toContain("data-hint");
  });
});

describe("C5 collapse replies", () => {
  test(">4 replies show 3 + Show N more, aria-expanded, no content-visibility jump", () => {
    expect(thread).toContain("const COLLAPSE_OVER = 4");
    expect(thread).toContain("const COLLAPSE_SHOW = 3");
    expect(thread).toContain("hidden={collapsed && i >= COLLAPSE_SHOW}");
    expect(thread).toContain('aria-expanded="false"');
    expect(thread).toContain("more replies");
    expect(thread).not.toContain("content-visibility: auto"); // intrinsic-size estimate jumped scroll height on mobile
  });
});

describe("C6 pagination plumbing + honest total", () => {
  test("page size 20, totalComments from server, header shows total", () => {
    expect(feed).toContain("export const COMMENTS_PAGE = 20");
    expect(feed).toContain("totalComments");
    expect(postModal).toContain("totalComments={commentPage.totalComments}");
    expect(thread).toContain("data-total-comments={totalComments}");
    expect(thread).toContain("[data-comment-count]");
  });
  test("comments param forwarded index -> PostModal -> fragment", () => {
    expect(index).toContain('Astro.url.searchParams.get("comments")');
    expect(index).toContain("commentLimit={commentLimitParam}");
    expect(layout).toContain('for (const k of ["comment", "comments"])');
  });
  test("show more appends in-modal, dedupes, keeps scroll", () => {
    expect(thread).toContain("data-more-comments");
    expect(thread).toContain("loadMoreComments");
    expect(thread).toContain("partial=1&comments=${limit}");
    expect(thread).not.toContain("Show more comments</a>");
  });
});

describe("C7 state correct", () => {
  test("edit limit = create limit 5000", () => {
    expect(COMMENT_MAX_CHARS).toBe(5000);
    expect(feed).toContain("text.length > COMMENT_MAX_CHARS");
    expect(feed).not.toContain("text.length > 2000");
    expect(createCommentSchema.safeParse({
      post_id: "p", body: "x".repeat(5000),
    }).success).toBe(true);
    expect(createCommentSchema.safeParse({
      post_id: "p", body: "x".repeat(5001),
    }).success).toBe(false);
  });
  test("optimistic node from one shared builder, pin moves, delete placeholder", () => {
    expect(thread).toContain("buildCommentNode");
    expect(thread).toContain("list.insertBefore(li, list.firstElementChild)");
    expect(thread).toContain("This comment was deleted.");
    expect(thread).toContain("hasReplies");
  });
});

describe("C8 accessibility + typography", () => {
  test("list/article semantics, author-named labels, live region", () => {
    expect(thread).toContain('<ol class="comment-list">');
    expect(thread).toContain('aria-label={`Comment by ${nameOf(c)}`}');
    expect(thread).toContain("aria-label={`Reply to ${nameOf(r)}`}");
    expect(thread).toContain('aria-live="polite"');
    expect(thread).toContain("text-overflow: ellipsis");
    // Bubble media uses the full bubble width (Skool structure pass
    // 2026-12-17); the old 420px cap left empty space in the bubble.
    expect(thread).toContain("max-width: 100%");
    // Meta colour is a token, not opacity.
    expect(thread).toContain("color: var(--color-text-secondary)");
    expect(thread).not.toMatch(/\.comment__time \{[^}]*opacity/);
  });
  test("notification deep link ?comment=<id> end to end", () => {
    expect(feed).toContain("?comment=${id}");
    expect(feed).toContain("?comment=${targetId}");
    expect(index).toContain('Astro.url.searchParams.get("comment")');
    expect(postModal).toContain("highlightCommentId={commentId}");
    expect(thread).toContain("data-highlight-comment");
    expect(thread).toContain("highlightNode");
  });
});

describe("comment persistence (Better Auth member, 2026-12-17)", () => {
  test("posting gate governs posts only — untrusted member comments publish", () => {
    expect(feed).toContain('if (kind === "comment") return { status: "published", hold_reason: "" };');
  });
  test("held comment stays visible to its author, marked pending, never silently removed", () => {
    expect(thread).toContain('li.dataset.pending = "1"');
    expect(thread).toContain('"Waiting for approval"');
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
