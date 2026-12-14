// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { avatarUrlFromIdentity, isPrivateGate, relativeTime, safeAvatarUrl, validateCommunityUpdate } from "../src/rules";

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

describe("safeAvatarUrl / avatarUrlFromIdentity (Google profile photos)", () => {
  const google = "https://lh3.googleusercontent.com/a/ACg8ocK=s96-c";
  test("accepts a plain https photo URL, trims whitespace", () => {
    expect(safeAvatarUrl(google)).toBe(google);
    expect(safeAvatarUrl(`  ${google}  `)).toBe(google);
  });
  test("rejects non-https, script/data URLs, credentials, junk", () => {
    for (const bad of [
      "http://lh3.googleusercontent.com/a/x",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "//lh3.googleusercontent.com/a/x",
      "/api/community/media/community/x.png",
      "https://user:pass@example.com/x.png",
      "not a url", "", "   ",
    ]) expect(safeAvatarUrl(bad)).toBe("");
    expect(safeAvatarUrl(null)).toBe("");
    expect(safeAvatarUrl(undefined)).toBe("");
    expect(safeAvatarUrl(42)).toBe("");
    expect(safeAvatarUrl(`https://example.com/${"x".repeat(500)}`)).toBe("");
  });
  test("reads EmDash avatarUrl first, then provider spellings", () => {
    expect(avatarUrlFromIdentity({ avatarUrl: google })).toBe(google);
    expect(avatarUrlFromIdentity({ avatarUrl: null, picture: google })).toBe(google);
    expect(avatarUrlFromIdentity({ avatar_url: google })).toBe(google);
    expect(avatarUrlFromIdentity({ image: { src: google } })).toBe(google);
    expect(avatarUrlFromIdentity({ avatarUrl: "http://insecure.example/x.png", picture: google })).toBe(google);
  });
  test("absent identity yields empty string (initials fallback)", () => {
    expect(avatarUrlFromIdentity(null)).toBe("");
    expect(avatarUrlFromIdentity(undefined)).toBe("");
    expect(avatarUrlFromIdentity({ id: "u1", name: "No Photo" })).toBe("");
    expect(avatarUrlFromIdentity({ avatarUrl: null })).toBe("");
  });
});
