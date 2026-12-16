// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import {
  derivedBenefits, parseBenefitHidden, planBenefitLines,
  type ResourceGateRow,
} from "../src/rules";

const rows = (kind: ResourceGateRow["kind"], tier: string, n: number, level = 0): ResourceGateRow[] =>
  Array.from({ length: n }, (_, i) => ({
    kind, id: `${kind}-${tier}-${i}`, title: `${kind} ${i}`,
    gate_tier: tier, gate_level: level, status: "published",
  }));

describe("plan benefit summary", () => {
  test("scale: 100 free / 50 Premium / 20 VIP, one line each, no names", () => {
    const d = derivedBenefits([
      ...rows("course", "member", 100), ...rows("course", "premium", 50),
      ...rows("course", "vip", 20), ...rows("category", "free", 7),
    ]);
    expect(planBenefitLines("standard", d)).toEqual([
      "100 free courses", "7 categories", "Community feed access",
    ]);
    expect(planBenefitLines("premium", d)).toEqual([
      "Everything in Standard", "50 Premium courses",
    ]);
    expect(planBenefitLines("vip", d)).toEqual([
      "Everything in Premium", "20 VIP courses",
    ]);
  });

  test("singular, zero kinds hidden, level note once", () => {
    const d = derivedBenefits([
      ...rows("course", "member", 1), ...rows("course", "premium", 1, 3),
      ...rows("quest", "premium", 2, 2),
    ]);
    expect(planBenefitLines("standard", d)[0]).toBe("1 free course");
    const premium = planBenefitLines("premium", d);
    expect(premium).toContain("1 Premium course (some open at higher levels)");
    expect(premium).toContain("2 Premium quests");
    expect(premium.join(" ")).not.toContain("+1");
  });

  test("owner hides categories; manual is additional below system", () => {
    const d = derivedBenefits([
      ...rows("course", "member", 3), ...rows("course", "premium", 2),
      ...rows("category", "free", 7),
    ]);
    const lines = planBenefitLines("premium", d, {
      hidden: ["categories", "feed"],
      manual: "Private Premium chat\nTemplates library",
    });
    expect(lines).toEqual([
      "Everything in Standard", "2 Premium courses",
      "Private Premium chat", "Templates library",
    ]);
    // Manual never replaces system lines, even when it mentions courses.
    const dup = planBenefitLines("premium", d, { manual: "All Premium courses" });
    expect(dup).toContain("2 Premium courses");
    expect(dup[dup.length - 1]).toBe("All Premium courses");
  });

  test("quota/priority selectable; parse hidden is safe", () => {
    const d = derivedBenefits(rows("course", "premium", 1));
    d.premium.experience = ["Priority review"];
    expect(planBenefitLines("premium", d)).toContain("Priority review");
    expect(planBenefitLines("premium", d, { hidden: ["quota_priority"] }))
      .not.toContain("Priority review");
    expect(parseBenefitHidden('["courses","bogus","courses"]')).toEqual(["courses"]);
    expect(parseBenefitHidden("not json")).toEqual([]);
    expect(parseBenefitHidden(null)).toEqual([]);
  });

  test("premium not sold: VIP delta is vs Standard", () => {
    const d = derivedBenefits([
      ...rows("course", "member", 10), ...rows("course", "premium", 5),
      ...rows("course", "vip", 2),
    ]);
    expect(planBenefitLines("vip", d, { soldSlots: ["standard", "vip"] })).toEqual([
      "Everything in Standard", "7 VIP courses",
    ]);
  });
});
