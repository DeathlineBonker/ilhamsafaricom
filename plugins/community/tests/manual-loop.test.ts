// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
describe("manual loop + notifications", () => {
  test("proof is cashier-owned; community upload refuses purpose=proof", () => {
    expect(src("plugins/payment/src/PayPage.astro")).toContain("I have paid — submit proof");
    expect(src("plugins/community/src/admin/PaymentTab.tsx")).toContain("View proof");
    expect(src("plugins/community/src/admin/PaymentTab.tsx")).toContain("Confirm payment received");
    const up = src("src/pages/api/community/upload.ts");
    expect(up).not.toContain("community/private/proof/");
    expect(up).toContain("Payment proof is uploaded on the payment page.");
    expect(src("plugins/community/src/email.ts")).not.toContain("notifyPaymentProof");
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
    expect(src("plugins/community/src/schema.ts")).toContain("SCHEMA_VERSION = 37");
  });
});
