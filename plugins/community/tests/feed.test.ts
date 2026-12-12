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

import { linkify, createPostSchema } from "../src/rules";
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
  test("image_url only own media", () => {
    expect(createPostSchema.safeParse({ title: "t", image_url: "/api/community/media/community/abc-123.png" }).success).toBe(true);
    expect(createPostSchema.safeParse({ title: "t", image_url: "https://evil.example/x.png" }).success).toBe(false);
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
