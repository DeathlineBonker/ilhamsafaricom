// Notification inbox view-model behaviour: day groups in
// Asia/Makassar, consecutive-identical folding, kind icons locked
// to the registry, system rows get a tile face, never a "?" avatar.
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  buildNotificationGroups, notificationAvatarUrl, notificationIcon,
  notificationInitials, NOTIFICATION_ICON_SVG, NOTIFICATION_KIND_ICONS,
  type NotificationRowInput,
} from "../src/notification-row";
import { NOTIFICATION_REGISTRY } from "../src/notifications";

// 2026-12-19 20:30 WITA = 12:30 UTC.
const NOW = Date.parse("2026-12-19T12:30:00.000Z");
const row = (over: Partial<NotificationRowInput>): NotificationRowInput => ({
  id: "n1", kind: "system", text: "Hello", href: "/x",
  read_at: null, created_at: "2026-12-19T12:00:00.000Z",
  actor_count: 1, actor_name: "", actor_avatar_url: "", ...over,
});

describe("day groups (Asia/Makassar)", () => {
  test("today / yesterday / earlier by WITA calendar day", () => {
    const groups = buildNotificationGroups([
      row({ id: "a", text: "today", created_at: "2026-12-19T01:00:00.000Z" }), // 09:00 WITA Dec 19
      row({ id: "b", text: "yesterday", created_at: "2026-12-18T10:00:00.000Z" }), // 18:00 WITA Dec 18
      row({ id: "c", text: "earlier", created_at: "2026-12-10T10:00:00.000Z" }),
    ], NOW);
    expect(groups.map((g) => [g.key, g.label, g.rows.map((r) => r.ids[0])])).toEqual([
      ["today", "Today", ["a"]],
      ["yesterday", "Yesterday", ["b"]],
      ["earlier", "Earlier", ["c"]],
    ]);
  });

  test("00:30 WITA is today even though UTC is still yesterday", () => {
    // Now = 2026-12-19 00:45 WITA (Dec 18 16:45 UTC); a row from
    // 00:30 WITA today (Dec 18 16:30 UTC) must group as Today,
    // and a row from 23:30 WITA yesterday as Yesterday.
    const now = Date.parse("2026-12-18T16:45:00.000Z");
    const groups = buildNotificationGroups([
      row({ id: "a", text: "after midnight", created_at: "2026-12-18T16:30:00.000Z" }),
      row({ id: "b", text: "before midnight", created_at: "2026-12-18T15:30:00.000Z" }),
    ], now);
    expect(groups.map((g) => g.key)).toEqual(["today", "yesterday"]);
  });

  test("missing/invalid date degrades: no group header, no time", () => {
    const groups = buildNotificationGroups([
      row({ id: "a", created_at: undefined }),
      row({ id: "b", text: "other", created_at: "not-a-date" }),
    ], NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe("unknown");
    expect(groups[0].label).toBe("");
    expect(groups[0].rows.map((r) => r.timeLabel)).toEqual(["", ""]);
  });
});

describe("folding consecutive identical rows", () => {
  test("plan x3 folds: ids collected, unread wins, newest time", () => {
    const groups = buildNotificationGroups([
      row({ id: "p3", kind: "plan", text: "Your VIP plan is active", href: "/plans",
        created_at: "2026-12-19T11:00:00.000Z" }),
      row({ id: "p2", kind: "plan", text: "Your VIP plan is active", href: "/plans",
        created_at: "2026-12-19T10:00:00.000Z", read_at: "2026-12-19T10:05:00.000Z" }),
      row({ id: "p1", kind: "plan", text: "Your VIP plan is active", href: "/plans",
        created_at: "2026-12-19T09:00:00.000Z" }),
    ], NOW);
    expect(groups).toHaveLength(1);
    const folded = groups[0].rows[0];
    expect(groups[0].rows).toHaveLength(1);
    expect(folded.ids).toEqual(["p3", "p2", "p1"]);
    expect(folded.foldCount).toBe(3);
    expect(folded.unread).toBe(true);
    expect(folded.unreadCount).toBe(2);
    expect(folded.createdAt).toBe("2026-12-19T11:00:00.000Z");
    expect(folded.icon).toBe("crown");
  });

  test("non-consecutive or different rows never fold", () => {
    const groups = buildNotificationGroups([
      row({ id: "a", kind: "plan", text: "Your VIP plan is active", href: "/plans" }),
      row({ id: "b", kind: "like", text: "liked your post", href: "/p1", actor_name: "Ilham Safari" }),
      row({ id: "c", kind: "plan", text: "Your VIP plan is active", href: "/plans" }),
      row({ id: "d", kind: "like", text: "liked your post", href: "/p1", actor_name: "Someone Else" }),
    ], NOW);
    const rows = groups.flatMap((g) => g.rows);
    expect(rows.map((r) => [r.ids[0], r.foldCount])).toEqual([
      ["a", 1], ["b", 1], ["c", 1], ["d", 1],
    ]);
  });

  test("identical rows across midnight stay in their own day groups", () => {
    const groups = buildNotificationGroups([
      row({ id: "a", kind: "plan", text: "Your VIP plan is active", href: "/plans",
        created_at: "2026-12-18T16:30:00.000Z" }), // Dec 19 00:30 WITA
      row({ id: "b", kind: "plan", text: "Your VIP plan is active", href: "/plans",
        created_at: "2026-12-18T15:30:00.000Z" }), // Dec 18 23:30 WITA
    ], Date.parse("2026-12-18T17:00:00.000Z"));
    expect(groups.map((g) => [g.key, g.rows[0].foldCount])).toEqual([
      ["today", 1], ["yesterday", 1],
    ]);
  });
});

describe("kind icons + faces", () => {
  test("every registry kind has an icon with SVG; unknown kind = bell", () => {
    for (const kind of Object.keys(NOTIFICATION_REGISTRY)) {
      const icon = NOTIFICATION_KIND_ICONS[kind];
      expect(icon, kind).toBeTruthy();
      expect(NOTIFICATION_ICON_SVG[icon]?.length, kind).toBeGreaterThan(10);
      expect(notificationIcon(kind)).toBe(icon);
    }
    expect(notificationIcon("nope")).toBe("bell");
    expect(notificationIcon(undefined)).toBe("bell");
  });

  test("empty actor = tile face (no initials, never '?'); actor = initials", () => {
    const groups = buildNotificationGroups([
      row({ id: "sys", kind: "plan", text: "Your VIP plan is active", actor_name: "" }),
      row({ id: "like", kind: "like", text: "liked your post", actor_name: "Ilham Safari",
        actor_avatar_url: "https://example.com/a.png", actor_count: 4 }),
    ], NOW);
    const [sys, like] = groups[0].rows;
    expect(sys.initials).toBe("");
    expect(sys.avatarUrl).toBe("");
    expect(like.initials).toBe("IS");
    expect(like.avatarUrl).toBe("https://example.com/a.png");
    expect(like.othersCount).toBe(3);
    expect(notificationInitials("")).toBe("");
    expect(notificationInitials(null)).toBe("");
    expect(notificationInitials("  ")).toBe("");
  });

  test("avatar URL is https-only", () => {
    expect(notificationAvatarUrl("http://example.com/a.png")).toBe("");
    expect(notificationAvatarUrl("javascript:alert(1)")).toBe("");
    expect(notificationAvatarUrl("https://user:pw@example.com/a.png")).toBe("");
    expect(notificationAvatarUrl("")).toBe("");
    expect(notificationAvatarUrl(undefined)).toBe("");
  });

  test("time label is relative inside a day, full WITA in tooltip", () => {
    const groups = buildNotificationGroups([
      row({ id: "a", created_at: "2026-12-19T06:30:00.000Z" }), // 6h before NOW
    ], NOW);
    expect(groups[0].rows[0].timeLabel).toBe("6h ago");
    expect(groups[0].rows[0].fullTimeLabel).toContain("Dec 19, 2026"); // WITA wall time
  });
});
