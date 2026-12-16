// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { initialStatus, slugifyCategory, slugifyPostTitle } from "../src/rules";
import { ftsQuery } from "../src/feed";

describe("initialStatus (first-time moderation)", () => {
  test("untrusted subscriber waits in the queue", () => {
    expect(initialStatus(false, 10)).toBe("pending");
  });
  test("trusted member publishes immediately", () => {
    expect(initialStatus(true, 10)).toBe("published");
  });
  test("staff publishes immediately even when untrusted", () => {
    expect(initialStatus(false, 50)).toBe("published");
    expect(initialStatus(false, 20)).toBe("published");
  });
});

describe("slugifyCategory", () => {
  test("lowercases and hyphenates", () => {
    expect(slugifyCategory("General Discussion")).toBe("general-discussion");
  });
  test("strips punctuation and edge hyphens", () => {
    expect(slugifyCategory("  Wins! ")).toBe("wins");
  });
});

import { linkify, createPostSchema, postDisplay, richExcerpt, splitFirstLineTitle } from "../src/rules";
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
  test("paste embeds: image url inline, youtube iframe only when opted in", () => {
    expect(linkify("https://cdn.example.com/a.png")).toContain("<img ");
    // WYSIWYG inline upload: relative media URL renders as image too.
    expect(linkify("/api/community/media/community/abc-123.png")).toContain('<img src="/api/community/media/community/abc-123.png"');
    expect(linkify("/api/community/media/community/../secret.png")).not.toContain("<img ");
    const yt = "watch https://www.youtube.com/watch?v=dQw4w9WgXcQ now";
    expect(linkify(yt)).not.toContain("<iframe");
    expect(linkify(yt, { youtube: true })).toContain("youtube-nocookie.com/embed/dQw4w9WgXcQ");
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
    expect(linkify(postDisplay(media, "test").body)).toContain(`<img src="${media}"`);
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
    expect(richExcerpt("/api/community/media/community/abc-123.png\n**Hello** world"))
      .toBe("Hello world");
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
    expect(reviewOrder("recent")).toBe("r.created_at DESC");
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

import { extractYouTubeIds, youtubeIdFromUrl } from "../src/rules";
describe("YouTube embed extract (share/mobile/post)", () => {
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
  test("extract dedupes, caps, strips trailing punctuation", () => {
    const body = "a https://youtu.be/dQw4w9WgXcQ. b https://www.youtube.com/watch?v=dQw4w9WgXcQ c https://youtu.be/aaaaaaaaaaa";
    expect(extractYouTubeIds(body)).toEqual(["dQw4w9WgXcQ", "aaaaaaaaaaa"]);
  });
});
