// @ts-ignore bun:test types
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { DEFAULT_PREFS, prefsAllow } from "../src/email";
import { NOTIFICATION_REGISTRY } from "../src/notifications";
const src = (p: string) => readFileSync(p, "utf8");
describe("notifications complete (Batch 2: one registry, two toggles)", () => {
  test("two toggles only; mandatory cannot be turned off", () => {
    expect(Object.keys(DEFAULT_PREFS).sort()).toEqual(["announcements", "daily_summary"]);
    expect(prefsAllow({ daily_summary: false, announcements: false }, "transactional")).toBe(true);
    expect(prefsAllow({ daily_summary: false, announcements: true }, "daily_summary")).toBe(false);
    expect(prefsAllow({ daily_summary: false, announcements: true }, "announcements")).toBe(true);
    // Legacy category names map onto the two toggles.
    expect(prefsAllow({ daily_summary: false, announcements: true }, "comments")).toBe(false);
  });
  test("registry: every kind one row, lanes locked", () => {
    expect(Object.keys(NOTIFICATION_REGISTRY).sort()).toEqual([
      "announcement", "comment", "event", "level_up", "like", "mention",
      "moderation", "plan", "quest_review", "system", "team",
    ]);
    expect(NOTIFICATION_REGISTRY.moderation.lane).toBe("mandatory");
    expect(NOTIFICATION_REGISTRY.plan.lane).toBe("mandatory");
    expect(NOTIFICATION_REGISTRY.comment.lane).toBe("summary");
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
    expect(src("plugins/community/src/schema.ts")).toContain("SCHEMA_VERSION = 45");
    for (const f of ["feed", "member-mentions", "gamification", "admin-team",
      "members", "tiers", "store", "referral", "payment-adapter"]) {
      const s = src(`plugins/community/src/${f}.ts`);
      expect(s).not.toContain('import("./email")');
      expect(s).not.toContain('import("./notifications")');
    }
  });
  test("mandatory + money wiring present", () => {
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

describe("Batch 3: summary kinds + event cancel mandatory", () => {
  test("summary carries exactly the registry summary lane", async () => {
    const { SUMMARY_KINDS } = await import("../src/email");
    const summaryLane = Object.entries(NOTIFICATION_REGISTRY)
      .filter(([, r]) => r.lane === "summary").map(([k]) => k).sort();
    expect([...SUMMARY_KINDS].sort()).toEqual(summaryLane);
  });
  test("event cancelled/changed is mandatory to RSVP going", () => {
    const events = src("plugins/community/src/events.ts");
    expect(events).toContain('lane: "mandatory"');
    expect(events).toContain("event_cancelled");
    expect(events).toContain("r.status = 'going'");
    const manage = src("plugins/community/src/manage-routes.ts");
    expect(manage).toContain("enqueueManageEmail");
    expect(manage).not.toContain("JOIN NOW");
  });
});
