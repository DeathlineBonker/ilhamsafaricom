// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  communityReadableBy, effectiveGate, gateLabel, isPaidTier,
  isPrivateCommunity, isPublicCommunity, isPublicGate,
  normalizeGateTierAlias, resolveGate, standardGateSqlClause,
  type GateActor,
} from "../src/rules";

const visitor: GateActor = { loggedIn: false, activeMember: false, tier: "standard", level: 1 };
const standard: GateActor = { loggedIn: true, activeMember: true, tier: "standard", level: 1 };
const premium: GateActor = { ...standard, tier: "premium" };
const vip: GateActor = { ...standard, tier: "vip", level: 9 };
const course = (gate_tier: string, gate_level = 0) =>
  ({ gate_tier, gate_level, gate_mode: "custom" });

describe("conversion gate", () => {
  test("free course passes visitor, member course asks signup", () => {
    expect(resolveGate([course("free")], visitor).allowed).toBe(true);
    expect(resolveGate([course("member")], visitor).denyReason).toBe("login");
    expect(resolveGate([course("member")],
      { ...visitor, loggedIn: true }).denyReason).toBe("join");
    expect(resolveGate([course("member")], standard).allowed).toBe(true);
  });
  test("tier deny reasons name the exact upgrade; entitled see none", () => {
    expect(resolveGate([course("premium")], standard).denyReason).toBe("tier:premium");
    expect(resolveGate([course("vip")], premium).denyReason).toBe("tier:vip");
    expect(resolveGate([course("premium")], premium).allowed).toBe(true);
    expect(resolveGate([course("vip")], vip).denyReason).toBeNull();
  });
  test("level gate after tier, with level deny reason", () => {
    expect(resolveGate([course("member", 3)], standard).denyReason).toBe("level:3");
    expect(resolveGate([course("member", 3)], { ...standard, level: 3 }).allowed).toBe(true);
  });
  test("inheritance: lesson custom wins, else module, else course", () => {
    const inherit = { gate_tier: null, gate_level: 0, gate_mode: "inherit" };
    expect(effectiveGate([course("premium"), inherit, inherit]).tier).toBe("premium");
    expect(effectiveGate([course("premium"), course("vip"), inherit]).tier).toBe("vip");
    expect(effectiveGate([course("premium"), inherit, course("free")]).tier).toBe("free");
    // D6: gate_tier is the only audience; unset defaults to member
    expect(effectiveGate([{ gate_tier: "premium" }]).tier).toBe("premium");
    expect(effectiveGate([{ gate_tier: null }]).tier).toBe("member");
  });
  test("staff and override bypass any gate", () => {
    expect(resolveGate([course("vip", 9)], { ...standard, staff: true }).allowed).toBe(true);
    expect(resolveGate([course("vip", 9)], { ...standard, override: true }).allowed).toBe(true);
  });
  test("labels", () => {
    expect(gateLabel({ tier: "free", level: 0 })).toBe("Free");
    expect(gateLabel({ tier: "premium", level: 3 })).toBe("Premium · Level 3");
  });
});

describe("access-owner predicates (tier one owner)", () => {
  test("paid/public/private/alias answers live in one place", () => {
    expect(isPaidTier("premium")).toBe(true);
    expect(isPaidTier("vip")).toBe(true);
    expect(isPaidTier("standard")).toBe(false);
    expect(isPaidTier("member")).toBe(false);
    expect(isPaidTier(null)).toBe(false);
    expect(isPublicGate({ tier: "free", level: 0 })).toBe(true);
    expect(isPublicGate({ tier: "free", level: 2 })).toBe(false);
    expect(isPublicGate({ tier: "member", level: 0 })).toBe(false);
    expect(isPrivateCommunity({ visibility: "private" })).toBe(true);
    expect(isPrivateCommunity("public")).toBe(false);
    expect(isPublicCommunity({ visibility: "public" })).toBe(true);
    expect(isPublicCommunity(null)).toBe(false);
    expect(normalizeGateTierAlias("standard")).toBe("member");
    expect(normalizeGateTierAlias("premium")).toBe("premium");
    expect(normalizeGateTierAlias(null)).toBeNull();
    expect(standardGateSqlClause("c.gate_tier")).toContain("'standard'");
  });
  test("readable-by door: private needs active member, staff bypass", () => {
    const priv = { visibility: "private", join_mode: "open" };
    const pub = { visibility: "public", join_mode: "open" };
    expect(communityReadableBy(pub, null, null)).toBe(true);
    expect(communityReadableBy(priv, null, null)).toBe(false);
    expect(communityReadableBy(priv, null, "active")).toBe(true);
    expect(communityReadableBy(priv, null, "banned")).toBe(false);
  });
  // Grace / pending downgrade reach resolveGate as the EFFECTIVE
  // tier (effectiveTierSql/gateContext materialize the plan); the
  // gate answer must follow that tier, never the stored raw one.
  test("grace premium and pending-downgrade premium still open", () => {
    const grace = { ...premium }; // expired yesterday, read-only grace
    const pending = { ...premium }; // downgrade starts next month
    expect(resolveGate([course("premium")], grace).allowed).toBe(true);
    expect(resolveGate([course("premium")], pending).allowed).toBe(true);
    expect(resolveGate([course("vip")], grace).allowed).toBe(false);
  });
});

import { gateOfferTruthFrom, questForViewer, upgradeTargetTier } from "../src/gamification";
import { readFileSync } from "node:fs";

describe("Batch M gate honesty", () => {
  const tiers = (standard: number, premium: number, vip: number) => [
    { slot: "standard", active: standard },
    { slot: "premium", active: premium },
    { slot: "vip", active: vip },
  ];
  test("buyable needs active tier AND priced active offer", () => {
    const truth = gateOfferTruthFrom(tiers(1, 1, 1), [
      { tier: "premium", price_idr: 49000, active: 1 },
    ]);
    expect(truth.buyable).toEqual(["premium"]);
    expect(truth.freeJoin).toBe(true);
    const unsold = gateOfferTruthFrom(tiers(0, 1, 1), [
      { tier: "vip", price_idr: 99000, active: 0 },
    ]);
    expect(unsold.buyable).toEqual([]);
    expect(unsold.freeJoin).toBe(false);
  });
  test("upgrade target never promotes unsold tier, may skip it", () => {
    const vipOnly = gateOfferTruthFrom(tiers(1, 1, 1), [
      { tier: "vip", price_idr: 99000, active: 1 },
    ]);
    expect(upgradeTargetTier("standard", vipOnly)).toBe("vip");
    expect(upgradeTargetTier("premium", vipOnly)).toBe("vip");
    const none = gateOfferTruthFrom(tiers(1, 1, 1), []);
    expect(upgradeTargetTier("standard", none)).toBeNull();
    expect(upgradeTargetTier("premium", none)).toBeNull();
    expect(upgradeTargetTier("vip", vipOnly)).toBeNull();
  });
  test("locked quest is title only: description redacted", () => {
    const q = { title: "T", description: "SECRET", description_pt: "[]" };
    expect(questForViewer(q, false).description).toBe("");
    expect(questForViewer(q, false).description_pt).toBeNull();
    expect(questForViewer(q, true).description).toBe("SECRET");
  });
  test("surfaces consume offer truth, no hardcoded Join free CTA", () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    const quests = read("../../../src/pages/community/[slug]/quests.astro");
    expect(quests).not.toContain(">Join free to start<");
    // Pola A: guest Join lives once in the shell per viewport;
    // a per-quest Join CTA duplicated it on every card.
    expect(quests).not.toContain("Join free to start");
    expect(quests).not.toContain("joinQuestLabel");
    expect(quests).not.toContain("to start</a>");
    const layout = read("../../../src/layouts/CommunityLayout.astro");
    expect(layout).not.toContain("isMember && !showUpgrade");
    const members = read("../../../src/pages/community/[slug]/members.astro");
    expect(members).not.toContain('ctaLabel="Join free"');
    const profile = read("../../../src/pages/community/[slug]/profile.astro");
    expect(profile.includes("Not a member yet")).toBe(true);
  });
});
