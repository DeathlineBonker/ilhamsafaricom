// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pageMeta } from "../../../src/lib/pagination";

// Pagination phase 1: moderation queue + hidden list page through the
// one helper; the parallel queuePage in feed.ts is deleted.
describe("queue pagination via pageMeta (one owner)", () => {
  test("empty queue is one page, no next", () => {
    expect(pageMeta(0, 1, 20)).toMatchObject(
      { pages: 1, page: 1, offset: 0, hasNext: false, hasPrev: false });
  });
  test("45 items = 3 pages, offsets 0/20/40", () => {
    expect(pageMeta(45, 1, 20).offset).toBe(0);
    expect(pageMeta(45, 2, 20)).toMatchObject(
      { pages: 3, page: 2, offset: 20, hasNext: true, hasPrev: true });
    expect(pageMeta(45, 3, 20)).toMatchObject({ offset: 40, hasNext: false });
  });
  test("page beyond end clamps to last page", () => {
    expect(pageMeta(45, 99, 20).page).toBe(3);
    expect(pageMeta(20, 2, 20).page).toBe(1);
  });
  test("feed.ts no longer defines a parallel page helper", () => {
    const feed = readFileSync("plugins/community/src/feed.ts", "utf8");
    expect(feed).not.toContain("queuePage");
    expect(feed).toContain("pageMeta(total, page, limit)");
  });
});
