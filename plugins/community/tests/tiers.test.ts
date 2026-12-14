// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { canAccess, checkoutAllowed, durationLabel, effectiveTier, stackedExpiry, tierRank } from "../src/rules";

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

describe("prepaid entitlement", () => {
  const now = new Date("2026-12-14T00:00:00Z");
  test("expired timed tier reads standard, lifetime stays", () => {
    expect(effectiveTier("premium", "2026-12-13T00:00:00Z", now)).toBe("standard");
    expect(effectiveTier("premium", null, now)).toBe("premium");
    expect(effectiveTier("vip", "2027-01-01T00:00:00Z", now)).toBe("vip");
  });
  test("renewal stacks, lifetime never shortened", () => {
    expect(stackedExpiry("premium", "2027-01-13T00:00:00Z", "premium", 30, now)).toBe("2027-02-12T00:00:00.000Z");
    expect(stackedExpiry("premium", null, "premium", 30, now)).toBeNull();
    expect(stackedExpiry("standard", null, "premium", 30, now)).toBe("2027-01-13T00:00:00.000Z");
    expect(stackedExpiry("premium", "2026-01-01T00:00:00Z", "premium", null, now)).toBeNull();
  });
  test("same-tier renewal and scheduled downgrade allowed, honest labels", () => {
    expect(checkoutAllowed("premium", "premium")).toBe(true);
    expect(checkoutAllowed("vip", "premium")).toBe(true); // scheduled downgrade
    expect(checkoutAllowed("vip", "standard")).toBe(false);
    expect(durationLabel(30)).toBe("30 days access");
    expect(durationLabel(null)).toBe("Lifetime access");
  });
});
