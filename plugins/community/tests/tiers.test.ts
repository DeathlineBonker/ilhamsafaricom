// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { durationLabel, tierRank } from "../src/rules";

describe("tierRank", () => {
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
