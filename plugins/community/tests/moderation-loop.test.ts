// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { AUTO_HIDE_WEIGHT, REPORT_REASONS, reportWeight, shouldAutoHide } from "../src/notifications";
import { editNeedsHold } from "../src/feed";
import { SCHEMA_VERSION } from "../src/schema";

describe("Contract 1 moderation loop", () => {
  test("schema bumped for report resolution + ban tombstones", () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(18);
  });

  test("report reasons are a closed picker list", () => {
    expect(REPORT_REASONS).toContain("spam");
    expect(REPORT_REASONS).toContain("harassment");
    expect(REPORT_REASONS).toContain("other");
  });

  test("reporter weight: staff alone auto-hides, fresh members accumulate", () => {
    expect(reportWeight({ role: 20 })).toBe(AUTO_HIDE_WEIGHT);
    expect(shouldAutoHide(reportWeight({ role: 20 }))).toBe(true);
    expect(reportWeight({ trusted: true })).toBe(3);
    expect(reportWeight({ points: 150 })).toBe(2);
    expect(reportWeight({})).toBe(1);
    expect(shouldAutoHide(4)).toBe(false);
    expect(shouldAutoHide(5)).toBe(true);
    // Two trusted reports cross the threshold; four fresh do not.
    expect(shouldAutoHide(reportWeight({ trusted: true }) * 2)).toBe(true);
    expect(shouldAutoHide(reportWeight({}) * 4)).toBe(false);
  });

  test("edit re-check: spam or new links hold, trusted/staff exempt", () => {
    const base = { spamHold: false, oldLinks: 0, newLinks: 0, trusted: false, role: 10 };
    expect(editNeedsHold({ ...base, spamHold: true })).toBe(true);
    expect(editNeedsHold({ ...base, newLinks: 1 })).toBe(true);
    expect(editNeedsHold({ ...base, oldLinks: 2, newLinks: 2 })).toBe(false);
    expect(editNeedsHold({ ...base, oldLinks: 2, newLinks: 1 })).toBe(false);
    expect(editNeedsHold({ ...base, spamHold: true, trusted: true })).toBe(false);
    expect(editNeedsHold({ ...base, spamHold: true, role: 20 })).toBe(false);
    expect(editNeedsHold(base)).toBe(false);
  });
});
