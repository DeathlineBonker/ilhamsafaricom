// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  anyQuotaSet, eventFull, makassarDayBounds, priorityRank, priorityRankSql,
  quotaForTier, spotsLeft, tierExperienceBenefits,
} from "../src/tier-experience";
import { eventInputSchema, updateInputSchema } from "../src/rules";

describe("quotaForTier", () => {
  const q = { quota_standard: 3, quota_premium: 10, quota_vip: 0 };
  test("per-tier values, 0 = unlimited", () => {
    expect(quotaForTier("standard", q)).toBe(3);
    expect(quotaForTier("premium", q)).toBe(10);
    expect(quotaForTier("vip", q)).toBe(0);
  });
  test("unset/null/negative/garbage = unlimited, unknown tier = standard", () => {
    expect(quotaForTier("premium", {})).toBe(0);
    expect(quotaForTier("premium", { quota_premium: null })).toBe(0);
    expect(quotaForTier("premium", { quota_premium: -5 })).toBe(0);
    expect(quotaForTier("gold", q)).toBe(3);
    expect(anyQuotaSet({})).toBe(false);
    expect(anyQuotaSet(q)).toBe(true);
  });
});

describe("priorityRank (no points multiplier, review order only)", () => {
  test("vip > premium > standard, unknown = standard", () => {
    expect(priorityRank("vip")).toBeGreaterThan(priorityRank("premium"));
    expect(priorityRank("premium")).toBeGreaterThan(priorityRank("standard"));
    expect(priorityRank("gold")).toBe(priorityRank("standard"));
  });
  test("SQL twin matches", () => {
    expect(priorityRankSql("t")).toBe("CASE t WHEN 'vip' THEN 2 WHEN 'premium' THEN 1 ELSE 0 END");
  });
});

describe("eventFull / spotsLeft", () => {
  test("null/0 capacity is unlimited, never full", () => {
    expect(eventFull(null, 9999)).toBe(false);
    expect(eventFull(0, 9999)).toBe(false);
    expect(eventFull(undefined, 1)).toBe(false);
    expect(spotsLeft(null, 5)).toBeNull();
    expect(spotsLeft(0, 5)).toBeNull();
  });
  test("full at capacity, spots never negative", () => {
    expect(eventFull(10, 9)).toBe(false);
    expect(eventFull(10, 10)).toBe(true);
    expect(eventFull(10, 12)).toBe(true);
    expect(spotsLeft(10, 9)).toBe(1);
    expect(spotsLeft(10, 12)).toBe(0);
  });
});

describe("makassarDayBounds", () => {
  test("UTC evening is already next Makassar day", () => {
    // 2026-12-15T17:30Z = 2026-12-16 01:30 WITA.
    expect(makassarDayBounds(new Date("2026-12-15T17:30:00Z"))).toEqual({
      start: "2026-12-15T16:00:00.000Z", end: "2026-12-16T16:00:00.000Z",
    });
  });
  test("Makassar morning stays same day", () => {
    expect(makassarDayBounds(new Date("2026-12-15T02:00:00Z"))).toEqual({
      start: "2026-12-14T16:00:00.000Z", end: "2026-12-15T16:00:00.000Z",
    });
  });
});

describe("tierExperienceBenefits (derived, honest)", () => {
  test("no quota set: no quota line, priority only for paid tiers", () => {
    const b = tierExperienceBenefits({});
    expect(b.standard).toEqual([]);
    expect(b.premium.join(" ")).toContain("Priority review");
    expect(b.premium.join(" ")).not.toContain("per day");
    expect(b.vip.join(" ")).toContain("Top priority review");
  });
  test("quota set: limited tier shows cap, unlimited tier says unlimited", () => {
    const b = tierExperienceBenefits({ quota_standard: 3, quota_premium: 10, quota_vip: 0 });
    expect(b.standard).toEqual(["Up to 3 posts per day"]);
    expect(b.premium[0]).toBe("Up to 10 posts per day");
    expect(b.vip[0]).toBe("Unlimited posts per day");
  });
  test("singular post wording", () => {
    expect(tierExperienceBenefits({ quota_standard: 1 }).standard).toEqual(["Up to 1 post per day"]);
  });
});

describe("input schemas", () => {
  test("quota settings accept 0..1000 ints, reject negative/float", () => {
    const ok = updateInputSchema.parse({
      name: "SDQ", description: "",
      quota_standard: 0, quota_premium: 10, quota_vip: 1000,
    });
    expect(ok.quota_premium).toBe(10);
    expect(() => updateInputSchema.parse({ name: "SDQ", description: "", quota_standard: -1 })).toThrow();
    expect(() => updateInputSchema.parse({ name: "SDQ", description: "", quota_vip: 1.5 })).toThrow();
  });
  test("event capacity nullable, 0 = unlimited, rejects negative", () => {
    expect(eventInputSchema.parse({ action: "create", capacity: 50 }).capacity).toBe(50);
    expect(eventInputSchema.parse({ action: "create", capacity: null }).capacity).toBeNull();
    expect(eventInputSchema.parse({ action: "create", capacity: 0 }).capacity).toBe(0);
    expect(() => eventInputSchema.parse({ action: "create", capacity: -1 })).toThrow();
  });
});
