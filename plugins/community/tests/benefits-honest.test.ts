// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { derivedBenefits, supplementaryBenefits, tierInputSchema, type ResourceGateRow } from "../src/rules";

const now = new Date("2026-12-15T00:00:00Z");
const rows: ResourceGateRow[] = [
  { kind: "event", id: "e-old", title: "Past Live", gate_tier: "premium", gate_level: 0, ends_at: "2026-12-01T00:00:00Z" },
  { kind: "event", id: "e-new", title: "Next Live", gate_tier: "premium", gate_level: 0, ends_at: "2027-01-01T00:00:00Z" },
  { kind: "category", id: "c1", title: "Premium Lounge", gate_tier: "premium", gate_level: 0 },
  { kind: "post", id: "p-inherit", title: "In lounge", gate_tier: "premium", gate_level: 0, stored_gate_tier: null },
  { kind: "post", id: "p-explicit", title: "Premium post", gate_tier: "premium", gate_level: 0, stored_gate_tier: "premium" },
  { kind: "course", id: "co1", title: "Foundations", gate_tier: "premium", gate_level: 0 },
  { kind: "lesson", id: "l-in", title: "Inside lesson", gate_tier: "premium", gate_level: 0, parent_gate_tier: "premium" },
  { kind: "lesson", id: "l-vip", title: "VIP lesson", gate_tier: "vip", gate_level: 3, parent_gate_tier: "premium" },
];

describe("benefits honest", () => {
  test("past events, inherited posts, in-course lessons not double-counted", () => {
    const b = derivedBenefits(rows, now);
    expect(b.premium.counts).toMatchObject({ event: 1, post: 1, course: 1, lesson: 0 });
    expect(b.premium.names.event.join(" ")).not.toContain("Past Live");
    expect("lines" in b.premium).toBe(false);
    expect(b.vip.counts.lesson).toBe(1);
  });
  test("level-gated resources are flagged for planBenefitLines", () => {
    const b = derivedBenefits(rows, now);
    expect(b.vip.names.lesson).toContain("VIP lesson (Level 3)");
    expect(b.vip.levelGated?.lesson).toBe(true);
  });
  test("supplementary text cleaned, capped, deduped vs derived", () => {
    expect(supplementaryBenefits("✓ Priority support\npriority support\n- 1 course included: Foundations", ["1 course included: Foundations"]))
      .toEqual(["Priority support"]);
    expect(supplementaryBenefits(Array(12).fill("x").map((_, i) => `line ${i}`).join("\n"))).toHaveLength(8);
  });
  test("tier input accepts recap cadence + recap benefit category", () => {
    expect(tierInputSchema.safeParse({ action: "update",
      recap_cadence: "weekly", benefit_hidden: ["recap"] }).success).toBe(true);
    expect(tierInputSchema.safeParse({ action: "update",
      recap_cadence: "monthly" }).success).toBe(false);
  });
  test("tier input rejects bloated benefit text", () => {
    expect(tierInputSchema.safeParse({ action: "update", benefits: Array(9).fill("a").join("\n") }).success).toBe(false);
    expect(tierInputSchema.safeParse({ action: "update", benefits: "x".repeat(121) }).success).toBe(false);
    expect(tierInputSchema.safeParse({ action: "update", benefits: "Priority support" }).success).toBe(true);
  });
});
