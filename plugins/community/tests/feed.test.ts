// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { slugifyCategory, slugifyPostTitle } from "../src/rules";
import { ftsQuery } from "../src/feed";

describe("slugifyCategory", () => {
  test("lowercases and hyphenates", () => {
    expect(slugifyCategory("General Discussion")).toBe("general-discussion");
  });
  test("strips punctuation and edge hyphens", () => {
    expect(slugifyCategory("  Wins! ")).toBe("wins");
  });
});

import { linkify, createPostSchema, postDisplay } from "../src/rules";
import { splitFirstLineTitle } from "../src/richtext";
describe("linkify (Feed Depth)", () => {
  test("wraps http(s) urls, trailing punctuation outside", () => {
    expect(linkify("see https://example.com/a.")).toContain('<a href="https://example.com/a"');
    expect(linkify("see https://example.com/a.")).toEndWith("</a>.");
  });
  test("escapes html, no javascript: links", () => {
    const out = linkify('<script>alert(1)</script> javascript:alert(1)');
    expect(out).not.toContain("<script>");
    expect(out).not.toContain("<a ");
  });
  test("paste embeds: image inline, embed facade only when opted in", () => {
    expect(linkify("https://cdn.example.com/a.png")).toContain("<img ");
    // WYSIWYG inline upload: relative media URL renders as image too.
    expect(linkify("/api/community/media/community/abc-123.png")).toContain('src="/api/community/media/community/abc-123.png"');
    expect(linkify("/api/community/media/community/../secret.png")).not.toContain("<img ");
    const yt = "watch https://www.youtube.com/watch?v=dQw4w9WgXcQ now";
    expect(linkify(yt)).not.toContain("<iframe");
    expect(linkify(yt, { youtube: true })).toContain("data-media-facade"); expect(linkify(yt, { youtube: true })).not.toContain("<iframe");
    expect(linkify("https://evil-youtube.com/watch?v=dQw4w9WgXcQ", { youtube: true })).not.toContain("<iframe");
  });
  test("first line is the title (one-box composer)", () => {
    expect(splitFirstLineTitle("My title\nBody line\nmore")).toEqual({ title: "My title", body: "Body line\nmore" });
    expect(splitFirstLineTitle("Only title")).toEqual({ title: "Only title", body: "" });
  });
  test("media/URL first line never becomes the title (owner bug)", () => {
    const media = "/api/community/media/community/abc-123.png";
    expect(splitFirstLineTitle(`${media}\ntest`)).toEqual({ title: "test", body: media });
    expect(splitFirstLineTitle(`https://www.youtube.com/watch?v=dQw4w9WgXcQ\nWatch this`))
      .toEqual({ title: "Watch this", body: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
    expect(splitFirstLineTitle("https://example.com/a\n@henry\nReal title\nbody"))
      .toEqual({ title: "Real title", body: "https://example.com/a\n@henry\nbody" });
    expect(splitFirstLineTitle(media)).toEqual({ title: "Photo post", body: media });
    expect(splitFirstLineTitle("https://youtu.be/dQw4w9WgXcQ"))
      .toEqual({ title: "Video post", body: "https://youtu.be/dQw4w9WgXcQ" });
    expect(splitFirstLineTitle("")).toEqual({ title: "", body: "" });
  });
  test("legacy media-title posts display as image + real title", () => {
    const media = "/api/community/media/community/abc-123.png";
    expect(postDisplay(media, "test")).toEqual({ title: "test", body: media });
    expect(linkify(postDisplay(media, "test").body)).toContain(`src="${media}"`);
    expect(postDisplay(media, "")).toEqual({ title: "Photo post", body: media });
    expect(postDisplay("Normal", "body")).toEqual({ title: "Normal", body: "body" });
  });
  test("bold/italic/mention render, still escape-first", () => {
    const out = linkify("**hi** and *there* @henry <script>x</script>");
    expect(out).toContain("<strong>hi</strong>");
    expect(out).toContain("<em>there</em>");
    expect(out).toContain("@henry</span>");
    expect(out).not.toContain("<script>");
    expect(linkify("mail a@b.example")).not.toContain("<span");
  });
  test("image_url only own media", () => {
    expect(createPostSchema.safeParse({ title: "t", category_slug: "general", image_url: "/api/community/media/community/abc-123.png" }).success).toBe(true);
    expect(createPostSchema.safeParse({ title: "t", category_slug: "general", image_url: "https://evil.example/x.png" }).success).toBe(false);
  });
});

import { feedOrder } from "../src/feed";
import { reviewOrder } from "../src/reviews";
describe("feed sort (Skool parity D)", () => {
  test("default pins first, new drops pin, top ranks likes", () => {
    expect(feedOrder("default")).toContain("p.pinned DESC");
    expect(feedOrder("new")).toBe("p.created_at DESC");
    expect(feedOrder("top")).toContain("like_count DESC");
  });
  test("review sort top vs recent", () => {
    expect(reviewOrder("top")).toContain("r.rating DESC");
    expect(reviewOrder("recent")).toBe("r.created_at DESC, r.id DESC"); // id tie-breaker: stable paging
  });
});

describe("ftsQuery (P1 search)", () => {
  test("terms become quoted prefix AND query", () => {
    expect(ftsQuery("Deep Focus!")).toBe('"deep"* AND "focus"*');
  });
  test("injection/punctuation cannot break MATCH syntax", () => {
    expect(ftsQuery('a" OR (b) NEAR')).toBe('"or"* AND "near"*');
    expect(ftsQuery("!!! ?")).toBeNull();
    expect(ftsQuery("x")).toBeNull();
  });
});

describe("slugifyPostTitle (feed parity permalink)", () => {
  test("human-readable slug", () => {
    expect(slugifyPostTitle("Welcome to Clief Notes — here's where to start!"))
      .toBe("welcome-to-clief-notes-here-s-where-to-start");
  });
  test("emoji/punctuation-only falls back, long titles capped", () => {
    expect(slugifyPostTitle("🎉🎉")).toBe("post");
    expect(slugifyPostTitle("a ".repeat(100)).length).toBeLessThanOrEqual(80);
  });
});

import { youtubeIdFromUrl } from "../src/richtext";
describe("YouTube embed id (share/mobile/post)", () => {
  test("watch, shorts, live, youtu.be, embed", () => {
    expect(youtubeIdFromUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=9")).toBe("dQw4w9WgXcQ");
    expect(youtubeIdFromUrl("https://youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeIdFromUrl("https://youtu.be/dQw4w9WgXcQ?si=x")).toBe("dQw4w9WgXcQ");
    expect(youtubeIdFromUrl("https://www.youtube.com/live/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
  });
  test("lookalike host / bad id rejected", () => {
    expect(youtubeIdFromUrl("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(youtubeIdFromUrl("https://www.youtube.com/watch?v=short")).toBeNull();
    expect(youtubeIdFromUrl("javascript:alert(1)")).toBeNull();
  });
});

import { redactLockedTeaser, TEASER_EXCERPT_CHARS } from "../src/feed";
import type { PostRow } from "../src/rules";
describe("H2 locked teaser redaction (feed opt-in only)", () => {
  const secretTail = "SECRET-TAIL ".repeat(40);
  const locked: PostRow = {
    id: "p1", slug: "locked-post", author_id: "a1", author_name: "Ann",
    author_avatar_url: "", category_slug: "wins", category_label: "Wins",
    title: "Premium playbook",
    body: `${"Opening words that may tease. ".repeat(10)}${secretTail}`,
    body_pt: JSON.stringify([{ _type: "image", src: "/api/community/media/community/secret.png" },
      { _type: "block", children: [{ _type: "span",
        text: `${"Opening words that may tease. ".repeat(10)}${secretTail}` }] }]),
    status: "published", pinned: 0,
    image_url: "/api/community/media/community/secret.png",
    like_count: 7, comment_count: 3, created_at: "2026-12-20T00:00:00Z",
    last_comment_at: null, commenter_names: "Bob|Cid",
    commenter_avatars: "b.png|c.png", author_bio: "private bio",
    gate_tier: "premium", gate_level: 0, liked_by_me: 1,
  };
  test("excerpt capped ~160, tail/media/bio/commenters never ship", () => {
    const teaser = redactLockedTeaser(locked);
    expect(teaser.locked_teaser).toBe(true);
    expect(teaser.title).toBe("Premium playbook");
    expect(teaser.body.length).toBeLessThanOrEqual(TEASER_EXCERPT_CHARS + 1);
    expect(teaser.body).toContain("Opening words");
    expect(JSON.stringify(teaser)).not.toContain("SECRET-TAIL");
    expect(JSON.stringify(teaser)).not.toContain("secret.png");
    expect(teaser.body_pt).toBe("");
    expect(teaser.image_url).toBe("");
    expect(teaser.author_bio).toBe("");
    expect(teaser.commenter_names).toBeNull();
    expect(teaser.commenter_avatars).toBeNull();
    expect(teaser.liked_by_me).toBe(0);
  });
  test("original row untouched; legacy media title cannot leak media", () => {
    const media = "/api/community/media/community/abc-123.png";
    const teaser = redactLockedTeaser({ ...locked, title: media, body: "Real title\nBody text here" });
    expect(teaser.title).toBe("Real title");
    expect(JSON.stringify(teaser)).not.toContain(media);
    expect(locked.body).toContain("SECRET-TAIL");
    expect((locked as { locked_teaser?: boolean }).locked_teaser).toBeUndefined();
  });
});

import { categoryInputSchema } from "../src/rules";
describe("taxonomy kinds (phase B): topics never leak into feed", () => {
  test("category input kind defaults feed, accepts course/quest only", () => {
    expect(categoryInputSchema.parse({ action: "list" }).kind).toBeUndefined();
    expect(categoryInputSchema.parse({ action: "list", kind: "course" }).kind).toBe("course");
    expect(() => categoryInputSchema.parse({ action: "list", kind: "topic" })).toThrow();
  });
  // Kind filtering at the feed door itself is proven by behavior in
  // schema.test (seed kinds) + one-plan.test (Access/benefits count
  // feed only); no new source-lock pins here (guard ceiling).
});
