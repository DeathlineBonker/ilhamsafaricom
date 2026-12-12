// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { checkSpam, countLinks } from "../src/spam";
import { isOrphan, mediaKey } from "../src/uploads";

describe("checkSpam", () => {
  const now = new Date("2026-12-12T00:00:00Z");
  test("banned phrase held even for old member", () => {
    expect(checkSpam("FREE MONEY here", { joinedAt: "2020-01-01", now }).hold).toBe(true);
  });
  test("trusted exempt", () => {
    expect(checkSpam("free money", { trusted: true, now }).hold).toBe(false);
  });
  test("new member link flood held, old member not", () => {
    const text = "see https://a.com https://b.com https://c.com";
    expect(checkSpam(text, { joinedAt: "2026-12-11", now }).hold).toBe(true);
    expect(checkSpam(text, { joinedAt: "2026-01-01", now }).hold).toBe(false);
  });
  test("normal new member post passes", () => {
    expect(checkSpam("hello, one link https://a.com", { joinedAt: "2026-12-11", now }).hold).toBe(false);
  });
  test("countLinks", () => { expect(countLinks("www.a.com and https://b.com")).toBe(2); });
});

describe("orphan cleanup", () => {
  const now = new Date("2026-12-12T00:00:00Z");
  test("referenced never orphan", () => {
    expect(isOrphan("community/a.png", new Set(["community/a.png"]), new Date("2020-01-01"), now)).toBe(false);
  });
  test("grace period protects fresh uploads", () => {
    expect(isOrphan("community/a.png", new Set(), new Date("2026-12-11"), now)).toBe(false);
    expect(isOrphan("community/a.png", new Set(), new Date("2026-11-01"), now)).toBe(true);
  });
  test("mediaKey extracts", () => {
    expect(mediaKey("/api/community/media/community/x.png")).toBe("community/x.png");
    expect(mediaKey("https://example.com/x.png")).toBeNull();
  });
});
