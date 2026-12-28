// Business reason (mega P2): referral reward only on real payment; behaviour asserted by value, retained locks pin attribution wiring.
// @ts-ignore bun:test types
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import {
  clampRewardDays, normalizeReferralCode, recordReferralOnAutoJoin,
  referralAttributionDue, referralRewardTier, rewardReferral,
} from "../src/referral";
import {
  INTENT_TTL_SECONDS, REFERRAL_TTL_SECONDS, decideLanding,
  foldReferralCookie, referralCookieOptions,
} from "../src/intent";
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
    // Pola A: one Invite door — Members INVITE opens the layout
    // Settings invite panel (link + referral stats); Profile
    // carries no second Invite copy.
    const profile = src("src/pages/community/[slug]/profile.astro");
    expect(profile).not.toContain("Invite friends");
    expect(profile).not.toContain('data-settings-open="invite"');
    expect(src("src/pages/community/[slug]/members.astro"))
      .toContain('data-settings-open="invite">INVITE</button>');
    const layout = src("src/layouts/CommunityLayout.astro");
    expect(layout).toContain('data-settings-panel="invite"');
    expect(layout).toContain("data-invite-stats");
    expect(layout).toContain("/join?ref=${ref.code}");
  });
});

describe("stage5: attribution survives the 30-minute intent", () => {
  test("referral window is 30 days, intent stays 30 minutes", () => {
    expect(REFERRAL_TTL_SECONDS).toBe(30 * 24 * 60 * 60);
    expect(INTENT_TTL_SECONDS).toBe(30 * 60);
    expect(referralCookieOptions(true)).toMatchObject(
      { path: "/", maxAge: REFERRAL_TTL_SECONDS, httpOnly: true,
        sameSite: "lax", secure: true });
    expect(referralCookieOptions(false).secure).toBe(false);
  });
  test("expired intent + 30-day cookie folds back to the invite", () => {
    // The bug: intent {} after >30 min, sdq_ref still present.
    expect(foldReferralCookie({}, "ab12cd34")).toEqual({ ref: "AB12CD34" });
    expect(foldReferralCookie({ returnTo: "/community/sdq/plans" }, "AB12CD34"))
      .toEqual({ returnTo: "/community/sdq/plans", ref: "AB12CD34" });
  });
  test("fresh intent ref wins over the older cookie; junk dropped", () => {
    expect(foldReferralCookie({ ref: "FRESH123" }, "OLDCODE1"))
      .toEqual({ ref: "FRESH123" });
    expect(foldReferralCookie({}, "not a code!")).toEqual({});
    expect(foldReferralCookie({}, null)).toEqual({});
    expect(foldReferralCookie({}, undefined)).toEqual({});
  });
  test("folded intent routes a signed-in non-member to attribution, not auto-join", () => {
    const intent = foldReferralCookie({}, "AB12CD34");
    expect(decideLanding({ role: 10, status: null, intent }))
      .toContain("/join?ref=AB12CD34");
    expect(decideLanding({ role: 10, status: "unknown", intent }))
      .toContain("/join?ref=AB12CD34");
    // Existing member / staff: no attribution route, stale code drops.
    expect(decideLanding({ role: 10, status: "active", intent }))
      .toBe("/community/sdq");
    expect(decideLanding({ role: 50, status: "active", intent }))
      .toBe("/community/sdq/manage");
  });
});

describe("stage5: auto-join attribution only for genuinely new members", () => {
  test("due matrix: brand-new + landed active + valid code only", () => {
    const due = (preStatus: string | null, postStatus: string | null,
      code: string | null = "AB12CD34") =>
      referralAttributionDue({ code, preStatus, postStatus });
    expect(due(null, "active")).toBe(true);
    // Already here in any form: never (re)attributed.
    for (const pre of ["active", "left", "banned", "removed"])
      expect(due(pre, "active")).toBe(false);
    // Join did not land: nothing to attribute yet.
    for (const post of [null, "banned", "left", "raid-paused", "removed"])
      expect(due(null, post)).toBe(false);
    expect(due(null, "active", null)).toBe(false);
    expect(due(null, "active", "junk!")).toBe(false);
  });
  test("recordReferralOnAutoJoin refuses non-new members without touching DB", async () => {
    await expect(recordReferralOnAutoJoin({
      code: "AB12CD34", userId: "u1",
      preStatus: "active", postStatus: "active",
    })).resolves.toBe(false);
    await expect(recordReferralOnAutoJoin({
      code: "AB12CD34", userId: "u1",
      preStatus: "left", postStatus: "active",
    })).resolves.toBe(false);
    await expect(recordReferralOnAutoJoin({
      code: null, userId: "u1", preStatus: null, postStatus: "active",
    })).resolves.toBe(false);
  });
});

describe("stage5: reward only when the friend pays", () => {
  test("standard (free) never rewards", async () => {
    await expect(rewardReferral("buyer1", "standard", "order1"))
      .resolves.toBe(false);
  });
  test("no join door pays a referral reward", () => {
    for (const f of [
      "src/pages/community/[slug]/join.astro",
      "src/pages/community/[slug]/sign-in.astro",
      "src/lib/identity.ts",
      "src/pages/api/community/feed.ts",
      "src/pages/api/community/plan.ts",
      "plugins/community/src/tiers.ts",
    ]) expect(src(f), f).not.toContain("rewardReferral(");
    for (const f of [
      "src/pages/community/[slug]/join.astro",
      "src/pages/community/[slug]/sign-in.astro",
    ]) {
      expect(src(f), f).not.toContain("60*60*24*30");
      expect(src(f), f).not.toContain("60 * 60 * 24 * 30");
    }
  });

});
