// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { initialStatus, slugifyCategory } from "../src/rules";

describe("initialStatus (first-time moderation)", () => {
  test("untrusted subscriber waits in the queue", () => {
    expect(initialStatus(false, 10)).toBe("pending");
  });
  test("trusted member publishes immediately", () => {
    expect(initialStatus(true, 10)).toBe("published");
  });
  test("staff publishes immediately even when untrusted", () => {
    expect(initialStatus(false, 50)).toBe("published");
    expect(initialStatus(false, 20)).toBe("published");
  });
});

describe("slugifyCategory", () => {
  test("lowercases and hyphenates", () => {
    expect(slugifyCategory("General Discussion")).toBe("general-discussion");
  });
  test("strips punctuation and edge hyphens", () => {
    expect(slugifyCategory("  Wins! ")).toBe("wins");
  });
});
