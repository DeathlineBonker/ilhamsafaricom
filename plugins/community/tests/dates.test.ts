// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  dateTime, dayFirstDate, deadlineDateTime, displayDate, escapeHtml,
  formatDate, formatIdr, fullDateTime, longDate, sha256, shortDate,
} from "../../../src/lib/format";
import { hashSessionToken } from "../../../src/lib/member-auth-session-hash";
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
    expect(dateTime("2026-12-15T03:20:00Z", now)).toBe("Dec 15, 11:20");
    // Day-first + deadline share the Makassar pin.
    expect(dayFirstDate("2026-12-14T16:30:00Z")).toBe("15 Dec 2026");
    expect(deadlineDateTime("2026-12-15T03:20:00Z")).toBe("15 Dec, 11:20 WITA");
  });
  test("null-safe superset: null/undefined/invalid render empty", () => {
    for (const bad of [null, undefined, "", "not-a-date"]) {
      expect(shortDate(bad, now)).toBe("");
      expect(longDate(bad)).toBe("");
      expect(fullDateTime(bad)).toBe("");
      expect(dateTime(bad, now)).toBe("");
      expect(displayDate(bad, now)).toBe("");
      expect(dayFirstDate(bad)).toBe("");
      expect(deadlineDateTime(bad)).toBe("");
    }
  });
  test("locale formatDate: ID language, no TZ pin kept", () => {
    // Midday UTC keeps the calendar day in every runtime zone the
    // suite runs in; the point is language + shape, not the pin.
    const d = new Date(Date.UTC(2026, 11, 14, 12));
    expect(formatDate(d, "long", "id")).toBe("14 Desember 2026");
    expect(formatDate(d, "short", "id")).toBe("14 Des 2026");
    expect(formatDate(d, "long", "en")).toBe("December 14, 2026");
    expect(formatDate(d, "long")).toBe("December 14, 2026");
    expect(formatDate(new Date(NaN), "long", "id")).toBe("Invalid Date");
  });
  test("formatIdr + escapeHtml vectors", () => {
    expect(formatIdr(150123.6)).toBe("Rp150.124");
    expect(formatIdr(0)).toBe("Rp0");
    expect(escapeHtml(`a"b'c&d<e>`)).toBe("a&quot;b&#39;c&amp;d&lt;e&gt;");
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(42)).toBe("42");
  });
  test("sha256 byte-identical vectors (stored tokens must not die)", async () => {
    // Known-answer vectors, cross-checked against an independent
    // SHA-256 implementation; the member session hash delegates to
    // the same owner, so a stored ba_session.token keeps matching.
    expect(await sha256("abc"))
      .toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(await sha256(""))
      .toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(await sha256(new Uint8Array([0, 1, 2, 255])))
      .toBe("3d1f57c984978ef98a18378c8166c1cb8ede02c03eeb6aee7e2f121dfeee3e56");
    expect(await sha256("token-üñïçødé-✓"))
      .toBe("a5445f2926132c6ec566354bb64a1906a5ee776373083424c152b125f7ede489");
    expect(await hashSessionToken("abc")).toBe(await sha256("abc"));
  });
});
