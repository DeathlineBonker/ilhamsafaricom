// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { validateCommunityUpdate } from "../src/rules";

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
