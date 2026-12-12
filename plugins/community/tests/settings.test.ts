// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { inviteUsable, updateInputSchema } from "../src/rules";

describe("settings validation", () => {
  test("accepts visibility, join mode, moderation", () => {
    const parsed = updateInputSchema.parse({
      name: "SDQ", description: "", visibility: "private",
      join_mode: "invite", moderation_default: "all",
    });
    expect(parsed.visibility).toBe("private");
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

import { canChangeCriticalSettings, criticalChanges, confirmationUsable } from "../src/rules";
describe("critical settings guard", () => {
  test("only Admin 50 may change visibility/joining", () => {
    expect(canChangeCriticalSettings(50)).toBe(true);
    expect(canChangeCriticalSettings(40)).toBe(false);
    expect(canChangeCriticalSettings(20)).toBe(false);
  });
  test("only actual changes are critical", () => {
    expect(criticalChanges({ visibility: "public", join_mode: "open" }, { visibility: "public" })).toEqual({});
    expect(criticalChanges({ visibility: "public", join_mode: "open" }, { visibility: "private", join_mode: "invite" }))
      .toEqual({ visibility: "private", join_mode: "invite" });
  });
  test("confirmation single-use and expiry", () => {
    const now = "2026-12-12T12:00:00.000Z";
    expect(confirmationUsable({ expires_at: "2026-12-12T12:30:00.000Z", used_at: null }, now)).toBe(true);
    expect(confirmationUsable({ expires_at: "2026-12-12T11:59:00.000Z", used_at: null }, now)).toBe(false);
    expect(confirmationUsable({ expires_at: "2026-12-12T12:30:00.000Z", used_at: now }, now)).toBe(false);
    expect(confirmationUsable(null, now)).toBe(false);
  });
});
