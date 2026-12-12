// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { isPrivateGate, relativeTime, validateCommunityUpdate } from "../src/rules";

describe("validateCommunityUpdate", () => {
  test("accepts a name and description, trims whitespace", () => {
    expect(validateCommunityUpdate({ name: "  Self Dev Quest ", description: " Hello " })).toEqual({
      name: "Self Dev Quest",
      description: "Hello",
    });
  });

  test("rejects an empty name", () => {
    expect(() => validateCommunityUpdate({ name: "  ", description: "" })).toThrow();
  });

  test("rejects an over-long description", () => {
    expect(() =>
      validateCommunityUpdate({ name: "SDQ", description: "x".repeat(501) }),
    ).toThrow();
  });

  test("slug is not part of the update: extra fields are stripped", () => {
    const update = validateCommunityUpdate({ name: "SDQ", description: "", slug: "hacked" });
    expect(update).toEqual({ name: "SDQ", description: "" });
  });
});

describe("isPrivateGate", () => {
  test("private + visitor is gated", () => expect(isPrivateGate("private", null)).toBe(true));
  test("private + signed-in is open", () => expect(isPrivateGate("private", { id: "u1" })).toBe(false));
  test("public + visitor is open", () => expect(isPrivateGate("public", null)).toBe(false));
});
describe("relativeTime", () => {
  const now = new Date("2026-12-12T12:00:00Z").getTime();
  test("minutes/hours/days", () => {
    expect(relativeTime("2026-12-12T11:59:30Z", now)).toBe("just now");
    expect(relativeTime("2026-12-12T11:30:00Z", now)).toBe("30m ago");
    expect(relativeTime("2026-12-12T09:00:00Z", now)).toBe("3h ago");
    expect(relativeTime("2026-12-10T12:00:00Z", now)).toBe("2d ago");
  });
});
