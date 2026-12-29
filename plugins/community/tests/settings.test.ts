// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { inviteUsable, updateInputSchema } from "../src/rules";

describe("settings validation", () => {
  test("accepts visibility, join mode, moderation", () => {
    const parsed = updateInputSchema.parse({
      name: "SDQ", description: "", visibility: "private",
      join_mode: "invite", posting_gate: "level2",
    });
    expect(parsed.visibility).toBe("private");
  });
  test("accepts level gates 0-9, rejects out of range (Gate Stage 3)", () => {
    const parsed = updateInputSchema.parse({
      name: "SDQ", description: "",
      comment_min_level: 0, leaderboard_min_level: 9,
    });
    expect(parsed.leaderboard_min_level).toBe(9);

    expect(() => updateInputSchema.parse({ name: "SDQ", description: "", comment_min_level: -1 })).toThrow();
  });
  test("recap schedule day/hour validated (Mon 07:00 default shape)", () => {
    const parsed = updateInputSchema.parse({
      name: "SDQ", description: "",
      recap_weekly_day: 1, recap_weekly_hour: 7,
    });
    expect(parsed.recap_weekly_day).toBe(1);
    expect(parsed.recap_weekly_hour).toBe(7);
    expect(() => updateInputSchema.parse({ name: "SDQ", description: "",
      recap_weekly_day: 7 })).toThrow();
    expect(() => updateInputSchema.parse({ name: "SDQ", description: "",
      recap_weekly_hour: 24 })).toThrow();
  });
  test("rejects unknown visibility", () => {
    expect(() => updateInputSchema.parse({ name: "SDQ", description: "", visibility: "secret" })).toThrow();
  });
});

describe("invite expiry", () => {
  const base = { status: "active", uses: 0, max_uses: 1, email: null };
  test("expired invite is unusable", () => {
    expect(inviteUsable({ ...base, expires_at: "2026-01-01T00:00:00Z" }, "a@b.c", new Date("2026-12-12"))).toBe(false);
  });
  test("future expiry is usable", () => {
    expect(inviteUsable({ ...base, expires_at: "2027-01-01T00:00:00Z" }, "a@b.c", new Date("2026-12-12"))).toBe(true);
  });
});

import { criticalChanges } from "../src/rules";
describe("critical settings guard", () => {
  test("only actual changes are critical", () => {
    expect(criticalChanges({ visibility: "public", join_mode: "open" }, { visibility: "public" })).toEqual({});
    expect(criticalChanges({ visibility: "public", join_mode: "open" }, { visibility: "private", join_mode: "invite" }))
      .toEqual({ visibility: "private", join_mode: "invite" });
  });
});
