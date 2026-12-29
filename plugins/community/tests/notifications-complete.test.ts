// @ts-ignore bun:test types
import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION } from "../src/schema";
// @ts-ignore bun:sqlite is supplied by Bun
import { Database } from "bun:sqlite";
import { readFileSync } from "fs";
import { DEFAULT_PREFS, prefsAllow } from "../src/email";
import { NOTIFICATION_REGISTRY } from "../src/notifications";
import { NOTIFICATION_CAP_PER_USER, pruneNotifications } from "../src/retention";
const src = (p: string) => readFileSync(p, "utf8");
describe("notifications complete (one registry, recap prefs)", () => {
  test("recap prefs only; transactional cannot be turned off", () => {
    expect(Object.keys(DEFAULT_PREFS).sort()).toEqual(
      ["announcements", "recap_enabled", "recap_excluded_category_ids"]);
    expect(DEFAULT_PREFS.recap_excluded_category_ids).toEqual([]);
    const off = { recap_enabled: false, announcements: false,
      recap_excluded_category_ids: [] };
    expect(prefsAllow(off, "transactional")).toBe(true);
    expect(prefsAllow(off, "recap")).toBe(false);
    expect(prefsAllow({ ...off, announcements: true }, "announcements")).toBe(true);
    // Legacy scope names map onto the recap toggle.
    expect(prefsAllow(off, "daily_summary")).toBe(false);
    expect(prefsAllow(off, "comments")).toBe(false);
  });
  test("registry: every kind one row, lanes locked", () => {
    expect(Object.keys(NOTIFICATION_REGISTRY).sort()).toEqual([
      "announcement", "comment", "event", "level_up", "like", "mention",
      "moderation", "plan", "quest_review", "system", "team",
    ]);
    expect(NOTIFICATION_REGISTRY.moderation.lane).toBe("mandatory");
    expect(NOTIFICATION_REGISTRY.plan.lane).toBe("mandatory");
    expect(NOTIFICATION_REGISTRY.comment.lane).toBe("none");
    expect(NOTIFICATION_REGISTRY.team.lane).toBe("none");
    expect(NOTIFICATION_REGISTRY.team.audience).toBe("team");
    expect(NOTIFICATION_REGISTRY.announcement.lane).toBe("broadcast");
  });
  test("old prefs system deleted, one audience, no dynamic email imports in producers", () => {
    const email = src("plugins/community/src/email.ts");
    for (const dead of ["admin_system", "category_subs", "notifyMemberMandatory",
      "notifyAdminAlert", "notifyCategorySubscribers", "moderatorRecipients",
      "staffRecipients", "EMAIL_CATEGORIES"])
      expect(email).not.toContain(dead);
    expect(src("plugins/community/src/notifications.ts")).toContain("export async function audience");
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(45); // floor; exact owner schema.test.ts
    for (const f of ["feed", "member-mentions", "gamification", "admin-team",
      "members", "tiers", "store", "referral", "payment-adapter"]) {
      const s = src(`plugins/community/src/${f}.ts`);
      expect(s).not.toContain('import("./email")');
      expect(s).not.toContain('import("./notifications")');
    }
  });
  test("transactional + money wiring present", () => {
    expect(src("plugins/community/src/members.ts")).toContain("member_banned");
    expect(src("plugins/community/src/admin-team.ts")).toContain("moderator_assigned");
    expect(src("plugins/community/src/payment-adapter.ts")).not.toContain("order_created");
    expect(src("plugins/community/src/payment-adapter.ts")).not.toContain("notifyPlanActive");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("outcomeLine");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("paymentAlertRecipients");
    expect(src("plugins/payment/src/orders.ts")).toContain('"proof-alert"');
    expect(src("plugins/community/src/feed.ts")).toContain("queue_pending");
  });
});

describe("bell-only social lane + event cancel transactional", () => {
  test("no summary lane remains anywhere in the registry", () => {
    const lanes = Object.values(NOTIFICATION_REGISTRY).map((r) => r.lane);
    expect(lanes).not.toContain("summary");
    expect(src("plugins/community/src/email.ts"))
      .not.toContain("sweepDailySummary");
  });
  test("event cancelled/changed is transactional to RSVP going", () => {
    const events = src("plugins/community/src/events.ts");
    expect(events).toContain('lane: "mandatory"');
    expect(events).toContain("event_cancelled");
    expect(events).toContain("r.status = 'going'");
    const manage = src("plugins/community/src/manage-routes.ts");
    expect(manage).toContain("enqueueManageEmail");
    expect(manage).not.toContain("JOIN NOW");
  });
});

// Batch B retention behaviour against a real SQLite database (the
// same SQL D1 runs), not source text: read >180d, unread >365d,
// newest-1,000-per-user cap, every delete bounded to a 500 batch.
function retentionDb() {
  const raw = new Database(":memory:");
  raw.run(`CREATE TABLE community_notifications (
    id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
    read_at TEXT, created_at TEXT NOT NULL)`);
  const db = {
    prepare(query: string) {
      let binds: unknown[] = [];
      const stmt: any = {
        bind: (...v: unknown[]) => { binds = v; return stmt; },
        run: async () => ({ meta: { changes: raw.query(query).run(...(binds as any[])).changes } }),
      };
      return stmt;
    },
  };
  const insert = (id: string, user: string, createdDaysAgo: number, readDaysAgo: number | null, now: Date) => {
    const iso = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
    raw.query("INSERT INTO community_notifications VALUES (?, 'c1', ?, ?, ?)")
      .run(id, user, readDaysAgo === null ? null : iso(readDaysAgo), iso(createdDaysAgo));
  };
  const ids = (user: string) =>
    (raw.query("SELECT id FROM community_notifications WHERE user_id = ? ORDER BY created_at, id")
      .all(user) as { id: string }[]).map((r) => r.id);
  return { raw, db, insert, ids };
}

describe("Batch B retention: pruneNotifications behaviour (SQLite)", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  test("read >180d and unread >365d go; younger rows stay", async () => {
    const { db, insert, ids } = retentionDb();
    insert("read-old", "u1", 400, 181, now);
    insert("read-young", "u1", 400, 179, now);
    insert("unread-old", "u1", 366, null, now);
    insert("unread-edge", "u1", 365, null, now); // exactly 365d: kept
    insert("unread-young", "u1", 10, null, now);
    const out = await pruneNotifications(db as any, now);
    expect(out).toEqual({ read: 1, unread: 1, capped: 0, total: 2 });
    expect(ids("u1").sort()).toEqual(["read-young", "unread-edge", "unread-young"]);
  });
  test("cap keeps newest 1,000 per user, other users untouched", async () => {
    const { raw, db, ids } = retentionDb();
    expect(NOTIFICATION_CAP_PER_USER).toBe(1000);
    const stmt = raw.query("INSERT INTO community_notifications VALUES (?, 'c1', ?, NULL, ?)");
    // u1: 1,005 recent unread rows, n0 oldest .. n1004 newest.
    for (let i = 0; i < 1005; i++)
      stmt.run(`n${i}`, "u1", new Date(now.getTime() - (1005 - i) * 60_000).toISOString());
    for (let i = 0; i < 3; i++)
      stmt.run(`b${i}`, "u2", new Date(now.getTime() - i * 60_000).toISOString());
    const out = await pruneNotifications(db as any, now);
    expect(out.capped).toBe(5);
    const kept = ids("u1");
    expect(kept).toHaveLength(1000);
    expect(kept).not.toContain("n0");
    expect(kept).not.toContain("n4");
    expect(kept).toContain("n5");
    expect(kept).toContain("n1004");
    expect(ids("u2")).toHaveLength(3);
  });
  test("cap delete is batch-bounded at 500 per sweep", async () => {
    const { raw, db, ids } = retentionDb();
    const stmt = raw.query("INSERT INTO community_notifications VALUES (?, 'c1', 'u1', NULL, ?)");
    for (let i = 0; i < 1600; i++)
      stmt.run(`n${i}`, new Date(now.getTime() - (1600 - i) * 60_000).toISOString());
    expect((await pruneNotifications(db as any, now)).capped).toBe(500);
    expect(ids("u1")).toHaveLength(1100);
    expect((await pruneNotifications(db as any, now)).capped).toBe(100);
    expect(ids("u1")).toHaveLength(1000);
  });
  test("one owner: the cron sweep calls pruneNotifications", () => {
    // Architecture lock, reason: a second inline notification delete
    // in the sweep would drift from the tested rules above.
    const retention = src("plugins/community/src/retention.ts");
    expect(retention).toContain("(await pruneNotifications(db, now)).total");
    expect(retention.match(/DELETE FROM community_notifications/g)).toHaveLength(1);
  });
});
