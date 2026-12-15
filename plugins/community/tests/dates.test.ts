// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { displayDate, shortDate, longDate, fullDateTime } from "../src/dates";
const now = Date.parse("2026-12-15T03:20:00Z"); // 11:20 WITA
describe("dates", () => {
  test("relative only under 24h", () => {
    expect(displayDate("2026-12-15T03:19:30Z", now)).toBe("just now");
    expect(displayDate("2026-12-15T03:10:00Z", now)).toBe("10m ago");
    expect(displayDate("2026-12-15T00:20:00Z", now)).toBe("3h ago");
    expect(displayDate("2026-12-14T03:20:00Z", now)).toBe("Dec 14");
    expect(displayDate("2026-07-02T03:20:00Z", now)).toBe("Jul 2");
  });
  test("year when different, Makassar day boundary", () => {
    expect(shortDate("2025-12-14T03:20:00Z", now)).toBe("Dec 14, 2025");
    // 16:30 UTC = 00:30 next day WITA
    expect(shortDate("2026-12-14T16:30:00Z", now)).toBe("Dec 15");
    expect(longDate("2026-12-10T03:20:00Z")).toBe("Dec 10, 2026");
    expect(fullDateTime("2026-12-15T03:20:00Z")).toContain("11:20");
  });
});
