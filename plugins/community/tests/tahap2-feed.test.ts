// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createPostSchema } from "../src/rules";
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
