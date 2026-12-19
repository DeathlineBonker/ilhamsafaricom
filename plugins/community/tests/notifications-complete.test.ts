// @ts-ignore bun:test types
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { DEFAULT_PREFS, prefsAllow } from "../src/email";
const src = (p: string) => readFileSync(p, "utf8");
describe("notifications complete", () => {
  test("categories split + transactional bypass", () => {
    expect(prefsAllow({ ...DEFAULT_PREFS, announcements: false }, "events")).toBe(true);
    expect(prefsAllow({ ...DEFAULT_PREFS, email_all: false }, "transactional")).toBe(true);
    expect(prefsAllow({ ...DEFAULT_PREFS, level_up: false }, "level_up")).toBe(false);
  });
  test("mandatory + admin wiring present", () => {
    expect(src("plugins/community/src/members.ts")).toContain("member_banned");
    expect(src("plugins/community/src/admin-team.ts")).toContain("moderator_assigned");
    expect(src("plugins/community/src/payment-adapter.ts")).not.toContain("order_created"); // cashier email = payment
    // One door per domain: community sends no money email; seller
    // returns an outcome line, payment owns proof-alert + receipt.
    expect(src("plugins/community/src/payment-adapter.ts")).not.toContain("notifyPlanActive");
    expect(src("plugins/community/src/payment-adapter.ts")).not.toContain("notifyAdminPaymentProof");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("outcomeLine");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("paymentAlertRecipients");
    expect(src("plugins/payment/src/orders.ts")).toContain('"proof-alert"');
    expect(src("plugins/community/src/email.ts")).not.toContain("notifyAdminPaymentProof");
    expect(src("plugins/community/src/feed.ts")).toContain("queue_pending");
    expect(src("plugins/community/src/gamification.ts")).toContain("notifyLevelUp");
    expect(src("plugins/community/src/email.ts")).toContain("moderatorRecipients");
    expect(src("plugins/community/src/schema.ts")).toContain("SCHEMA_VERSION = 42");
  });
});
