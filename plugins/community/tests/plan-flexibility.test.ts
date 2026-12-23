// @ts-ignore bun:test types
import { describe, expect, test } from "bun:test";
import { availablePlanPeriods, gateOfferTruthFrom, soldPlanSlots, upgradeTargetTier, visiblePlanSlots } from "../src/rules";

const tiers = (vip: number, premium = 1, standard = 1) => [
  { slot: "standard" as const, active: standard },
  { slot: "premium" as const, active: premium },
  { slot: "vip" as const, active: vip },
];
const offer = (tier: "premium" | "vip", days: number | null) =>
  ({ tier, duration_days: days, price_idr: 49000, active: 1 });
const both = [offer("premium", 30), offer("vip", 30)];

describe("plan flexibility (Batch I: sold = active + priced offer)", () => {
  test("VIP off: only Standard + Premium sold and shown", () => {
    expect(soldPlanSlots(tiers(0), both)).toEqual(["premium"]);
    expect(visiblePlanSlots(tiers(0), both, "standard")).toEqual(["standard", "premium"]);
  });
  test("active tier without a priced offer is not sold and not shown", () => {
    // The Henry screenshot: Premium active, no lifetime offer —
    // sold only while some priced offer exists at all.
    expect(soldPlanSlots(tiers(1), [offer("vip", null)])).toEqual(["vip"]);
    expect(visiblePlanSlots(tiers(1), [offer("vip", null)], "standard"))
      .toEqual(["standard", "vip"]);
    expect(soldPlanSlots(tiers(1), [])).toEqual([]);
    expect(visiblePlanSlots(tiers(1), [], "standard")).toEqual(["standard"]);
    // Inactive or free offers do not make a tier sold.
    expect(soldPlanSlots(tiers(1), [{ ...offer("premium", 30), active: 0 },
      { ...offer("vip", 30), price_idr: 0 }])).toEqual([]);
  });
  test("grandfathered member keeps own card, not sold", () => {
    expect(visiblePlanSlots(tiers(0), both, "vip")).toEqual(["standard", "premium", "vip"]);
    expect(visiblePlanSlots(tiers(0), both, "standard", "vip")).toContain("vip");
    expect(soldPlanSlots(tiers(0), both)).not.toContain("vip");
    // Own unsold current plan stays visible for its status pill.
    expect(visiblePlanSlots(tiers(1), [], "premium")).toEqual(["standard", "premium"]);
  });
  test("paid-only community hides Standard; own Standard stays", () => {
    expect(visiblePlanSlots(tiers(1, 1, 0), both, null)).toEqual(["premium", "vip"]);
    expect(visiblePlanSlots(tiers(1, 1, 0), both, "standard")).toContain("standard");
    expect(visiblePlanSlots(tiers(1, 1, 0), both, "premium", "standard")).toContain("standard");
  });
  test("buyable truth is the sold definition (one owner in rules)", () => {
    const truth = gateOfferTruthFrom(tiers(1), [offer("vip", null)]);
    expect(truth).toEqual({ freeJoin: true, buyable: ["vip"], cheapestBuyable: "vip" });
    expect(upgradeTargetTier("standard", truth)).toBe("vip");
    expect(gateOfferTruthFrom(tiers(1, 1, 0), both).freeJoin).toBe(false);
    expect(gateOfferTruthFrom(tiers(1), []).buyable).toEqual([]);
  });
  test("lifetime/annual only while an offer exists", () => {
    expect(availablePlanPeriods([offer("premium", 30)], ["premium"]).map((p) => p.key))
      .toEqual(["monthly"]);
    expect(availablePlanPeriods([offer("premium", 365), offer("premium", null)], ["premium"]).map((p) => p.key))
      .toEqual(["annual", "lifetime"]);
  });
  test("retired slot offers do not resurrect a period", () => {
    expect(availablePlanPeriods([offer("premium", 30), offer("vip", null)], ["premium"]).map((p) => p.key))
      .toEqual(["monthly"]);
  });
  test("inactive or free offers do not count", () => {
    expect(availablePlanPeriods([{ ...offer("premium", 365), active: 0 },
      { ...offer("premium", null), price_idr: 0 }], ["premium"])).toEqual([]);
  });
});
