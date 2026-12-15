// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  POSTING_GATES, TRUST_APPROVALS, countMentions, dmAllowed,
  normalizePostingGate, postingGateLevel, sandboxVerdict,
  slowmodeRemaining, trustAfterApproval, updateInputSchema,
} from "../src/rules";

describe("posting gate", () => {
  test("four owner options with trade-offs", () => {
    expect(POSTING_GATES.map((g) => g.key)).toEqual(["off", "first-post", "level2", "level3"]);
    for (const g of POSTING_GATES) expect(g.tradeoff.length).toBeGreaterThan(20);
  });
  test("level mapping + normalize defaults to first-post", () => {
    expect(postingGateLevel("level2")).toBe(2);
    expect(postingGateLevel("level3")).toBe(3);
    expect(postingGateLevel("off")).toBe(0);
    expect(normalizePostingGate("bogus")).toBe("first-post");
    expect(normalizePostingGate(null)).toBe("first-post");
  });
  test("update schema accepts gate + raid, rejects bogus", () => {
    const base = { name: "SDQ", description: "" };
    expect(updateInputSchema.parse({ ...base, posting_gate: "level2", raid_mode: true }).posting_gate).toBe("level2");
    expect(() => updateInputSchema.parse({ ...base, posting_gate: "level9" })).toThrow();
  });
});

describe("gradual trust", () => {
  test("3 approvals -> trusted, earlier not", () => {
    expect(TRUST_APPROVALS).toBe(3);
    expect(trustAfterApproval(0)).toEqual({ count: 1, trusted: false });
    expect(trustAfterApproval(1)).toEqual({ count: 2, trusted: false });
    expect(trustAfterApproval(2)).toEqual({ count: 3, trusted: true });
  });
});

describe("new-member sandbox", () => {
  const base = { trusted: false, level: 1, role: 0 };
  test("link cap holds excess, one link passes", () => {
    expect(sandboxVerdict({ ...base, text: "see https://a.example", links: 1 }).hold).toBe(false);
    expect(sandboxVerdict({ ...base, text: "x", links: 2 }).hold).toBe(true);
  });
  test("mention cap", () => {
    expect(countMentions("hi @ana and @budi")).toBe(2);
    expect(sandboxVerdict({ ...base, text: "@a @b @c", links: 0 }).hold).toBe(true);
    expect(sandboxVerdict({ ...base, text: "mail me a@b.com", links: 0 }).hold).toBe(false);
  });
  test("trusted / level2 / staff exempt; DM guard mirrors sandbox", () => {
    for (const over of [{ trusted: true }, { level: 2 }, { role: 20 }]) {
      expect(sandboxVerdict({ ...base, ...over, text: "@a @b @c", links: 9 }).hold).toBe(false);
      expect(dmAllowed({ ...base, ...over })).toBe(true);
    }
    expect(dmAllowed(base)).toBe(false);
  });
});

describe("slowmode", () => {
  const now = Date.parse("2026-12-15T10:00:00Z");
  test("remaining window", () => {
    expect(slowmodeRemaining(null, 300, now)).toBe(0);
    expect(slowmodeRemaining("2026-12-15T09:58:00Z", 300, now)).toBe(180);
    expect(slowmodeRemaining("2026-12-15T09:50:00Z", 300, now)).toBe(0);
    expect(slowmodeRemaining("2026-12-15T09:59:00Z", 0, now)).toBe(0);
  });
});
