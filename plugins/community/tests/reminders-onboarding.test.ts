// Architecture reason (mega P2): reminder sweep dedupe + gate + cron wiring; retained locks pin the sweep wiring.
// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
describe("stage 5 reminders onboarding", () => {
  test("event reminder sweep deduped, gate-checked, cron-wired", () => {
    const e = src("plugins/community/src/email.ts");
    expect(e).toContain("sweepEventReminders");
    expect(e).toContain("event-reminder:${window}:${eventId}");
    expect(e).toContain("gatedMembers(undefined, e.gate_tier, e.gate_level)");
    expect(src("plugins/community/src/plugin.ts")).toContain("sweepEventReminders()");
  });
  test("no welcome banner on feed; composer picks a category", () => {
    expect(src("src/pages/api/community/feed.ts")).not.toContain("complete-onboarding");
    expect(src("src/pages/community/[slug]/join.astro")).not.toContain("welcome=1");
    const feed = src("src/pages/community/[slug]/index.astro");
    expect(feed).not.toContain("Welcome in!");
    expect(feed).not.toContain("Audience");
    expect(feed).toContain('name="category_slug"');
  });
  test("money/access in-app notifications", () => {
    const a = src("plugins/community/src/payment-adapter.ts");
    expect(a).toContain("plan is scheduled"); // honest scheduled vs active promise
    expect(a).toContain("plan is active");
    expect(a).toContain("Transfer proof not accepted");
    expect(a).toContain("order was refunded");
  });
});

describe("Batch 3: reminders into summary, catch-up windows", () => {
  test("event/tier reminders are bell-only summary lane", () => {
    const e = src("plugins/community/src/email.ts");
    // No exact-24h slice that a cron outage loses forever.
    expect(e).not.toContain("`+${days - 1} days`");
    expect(e).toContain("ORDER BY e.starts_at ASC LIMIT 500");
    expect(e).toContain('lane: days === 1 ? "mandatory" : "summary"');
  });
});
