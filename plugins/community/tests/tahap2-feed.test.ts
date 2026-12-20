// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createPostSchema } from "../src/rules";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("tahap2 feed composer modal 1:1 Skool", () => {
  test("modal composer: Title field, no media buttons, category required, no Audience/banner", () => {
    const feed = src("src/pages/community/[slug]/index.astro");
    expect(feed).toContain('id="composer-dialog"');
    expect(feed).toContain('name="title" required');
    // Editor refine R2 (ED-02): the 4 media buttons are gone; "/" is
    // the insert door, with one "+" button inside the editor.
    expect(feed).not.toContain("data-media=");
    // Placeholder contract: present and non-empty; the "/" insert door
    // and its hint live in the editor, not in the placeholder text.
    const placeholder = feed.match(/data-placeholder="([^"]+)"/)?.[1] ?? "";
    expect(placeholder.length).toBeGreaterThan(0);
    // No duplicate footer Attach/Video buttons either: "/" inside
    // the editor is the one insert door (hint asserted below).
    expect(/composer-(attach|video|file)/.test(feed)).toBe(false);
    expect(src("plugins/community/src/wysiwyg.ts")).toContain("/ media");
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
  test("pin max 3, sort options ordered, Load more cursor (pagination phase 2)", () => {
    expect(src("plugins/community/src/feed.ts")).toContain("You can pin up to 3 posts");
    const feed = src("src/pages/community/[slug]/index.astro");
    // Sort behaviour: three options in order, each marking itself
    // active when chosen — labels are free to change.
    const sorts = [...feed.matchAll(/feedHref\(\{ sort: "(\w+)" \}\)[^>]*"is-active": sort === "(\w+)"/g)]
      .map((m) => [m[1], m[2]]);
    expect(sorts).toEqual([["default", "default"], ["new", "new"], ["top", "top"]]);
    // Numbered fake pager is dead; Load more cursor appends, end
    // state is explicit, cursor rides feed_cursor (cursor is the
    // comment cursor in PostModal).
    expect(feed).not.toContain('class="pager"');
    expect(feed).toMatch(/data-load-more/);
    expect(feed).toMatch(/feed_cursor/);
    expect(feed).toMatch(/No more posts\./);
    expect(src("plugins/community/src/feed.ts")).toMatch(/nextCursor/);
  });
  test("visitor gets no post menu/report or author dialog", () => {
    expect(src("src/components/community/PostCard.astro")).toContain("{viewerId && (");
    expect(src("src/pages/community/[slug]/index.astro")).toContain("{user && authors.map");
  });
});

describe("tahap2 E2E feedback fixes", () => {
  test("held post confirms with a toast after the dialog closes", () => {
    const feed = src("src/pages/community/[slug]/index.astro");
    expect(feed).toContain('actionFeedback(null, "Post submitted — waiting for moderator approval.")');
    // The old path set a note inside the closing dialog: invisible.
    expect(feed).not.toContain('note.textContent = res.ok ? "Waiting for approval."');
  });
  test("comment reply state is cleared, and hidden actually hides", () => {
    const thread = src("src/components/community/CommentThread.astro") + src("src/styles/post-modal.css");
    expect(thread).toContain(".replying[hidden]{display:none}");
    // Published, held, and cancel all go through clearReply.
    expect(thread.match(/clearReply\(form\)/g)?.length).toBeGreaterThanOrEqual(2);
    expect(thread).toContain('target.closest("#reply-cancel")');
    expect(thread).toContain('replying__name") as HTMLElement).textContent = ""');
  });
  test("slash/insert menus use Suggestion + Floating UI at the cursor", () => {
    const wys = src("plugins/community/src/wysiwyg.ts");
    expect(wys).toContain('from "@tiptap/suggestion"');
    expect(wys).toContain('from "@floating-ui/dom"');
    expect(wys).toContain("props.mount(el)");
    expect(wys).toContain("computePosition(virtual, panel");
    // Manual popup placement is deleted, not kept alongside.
    expect(wys).not.toContain("popPlacement");
    expect(wys).not.toContain("placePop");
    // Menus live inside the dialog (top layer), not on <body>.
    expect(wys).toContain('root.closest("dialog")');
  });
  test("report dialog is centered in the viewport", () => {
    const actions = src("plugins/community/src/postcard-actions.ts");
    expect(actions).not.toContain("translate:-50%"); // centering owned by global .cm dialog rule
    expect(actions).toContain("querySelector(\".cm\")");
  });
});

describe("publishing draft/category/stale-error (BA member)", () => {
  test("category rides with the draft; stale category dropped", () => {
    const feed = src("src/pages/community/[slug]/index.astro");
    expect(feed).toContain('field: "category"');
    expect(feed).toContain("savedCategory");
    expect(feed).toContain("opt && !opt.disabled");
    expect(feed).toContain('res.error === "Choose a category."');
  });
  test("stale error cleared; success never prompts discard", () => {
    const feed = src("src/pages/community/[slug]/index.astro");
    expect(feed).toContain("clearFormNote");
    expect(feed).toContain("const clearComposer");
    // Only the Cancel path may prompt; publish paths clear directly.
    expect(feed.match(/clearComposer\(\);/g)?.length).toBeGreaterThanOrEqual(3);
  });
  test("BA first-write auto-joins; bubble hides when editor unfocused", () => {
    expect(src("src/pages/api/community/feed.ts")).toContain("Better Auth first-write");
    expect(src("plugins/community/src/wysiwyg.ts")).toContain("ed.isFocused");
  });
});
