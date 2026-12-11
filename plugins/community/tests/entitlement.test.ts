// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { canAccess } from "../src/entitlement";
import { generateInviteCode, isValidInviteCode, normalizeEmail } from "../src/rules";

const member = (tierRank: number, level = 1, status = "active") => ({ tierRank, level, status });

describe("canAccess", () => {
  test("null member never has access", () => {
    expect(canAccess(null, { minTierRank: 0 })).toBe(false);
    expect(canAccess(undefined, {})).toBe(false);
  });

  test("active member meets rank and level", () => {
    expect(canAccess(member(0), { minTierRank: 0 })).toBe(true);
    expect(canAccess(member(2, 5), { minTierRank: 1, minLevel: 3 })).toBe(true);
  });

  test("insufficient tier rank is locked", () => {
    expect(canAccess(member(0), { minTierRank: 1 })).toBe(false);
  });

  test("insufficient level is locked even with enough rank", () => {
    expect(canAccess(member(3, 1), { minTierRank: 1, minLevel: 4 })).toBe(false);
  });

  test("inactive member is locked even with rank and override", () => {
    const overrides = [{ targetType: "tab", targetId: "classroom" }];
    expect(
      canAccess(member(9, 9, "banned"), { minTierRank: 0, targetType: "tab", targetId: "classroom" }, overrides),
    ).toBe(false);
    expect(canAccess(member(9, 9, "muted"), { minTierRank: 0 })).toBe(false);
  });

  test("matching override grants access below required rank", () => {
    const overrides = [{ targetType: "course", targetId: "course-1" }];
    expect(
      canAccess(member(0), { minTierRank: 5, targetType: "course", targetId: "course-1" }, overrides),
    ).toBe(true);
  });

  test("override for another target does not grant access", () => {
    const overrides = [{ targetType: "course", targetId: "course-2" }];
    expect(
      canAccess(member(0), { minTierRank: 5, targetType: "course", targetId: "course-1" }, overrides),
    ).toBe(false);
    expect(
      canAccess(member(0), { minTierRank: 5, targetType: "tab", targetId: "course-2" }, overrides),
    ).toBe(false);
  });

  test("no staff bypass: entitlement follows tier for everyone", () => {
    // A staff account on the Free tier is locked out of a rank-1 tab,
    // exactly like any other Free member (team-as-member).
    expect(canAccess(member(0), { minTierRank: 1, targetType: "tab", targetId: "classroom" })).toBe(false);
  });
});

describe("rules helpers", () => {
  test("normalizeEmail trims and lowercases", () => {
    expect(normalizeEmail("  Ilham@Example.COM ")).toBe("ilham@example.com");
  });

  test("invite codes validate", () => {
    expect(isValidInviteCode(generateInviteCode())).toBe(true);
    expect(isValidInviteCode("abc123_-XYZ")).toBe(true);
    expect(isValidInviteCode("short")).toBe(false);
    expect(isValidInviteCode("has space in it")).toBe(false);
    expect(isValidInviteCode("")).toBe(false);
    expect(isValidInviteCode(null)).toBe(false);
    expect(isValidInviteCode(123456)).toBe(false);
  });
});
