// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { canAccess, durationLabel, tierRank } from "../src/rules";

describe("canAccess", () => {
  test("standard cannot open premium", () => {
    expect(canAccess("standard", "premium", false)).toBe(false);
  });
  test("premium opens premium and standard", () => {
    expect(canAccess("premium", "premium", false)).toBe(true);
    expect(canAccess("premium", "standard", false)).toBe(true);
  });
  test("vip opens everything, premium cannot open vip", () => {
    expect(canAccess("vip", "vip", false)).toBe(true);
    expect(canAccess("premium", "vip", false)).toBe(false);
  });
  test("override opens regardless of tier", () => {
    expect(canAccess("standard", "vip", true)).toBe(true);
  });
  test("unknown tier falls back to standard rank", () => {
    expect(tierRank("bogus")).toBe(0);
  });
});

describe("duration labels", () => {
  test("honest labels", () => {
    expect(durationLabel(30)).toBe("30 days access");
    expect(durationLabel(null)).toBe("Lifetime access");
  });
});
