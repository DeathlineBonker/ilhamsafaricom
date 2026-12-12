// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  effectiveGate, gateLabel, resolveGate, truncateTextPreview, truncateTiptapPreview,
  type GateActor,
} from "../src/rules";

const visitor: GateActor = { loggedIn: false, activeMember: false, tier: "standard", level: 1 };
const standard: GateActor = { loggedIn: true, activeMember: true, tier: "standard", level: 1 };
const premium: GateActor = { ...standard, tier: "premium" };
const vip: GateActor = { ...standard, tier: "vip", level: 9 };
const course = (gate_tier: string, gate_level = 0) =>
  ({ gate_tier, gate_level, gate_mode: "custom", required_tier: "standard" });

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
    // legacy course without gate columns: required_tier fallback
    expect(effectiveGate([{ required_tier: "premium" }]).tier).toBe("premium");
    expect(effectiveGate([{ required_tier: "standard" }]).tier).toBe("member");
  });
  test("staff and override bypass any gate", () => {
    expect(resolveGate([course("vip", 9)], { ...standard, staff: true }).allowed).toBe(true);
    expect(resolveGate([course("vip", 9)], { ...standard, override: true }).allowed).toBe(true);
  });
  test("labels", () => {
    expect(gateLabel({ tier: "free", level: 0 })).toBe("Free");
    expect(gateLabel({ tier: "premium", level: 3 })).toBe("Premium · Level 3");
  });
  test("preview truncation never ships the full body", () => {
    const doc = { type: "doc", content: Array.from({ length: 10 }, (_, i) => ({ type: "paragraph", i })) };
    const preview = truncateTiptapPreview(doc);
    expect(preview.content.length).toBe(3); // 30%
    expect(preview.content).not.toContainEqual({ type: "paragraph", i: 9 });
    expect(truncateTiptapPreview({ content: [1, 2] }).content.length).toBe(1);
    expect(truncateTextPreview("x".repeat(100)).length).toBe(30);
  });
});
