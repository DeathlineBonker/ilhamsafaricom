// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
describe("manual loop + notifications", () => {
  test("proof is cashier-owned; community upload refuses purpose=proof", () => {
    expect(src("plugins/payment/src/PayPage.astro")).not.toContain("I have paid");
    expect(src("plugins/payment/src/PaymentDesk.tsx")).toContain("View proof");
    expect(src("plugins/payment/src/PaymentDesk.tsx")).toContain("Confirm payment received");
    const up = src("src/pages/api/community/upload.ts");
    expect(up).not.toContain("community/private/proof/");
    expect(up).toContain("Payment proof is uploaded on the payment page.");
  });
  test("member plan bell + outcome line; quest/moderation/category mail", () => {
    expect(src("plugins/community/src/payment-adapter.ts")).not.toContain("notifyPlanActive");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("outcomeLine");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("plan is active");
    expect(src("plugins/community/src/gamification.ts")).toContain("notifyEvent");
    expect(src("plugins/community/src/feed.ts")).toContain("notifyEvent");
    expect(src("plugins/community/src/feed.ts")).not.toContain("notifyCategorySubscribers");
    expect(src("plugins/community/src/email.ts")).toContain("gatedMembers");
  });
  test("announcement UI + two-toggle prefs", () => {
    expect(src("src/pages/community/[slug]/index.astro")).toContain("email_members");
    // Prefs toggles live in Settings panel; notifications page is list only.
    const layout = src("src/layouts/CommunityLayout.astro");
    expect([...layout.matchAll(/data-cm-pref="([a-z_]+)"/g)].map((m) => m[1]))
      .toEqual(["daily_summary", "announcements"]);
    expect(src("src/pages/community/[slug]/notifications.astro")).not.toContain("data-pref");
    expect(src("plugins/community/src/schema.ts")).toContain("SCHEMA_VERSION = 45");
  });
});
