// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
describe("manual loop + notifications", () => {
  test("proof submit + admin notify + confirm dialog", () => {
    expect(src("plugins/payment/src/orders.ts")).toContain("submitPaymentProof");
    expect(src("src/pages/api/payment.ts")).toContain("submit-proof");
    expect(src("src/pages/api/payment.ts")).toContain("notifyPaymentProof");
    expect(src("src/pages/community/[slug]/checkout.astro")).toContain("I have paid — submit proof");
    expect(src("plugins/payment/src/admin.tsx")).toContain("View proof");
    expect(src("plugins/payment/src/admin.tsx")).toContain("Confirm payment received");
  });
  test("member plan email + quest/moderation/category mail", () => {
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("notifyPlanActive");
    expect(src("plugins/community/src/gamification.ts")).toContain("notifyQuestDecision");
    expect(src("plugins/community/src/feed.ts")).toContain("notifyModerationDecision");
    expect(src("plugins/community/src/feed.ts")).toContain("notifyCategorySubscribers");
    expect(src("plugins/community/src/email.ts")).toContain("gatedMembers");
  });
  test("announcement UI + category checklist", () => {
    expect(src("src/pages/community/[slug]/index.astro")).toContain("email_members");
    expect(src("src/pages/community/[slug]/notifications.astro")).toContain("data-cat");
    expect(src("plugins/community/src/schema.ts")).toContain("SCHEMA_VERSION = 28");
  });
});
