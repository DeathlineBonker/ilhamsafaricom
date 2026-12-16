// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createPostSchema } from "../src/rules";
import { popMaxHeight, popPlacement } from "../src/wysiwyg";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("tahap2 feed composer modal 1:1 Skool", () => {
  test("modal composer: Title field, media row, category required, no Audience/banner", () => {
    const feed = src("src/pages/community/[slug]/index.astro");
    expect(feed).toContain('id="composer-dialog"');
    expect(feed).toContain('name="title" required');
    expect(feed).toContain('data-media="image"');
    expect(feed).toContain('data-media="youtube"');
    expect(feed).toContain("Select a category");
    expect(feed).not.toContain("Audience");
    expect(feed).not.toContain("Welcome in!");
    expect(feed).not.toContain("first line is the title");
    expect(feed).not.toContain("data-title-first");
  });
  test("create-post schema: category required, per-post audience gone", () => {
    expect(createPostSchema.safeParse({ title: "Hi", body: "" }).success).toBe(false);
    const ok = createPostSchema.parse({ title: "Hi", body: "", category_slug: "wins", gate_tier: "vip" } as never);
    expect(ok.category_slug).toBe("wins");
    expect("gate_tier" in ok).toBe(false);
  });
  test("pin max 3, sort labels clear, pager human", () => {
    expect(src("plugins/community/src/feed.ts")).toContain("You can pin up to 3 posts");
    const feed = src("src/pages/community/[slug]/index.astro");
    expect(feed).toContain("Default · pinned first");
    expect(feed).toContain("Top · most liked");
    expect(feed).toContain("Showing {rangeFrom}");
  });
  test("visitor gets no post menu/report or author dialog", () => {
    expect(src("src/components/community/PostCard.astro")).toContain("{viewerId && (");
    expect(src("src/pages/community/[slug]/index.astro")).toContain("{user && authors.map");
  });
});

describe("tahap2 E2E feedback fixes", () => {
  test("held post confirms with a toast after the dialog closes", () => {
    const feed = src("src/pages/community/[slug]/index.astro");
    expect(feed).toContain('actionFeedback(res, "Post submitted — waiting for moderator approval.")');
    // The old path set a note inside the closing dialog: invisible.
    expect(feed).not.toContain('note.textContent = res.ok ? "Waiting for approval."');
  });
  test("comment reply state is cleared, and hidden actually hides", () => {
    const thread = src("src/components/community/CommentThread.astro");
    expect(thread).toContain(".replying[hidden]{display:none}");
    // Published, held, and cancel all go through clearReply.
    expect(thread.match(/clearReply\(\)/g)?.length).toBeGreaterThanOrEqual(2);
    expect(thread).toContain('addEventListener("click", clearReply)');
    expect(thread).toContain('replying__name") as HTMLElement).textContent = ""');
  });
  test("media insert popup prefers below, never over the Title", () => {
    // Title above the editor (~130px) and room below: insert goes below
    // even though it would also fit above.
    expect(popPlacement(130, 300, 66, true)).toBe("below");
    expect(popPlacement(130, 300, 66, false)).toBe("above");
    // No room below at all: fall back above instead of leaving viewport.
    expect(popPlacement(400, 40, 66, true)).toBe("above");
    const wys = src("plugins/community/src/wysiwyg.ts");
    expect(wys).toContain("placePop(true)");
    expect(wys).toContain('root.closest("dialog")');
  });
  test("media panel tracks dialog scroll, never flips over the Title", () => {
    // Edge case: editor near the dialog bottom, plenty of room above.
    // Soft preference falls back above (no Title surface); hard
    // neverAbove (dialog / Title-above form) stays below at any
    // scroll position, even with zero room below.
    expect(popPlacement(400, 40, 66, true, 6, true)).toBe("below");
    expect(popPlacement(400, 0, 66, true, 6, true)).toBe("below");
    expect(popPlacement(400, -80, 66, false, 6, true)).toBe("below");
    // Height cap has no 120px floor pushing past the dialog edge.
    expect(popMaxHeight(500)).toBe(320);
    expect(popMaxHeight(100)).toBe(100);
    expect(popMaxHeight(10)).toBe(44);
    expect(popMaxHeight(-50)).toBe(44);
    const wys = src("plugins/community/src/wysiwyg.ts");
    // Scroll/resize re-placement reuses the remembered intent
    // (placePop() with no argument), it does not re-decide.
    expect(wys).toContain("let popPreferBelow = false");
    expect(wys).toContain('document.addEventListener("scroll", () => placePop()');
    expect(wys).toContain('window.addEventListener("resize", () => placePop())');
    // Title-above detection covers edit-post, not only the dialog.
    expect(wys).toContain(`input[name="title"]`);
    expect(wys).toContain("hasTitleAbove()");
    // Opening reveals the panel by scrolling the dialog, not flipping.
    expect(wys).toContain("revealPopInDialog()");
    expect(wys).toContain("dialog.scrollTop += excess");
  });
  test("report dialog is centered in the viewport", () => {
    const actions = src("plugins/community/src/postcard-actions.ts");
    expect(actions).toContain("position:fixed;inset:0;margin:auto;height:fit-content");
  });
});
