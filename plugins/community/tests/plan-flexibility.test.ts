// @ts-ignore bun:test types
import { describe, expect, test } from "bun:test";
import { availablePlanPeriods, soldPlanSlots, visiblePlanSlots } from "../src/rules";

const tiers = (vip: number, premium = 1) => [
  { slot: "standard" as const, active: 1 },
  { slot: "premium" as const, active: premium },
  { slot: "vip" as const, active: vip },
];
const offer = (tier: "premium" | "vip", days: number | null) =>
  ({ tier, duration_days: days, price_idr: 49000, active: 1 });

describe("plan flexibility", () => {
  test("VIP off: only Standard + Premium sold and shown", () => {
    expect(soldPlanSlots(tiers(0))).toEqual(["premium"]);
    expect(visiblePlanSlots(tiers(0), "standard")).toEqual(["standard", "premium"]);
  });
  test("grandfathered VIP member keeps card, not sold", () => {
    expect(visiblePlanSlots(tiers(0), "vip")).toEqual(["standard", "premium", "vip"]);
    expect(visiblePlanSlots(tiers(0), "standard", "vip")).toContain("vip");
    expect(soldPlanSlots(tiers(0))).not.toContain("vip");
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
