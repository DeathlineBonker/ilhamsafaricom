// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  actionLevelAllowed, directoryRoleLabel, levelForPoints,
  levelGateMessage, levelProgress, levelTitle, normalizeMinLevel,
  pointsToLevel, pointsToNextLevel, questInputSchema, safeErrorMessage,
  summarizeUnlocks,
} from "../src/rules";

describe("levels", () => {
  test("thresholds 1-9", () => {
    expect(levelForPoints(0)).toBe(1);
    expect(levelForPoints(4)).toBe(1);
    expect(levelForPoints(5)).toBe(2);
    expect(levelForPoints(19)).toBe(2);
    expect(levelForPoints(20)).toBe(3);
    expect(levelForPoints(33014)).toBe(8);
    expect(levelForPoints(33015)).toBe(9);
    expect(levelForPoints(100000)).toBe(9);
  });
  test("points to next level", () => {
    expect(pointsToNextLevel(0)).toBe(5);
    expect(pointsToNextLevel(5)).toBe(15);
    expect(pointsToNextLevel(33015)).toBeNull();
  });
  test("level titles", () => {
    expect(levelTitle(1)).toBe("Initiate");
    expect(levelTitle(9)).toBe("Grand Architect");
    expect(levelTitle(99)).toBe("Grand Architect");
  });
  test("quest input validates points bounds", () => {
    expect(questInputSchema.parse({ action: "create", title: "Q", points: 10 }).points).toBe(10);
    expect(() => questInputSchema.parse({ action: "create", title: "Q", points: 0 })).toThrow();
  });
});

describe("directory admin label (Skool parity B)", () => {
  test("owner wins over staff role", () => {
    expect(directoryRoleLabel(1, 50)).toBe("(Owner)");
    expect(directoryRoleLabel(1, 0)).toBe("(Owner)");
  });
  test("staff role >= 20 is Admin, member is unlabeled", () => {
    expect(directoryRoleLabel(0, 20)).toBe("(Moderator)");
    expect(directoryRoleLabel(0, 40)).toBe("(Editor)");
    expect(directoryRoleLabel(0, 10)).toBeNull();
    expect(directoryRoleLabel(0, 0)).toBeNull();
  });
});

describe("Gate Stage 3 level gates", () => {
  test("default off: min level 0 allows every member", () => {
    expect(actionLevelAllowed(0, 1, 0)).toBe(true);
    expect(actionLevelAllowed(10, 1, 0)).toBe(true);
  });
  test("below threshold blocked, at/above allowed", () => {
    expect(actionLevelAllowed(0, 1, 2)).toBe(false);
    expect(actionLevelAllowed(0, 2, 2)).toBe(true);
    expect(actionLevelAllowed(0, 9, 2)).toBe(true);
  });
  test("staff bypass at any level", () => {
    expect(actionLevelAllowed(20, 1, 9)).toBe(true);
    expect(actionLevelAllowed(50, 1, 9)).toBe(true);
  });
  test("normalizeMinLevel clamps garbage to 0-9", () => {
    expect(normalizeMinLevel(undefined)).toBe(0);
    expect(normalizeMinLevel("x")).toBe(0);
    expect(normalizeMinLevel(-3)).toBe(0);
    expect(normalizeMinLevel(2.9)).toBe(2);
    expect(normalizeMinLevel(99)).toBe(9);
  });
  test("points to a gate level", () => {
    expect(pointsToLevel(0, 2)).toBe(5);
    expect(pointsToLevel(4, 2)).toBe(1);
    expect(pointsToLevel(5, 2)).toBe(0);
    expect(pointsToLevel(100, 2)).toBe(0);
  });
  test("gate message is user-facing through safeErrorMessage", () => {
    const msg = levelGateMessage("post", 2, 3);
    expect(msg).toBe("Reach Level 2 to post — 2 points to go.");
    expect(safeErrorMessage(new Error(msg), "fallback")).toBe(msg);
    expect(levelGateMessage("comment", 2, 4)).toBe("Reach Level 2 to comment — 1 point to go.");
    expect(safeErrorMessage(new Error("Reach Level 2 to post — DROP TABLE"), "fallback")).toBe("fallback");
  });
  test("levelProgress single shape", () => {
    expect(levelProgress(0)).toMatchObject({ level: 1, points: 0, toNext: 5, pct: 0 });
    expect(levelProgress(5)).toMatchObject({ level: 2, toNext: 15, pct: 0 });
    expect(levelProgress(33015)).toMatchObject({ level: 9, toNext: null, pct: 100 });
  });
  test("summarizeUnlocks labels per level, skips level 0/1", () => {
    expect(summarizeUnlocks([
      { gate_level: 0, kind: "course", n: 3 },
      { gate_level: 1, kind: "lesson", n: 2 },
      { gate_level: 2, kind: "course", n: 1 },
      { gate_level: 2, kind: "lesson", n: 3 },
      { gate_level: 3, kind: "quest", n: 1 },
      { gate_level: 3, kind: "event", n: 2 },
    ])).toEqual({ 2: ["1 course", "3 lessons"], 3: ["1 quest", "2 events"] });
    expect(summarizeUnlocks([])).toEqual({});
  });
});

import { normalizeQuestStatusFilter, questCursorAfter, QUEST_ORDER } from "../src/gamification";
describe("quest taxonomy + curated order (phase B)", () => {
  test("input accepts sort/related/bloom/topics, rejects bad bloom", () => {
    const ok = questInputSchema.parse({
      action: "create", title: "Q", sort_order: 3,
      related_course_id: "c1", bloom: "analyze", category_ids: ["t1"],
    });
    expect(ok.sort_order).toBe(3);
    expect(() => questInputSchema.parse(
      { action: "create", title: "Q", bloom: "level-9" })).toThrow();
  });
  test("cursor matches curated order; broken/legacy cursor = first page", () => {
    expect(QUEST_ORDER).toBe("q.sort_order ASC, q.created_at DESC, q.id DESC");
    const frag = questCursorAfter({ s: 2, t: "2026-12-20T00:00:00Z", id: "q9" });
    expect(frag.binds).toEqual([2, 2, "2026-12-20T00:00:00Z", "2026-12-20T00:00:00Z", "q9"]);
    expect(frag.sql).toContain("q.sort_order > ?");
    expect(questCursorAfter(null)).toEqual({ sql: "", binds: [] });
    // Pre-phase-B cursor has no sort key: restart, never skip rows.
    expect(questCursorAfter({ t: "2026-12-20T00:00:00Z", id: "q9" }))
      .toEqual({ sql: "", binds: [] });
  });
});

describe("phase H1 quest filters", () => {
  test("status filter normalizes garbage to all", () => {
    expect(normalizeQuestStatusFilter("todo")).toBe("todo");
    expect(normalizeQuestStatusFilter("approved")).toBe("approved");
    expect(normalizeQuestStatusFilter("draft")).toBe("all");
    expect(normalizeQuestStatusFilter(null)).toBe("all");
    expect(normalizeQuestStatusFilter(undefined)).toBe("all");
  });
  test("draft related course title cannot leak (published-only join)", () => {
    const srcText = readFileSync("plugins/community/src/gamification.ts", "utf8");
    expect(srcText).not.toContain("c.id = q.related_course_id) AS related_course_title");
  });
});

describe("batch D leaderboard rows", () => {
  test("row grid is rank/avatar/name/points, profile card compact", () => {
    const page = readFileSync(
      "src/pages/community/[slug]/leaderboard.astro", "utf8");
    const row = page.slice(page.indexOf('class:list={[{ "row--me"'));
    const order = ['class:list={["rank"', "<Avatar", 'class="name"', 'class="pts"']
      .map((needle) => row.indexOf(needle));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(page).not.toContain(".board li { display: flex");
    expect(page.indexOf("max-width: 560px"))
      .toBeGreaterThan(page.indexOf(".top {"));
  });
  test("board rows carry level + gelar, no level art field anywhere", () => {
    const srcText = readFileSync("plugins/community/src/gamification.ts", "utf8");
    const rules = readFileSync("plugins/community/src/rules.ts", "utf8");
    expect(srcText).toContain("r.level_title = levelTitle(r.level, cfg);");
    for (const text of [srcText, rules]) {
      expect(text).not.toContain("level_emblem");
      expect(text).not.toContain("levelEmblem");
      expect(text).not.toContain("brand/levels");
    }
  });
});

describe("questInputSchema Fase 4 admin actions", () => {
  test("list/get/update/delete/review ride the same schema door", () => {
    for (const action of ["list", "get", "create", "update", "delete"])
      expect(questInputSchema.parse(
        { action, id: "q1", title: "Q" }).action).toBe(action);
    const review = questInputSchema.parse({
      action: "review", submission_id: "s1", decision: "approved",
      review_note: "Bagus",
    });
    expect(review.decision).toBe("approved");
    expect(() => questInputSchema.parse(
      { action: "review", submission_id: "s1", decision: "maybe" }))
      .toThrow();
    expect(() => questInputSchema.parse(
      { action: "reorder", id: "q1" })).toThrow();
    // Clears are real values: related/bloom null, topics [].
    const cleared = questInputSchema.parse({
      action: "update", id: "q1", title: "Q",
      related_course_id: null, bloom: null, category_ids: [],
      sort_order: 0,
    });
    expect(cleared.related_course_id).toBeNull();
    expect(cleared.bloom).toBeNull();
    expect(cleared.category_ids).toEqual([]);
    // Queue paging rides queue_page, separate from quest page.
    const list = questInputSchema.parse(
      { action: "list", page: 1, queue_page: 3 });
    expect(list.queue_page).toBe(3);
  });
});
