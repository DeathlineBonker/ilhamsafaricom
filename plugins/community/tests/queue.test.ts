// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { queuePage } from "../src/feed";

describe("queuePage (moderation pagination, audit C7)", () => {
  test("empty queue is one page, no next", () => {
    expect(queuePage(0, 1)).toEqual({ pages: 1, current: 1, offset: 0, hasNext: false, hasPrev: false });
  });
  test("45 items = 3 pages, offsets 0/20/40", () => {
    expect(queuePage(45, 1).offset).toBe(0);
    expect(queuePage(45, 2)).toMatchObject({ pages: 3, current: 2, offset: 20, hasNext: true, hasPrev: true });
    expect(queuePage(45, 3)).toMatchObject({ offset: 40, hasNext: false });
  });
  test("page beyond end clamps to last page", () => {
    expect(queuePage(45, 99).current).toBe(3);
    expect(queuePage(20, 2).current).toBe(1);
  });
});
