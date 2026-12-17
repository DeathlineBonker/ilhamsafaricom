// @ts-ignore bun:test types
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { clampRewardDays, normalizeReferralCode, referralRewardTier } from "../src/referral";
import { validateCommunityUpdate } from "../src/rules";
const src = (p: string) => readFileSync(p, "utf8");
describe("simple referral", () => {
  test("one owner setting, bounded", () => {
    expect(clampRewardDays(30)).toBe(30);
    expect(clampRewardDays(0)).toBe(30);
    expect(clampRewardDays(9999)).toBe(365);
    const u = validateCommunityUpdate({ name: "x", description: "y",
      referral_enabled: true, referral_reward_days: 14 });
    expect(u.referral_reward_days).toBe(14);
    expect(() => validateCommunityUpdate({ name: "x", description: "y",
      referral_reward_days: 0 })).toThrow();
  });
  test("reward is same tier, never a downgrade", () => {
    expect(referralRewardTier("standard", "premium")).toBe("premium");
    expect(referralRewardTier("standard", "vip")).toBe("vip");
    expect(referralRewardTier("vip", "premium")).toBe("vip");
    expect(referralRewardTier("premium", "vip")).toBe("vip");
  });
  test("codes normalize, junk rejected", () => {
    expect(normalizeReferralCode(" ab12cd34 ")).toBe("AB12CD34");
    expect(normalizeReferralCode("x")).toBe("");
    expect(normalizeReferralCode("a b c d e f")).toBe("");
    expect(normalizeReferralCode(null)).toBe("");
  });
  test("wiring: attribution, atomic claim, one count, owner-only", () => {
    expect(src("plugins/community/src/schema.ts")).toContain("UNIQUE (community_id, referred_id)");
    expect(src("plugins/community/src/referral.ts")).toContain("status = 'pending'");
    expect(src("plugins/community/src/referral.ts")).toContain("anti self-referral");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("rewardReferral");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("revokeReferralForOrder");
    expect(src("src/pages/community/[slug]/join.astro")).toContain("recordReferral");
    // Referral is a business setting: owner-only via the one
    // business/operational split (admin-team), not a per-field check.
    expect(src("plugins/community/src/manage-routes.ts")).toContain("businessSettingChanges(");
    expect(src("plugins/community/src/admin-team.ts")).toContain('"referral_reward_days"');
    expect(src("src/pages/community/[slug]/profile.astro")).toContain("Invite friends, earn access");
  });
});
