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
    // Count lines are the buyer promise (exact); the feed line is an
    // output invariant — present once, wording free.
    const standard = planBenefitLines("standard", d);
    expect(standard.slice(0, 2)).toEqual(["100 free courses", "7 categories"]);
    expect(standard).toHaveLength(3);
    expect(standard[2]).toMatch(/feed access/i);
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
    // Level note invariant: exact count + a higher-levels marker,
    // appearing once across the whole output.
    expect(premium[1]).toContain("1 Premium course");
    expect(premium[1]).toMatch(/higher levels/);
    expect(premium.join(" ").match(/higher levels/g)).toHaveLength(1);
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
    // Manual never replaces system lines, and a manual line restating
    // a system line is dropped instead of shown twice.
    const dup = planBenefitLines("premium", d, { manual: "All Premium courses" });
    expect(dup).toContain("2 Premium courses");
    expect(dup).not.toContain("All Premium courses");
  });

  test("manual duplicates of system lines dedupe, real extras stay", () => {
    const d = derivedBenefits([
      ...rows("course", "member", 1), ...rows("course", "premium", 1),
      ...rows("course", "vip", 1), ...rows("category", "free", 7),
    ]);
    // Manual restating the feed line dedupes in either spelling
    // (legacy owner copy included); real extras stay.
    for (const spelling of ["Community feed access", "Feed access"]) {
      const out = planBenefitLines("standard", d, {
        manual: `${spelling}\nWeekly public lesson`,
      });
      expect(out.slice(0, 2)).toEqual(["1 free course", "7 categories"]);
      expect(out.filter((l) => /feed access/i.test(l))).toHaveLength(1);
      expect(out[out.length - 1]).toBe("Weekly public lesson");
    }
    expect(planBenefitLines("premium", d, {
      manual: "All Premium courses\nCommunity feed access\nPrivate Premium chat",
    })).toEqual([
      "Everything in Standard", "1 Premium course", "Private Premium chat",
    ]);
    expect(planBenefitLines("vip", d, {
      manual: "All courses included\nAll Premium courses\n1-on-1 monthly call",
    })).toEqual([
      "Everything in Premium", "1 VIP course", "1-on-1 monthly call",
    ]);
    // Hidden system category: the manual line is the only promise, kept.
    expect(planBenefitLines("premium", d, {
      hidden: ["courses"], manual: "All Premium courses",
    })).toContain("All Premium courses");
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

  test("recap cadence line per plan; hidden category removes it", () => {
    const d = derivedBenefits(rows("course", "premium", 1));
    d.standard.recapCadence = "none";
    d.premium.recapCadence = "weekly";
    d.vip.recapCadence = "daily";
    expect(planBenefitLines("standard", d).join(" "))
      .not.toContain("email recap");
    expect(planBenefitLines("premium", d)).toContain("Weekly email recap");
    expect(planBenefitLines("vip", d)).toContain("Daily email recap");
    expect(planBenefitLines("premium", d, { hidden: ["recap"] }))
      .not.toContain("Weekly email recap");
    // Same cadence as the plan below rides "Everything in …" once.
    d.vip.recapCadence = "weekly";
    expect(planBenefitLines("vip", d)).not.toContain("Weekly email recap");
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
