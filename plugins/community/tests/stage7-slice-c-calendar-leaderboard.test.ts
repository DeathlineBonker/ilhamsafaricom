// Architecture reason (mega P2): calendar timezone bucketing behaviour asserted by value; retained locks pin page wiring.
// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  calendarGridWindow, dateKeyInTimeZone, parseCalendarMonth, validTimeZone,
} from "../../../src/lib/format";
import { actionLevelAllowed, monthCells } from "../src/rules";

const calendar = readFileSync("src/pages/community/[slug]/calendar.astro", "utf8");
const layout = readFileSync("src/layouts/CommunityLayout.astro", "utf8");
const leaderboardPage = readFileSync(
  "src/pages/community/[slug]/leaderboard.astro", "utf8");

describe("Stage 7 slice C: calendar event timezone bucketing", () => {
  test("early-morning WITA event belongs to its local day/month, not UTC's", () => {
    // 2026-12-31T16:30Z = 2027-01-01 00:30 Asia/Makassar.
    expect(dateKeyInTimeZone("2026-12-31T16:30:00Z", "Asia/Makassar"))
      .toBe("2027-01-01");
    // Same instant in Jakarta (+7) is still 23:30 on Dec 31.
    expect(dateKeyInTimeZone("2026-12-31T16:30:00Z", "Asia/Jakarta"))
      .toBe("2026-12-31");
    // Negative offset: 2027-01-01T02:00Z = Dec 31 21:00 New York.
    expect(dateKeyInTimeZone("2027-01-01T02:00:00Z", "America/New_York"))
      .toBe("2026-12-31");
  });

  test("missing/invalid timezone degrades to Asia/Makassar, never throws", () => {
    expect(validTimeZone("Asia/Makassar")).toBe("Asia/Makassar");
    expect(validTimeZone("Not/AZone")).toBe("Asia/Makassar");
    expect(validTimeZone("")).toBe("Asia/Makassar");
    expect(validTimeZone(null)).toBe("Asia/Makassar");
    expect(dateKeyInTimeZone("2026-12-31T16:30:00Z", "Not/AZone"))
      .toBe("2027-01-01");
    expect(dateKeyInTimeZone("not-a-date", "Asia/Makassar")).toBe("");
  });

  test("calendar page buckets and month-filters by event-zone date", () => {
    expect(calendar).toContain(
      "dateKeyInTimeZone(e.starts_at, e.timezone)");
    expect(calendar).not.toContain("e.starts_at.slice(0, 10)");
    expect(calendar).not.toContain("e.starts_at.slice(0, 7)");
    expect(calendar).toContain("validTimeZone(tz)");
  });
});

describe("Stage 7 slice C: calendar month window", () => {
  test("default month is the Makassar month containing today", () => {
    // 2026-12-31T16:30Z is already Jan 2027 in WITA.
    const now = new Date("2026-12-31T16:30:00Z");
    expect(parseCalendarMonth(null, now)).toEqual({ year: 2027, month: 1 });
    expect(parseCalendarMonth("", now)).toEqual({ year: 2027, month: 1 });
    expect(dateKeyInTimeZone(now).slice(0, 7)).toBe("2027-01");
  });

  test("invalid months fall back instead of rendering a phantom month", () => {
    const now = new Date("2026-12-18T00:00:00Z");
    for (const bad of ["2026-13", "2026-00", "0099-01", "2026-1", "x"])
      expect(parseCalendarMonth(bad, now)).toEqual({ year: 2026, month: 12 });
    expect(parseCalendarMonth("2025-02", now)).toEqual({ year: 2025, month: 2 });
  });

  test("query window covers the whole 42-cell grid in any event zone", () => {
    const cells = monthCells(2026, 12);
    expect(cells[0].key).toBe("2026-11-30");
    expect(cells[41].key).toBe("2027-01-10");
    const w = calendarGridWindow(2026, 12);
    expect(w).toEqual({
      from: "2026-11-29T00:00:00.000Z",
      to: "2027-01-12T00:00:00.000Z",
    });
    // Extreme zones: first cell 00:00 at UTC+14 and last cell 23:59
    // at UTC-12 both start inside [from, to].
    expect("2026-11-29T10:00:00.000Z" >= w.from).toBe(true);
    expect("2027-01-11T11:59:00.000Z" <= w.to).toBe(true);
    // A month far outside listEvents' old now-7d..now+180d default
    // still gets its own window.
    expect(calendarGridWindow(2025, 2).from).toBe("2025-01-26T00:00:00.000Z");
  });

  test("calendar page queries the displayed month, not a now-relative window", () => {
    // Pagination phase 2: whole grid window, no silent 200 cap.
    expect(calendar).toMatch(/listEventsRange\(user\?\.id \?\? null, calendarGridWindow\(y, m\)\),/);
    expect(calendar).not.toContain("limit: 200");
    expect(calendar).toContain("parseCalendarMonth(");
    expect(calendar).not.toContain("getUTCMonth");
  });
});

describe("Stage 7 slice C: leaderboard rail level gate", () => {
  test("gate decision matches the Leaderboards page rule", () => {
    expect(actionLevelAllowed(10, 1, 0)).toBe(true); // gate off
    expect(actionLevelAllowed(10, 1, 1)).toBe(true);
    expect(actionLevelAllowed(10, 1, 2)).toBe(false); // below level
    expect(actionLevelAllowed(10, 2, 2)).toBe(true);
    expect(actionLevelAllowed(20, 1, 9)).toBe(true); // staff bypass
    expect(actionLevelAllowed(0, 1, 2)).toBe(false); // anon, gate on
  });

  test("rail fetches and renders the board only when allowed", () => {
    expect(layout).toContain("const railBoardAllowed = rail");
    expect(layout).toContain(
      "actionLevelAllowed(effectiveRole, gateCtx.level, community.leaderboard_min_level ?? 0)");
    expect(layout).toContain("canReadInside(community, shellUser,");
    expect(layout).toContain(
      'railBoardAllowed ? leaderboard("30d", 5)');
    expect(layout).toContain("{railBoardAllowed && railBoard.length > 0 && (");
    expect(layout).not.toContain('rail ? leaderboard("30d", 5)');
  });

  test("owner bypass is identical on rail and Leaderboards page", () => {
    expect(layout).toContain("railViewerIsOwner");
    expect(leaderboardPage).toContain(
      "const boardAllowed = isOwner || bundle?.is_owner === 1");
  });
});

// Level frame guards (Tahap 2): leaderboard rows carry the frame on
// the avatar + gelar as plain text, self has no second ring system,
// ladder specimens show the frame with a visible lock, classroom has
// no fake course tiles. Rail Settings text-only (no border).
describe("level frame UI guards", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  test("leaderboard wrap centred, row avatar level, gelar text only", () => {
    const s = read("src/pages/community/[slug]/leaderboard.astro");
    expect(s).toContain("lb-wrap");
    expect(s).toContain("margin: 0 auto");
    expect(s).toContain("level={r.level ?? null}");
    expect(s).toContain('<small class="name__title">{r.level_title}</small>');
    expect(s).not.toContain("level_emblem");
    expect(s).not.toContain("brand/levels");
    expect(s).not.toContain("conic-gradient");
  });
  test("ladder specimen avatar frame, lock visible not clipped", () => {
    const s = read("src/pages/community/[slug]/leaderboard.astro");
    expect(s).toContain("level={i + 1} badge={false}");
    expect(s).toContain("ladder__lock");
    expect(s).not.toContain(".ladder__badge { position: relative; overflow: hidden");
  });
  test("rail Settings text-only clickable", () => {
    const s = read("src/layouts/CommunityLayout.astro");
    expect(s).toContain(".cm__settings-btn{display:block;width:100%;margin-top:var(--spacing-1-5);padding:var(--spacing-2-5);border:0;");
    expect(s).toContain("text-decoration:underline");
    // Header + rail board avatars carry the level frame.
    expect(s).toContain("level={isMember ? gateCtx.level : null}");
    expect(s).toContain("level={row.level ?? null} badge={false}");
  });
  test("classroom Level frames strip, no fake TITLE UNLOCK tiles", () => {
    const s = read("src/pages/community/[slug]/classroom/index.astro");
    expect(s).not.toContain("TITLE UNLOCK");
    expect(s).not.toContain("brand/levels");
    expect(s).toContain("Level frames");
    expect(s).toContain("level={lvl} badge={false}");
    expect(s).toContain("Unlock at Level ${lvl}");
    expect(s).toContain("frame-locked");
  });
});
