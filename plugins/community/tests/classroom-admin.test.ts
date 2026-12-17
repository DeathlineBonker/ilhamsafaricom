// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { movedOrder } from "../src/classroom";

describe("movedOrder", () => {
  test("moves down and up", () => {
    expect(movedOrder(["a", "b", "c"], "a", "down")).toEqual(["b", "a", "c"]);
    expect(movedOrder(["a", "b", "c"], "c", "up")).toEqual(["a", "c", "b"]);
  });
  test("edges stay put", () => {
    expect(movedOrder(["a", "b"], "a", "up")).toEqual(["a", "b"]);
    expect(movedOrder(["a", "b"], "b", "down")).toEqual(["a", "b"]);
    expect(movedOrder(["a"], "missing", "down")).toEqual(["a"]);
  });
});

import { clampPage, courseAdminWhere, escapeLike, fractionalOrder } from "../src/classroom";

describe("courseAdminWhere", () => {
  test("search covers title+description, escaped", () => {
    const { where, binds } = courseAdminWhere({ search: " 50%_off " });
    expect(where).toContain("LOWER(c.title) LIKE ?");
    expect(where).toContain("LOWER(c.description) LIKE ?");
    expect(binds[1]).toBe("%50\\%\\_off%");
    expect(binds[2]).toBe("%50\\%\\_off%");
  });
  test("status and tier filters", () => {
    const { where, binds } = courseAdminWhere({ status: "draft", tier: "vip" });
    expect(where).toContain("c.status = ?");
    expect(where).toContain("c.gate_tier = ?");
    expect(binds).toEqual([binds[0], "draft", "vip"]);
  });
  test("empty query is community only", () => {
    const { where, binds } = courseAdminWhere({});
    expect(where).toBe("c.community_id = ?");
    expect(binds).toHaveLength(1);
  });
});

describe("clampPage", () => {
  test("clamps into range", () => {
    expect(clampPage(1000, 1, 25)).toEqual({ page: 1, pages: 40 });
    expect(clampPage(1000, 999, 25)).toEqual({ page: 40, pages: 40 });
    expect(clampPage(0, 5, 25)).toEqual({ page: 1, pages: 1 });
    expect(clampPage(26, 2, 25)).toEqual({ page: 2, pages: 2 });
  });
});

describe("fractionalOrder", () => {
  test("midpoint and open ends", () => {
    expect(fractionalOrder(0, 1024)).toBe(512);
    expect(fractionalOrder(null, 1024)).toBe(0);
    expect(fractionalOrder(1024, null)).toBe(2048);
    expect(fractionalOrder(null, null)).toBe(0);
  });
  test("exhausted gap signals renormalize", () => {
    expect(fractionalOrder(1, 1)).toBeNull();
    expect(fractionalOrder(1, 1 + 1e-9)).toBeNull();
  });
});

describe("escapeLike", () => {
  test("escapes wildcards and backslash", () => {
    expect(escapeLike("a%b_c\\d")).toBe("a\\%b\\_c\\\\d");
  });
});

import { gateSetDetail } from "../src/classroom";
import {
  classroomInputSchema, effectiveGateWithSource, normalizeGateInput,
  tierSlotForGate,
} from "../src/rules";
import { canSetGate, canViewGates, capabilitiesFor } from "../src/admin-team";

describe("gate.set normalization (Stage 2)", () => {
  test("course is always custom; standard alias maps to member", () => {
    expect(normalizeGateInput("course", { gate_mode: "inherit", gate_tier: "free" }))
      .toEqual({ gate_tier: "free", gate_level: 0, gate_mode: "custom" });
    expect(normalizeGateInput("course", { gate_tier: "standard", gate_level: 2 }))
      .toEqual({ gate_tier: "member", gate_level: 2, gate_mode: "custom" });
    expect(normalizeGateInput("course", {}).gate_tier).toBe("member");
  });
  test("inheritance reset clears tier and level", () => {
    expect(normalizeGateInput("lesson", { gate_mode: "inherit", gate_tier: "vip", gate_level: 9 }))
      .toEqual({ gate_tier: null, gate_level: 0, gate_mode: "inherit" });
    expect(normalizeGateInput("module", { gate_mode: "custom", gate_tier: "premium", gate_level: 3 }))
      .toEqual({ gate_tier: "premium", gate_level: 3, gate_mode: "custom" });
  });
  test("level clamps to 0-9", () => {
    expect(normalizeGateInput("lesson", { gate_tier: "vip", gate_level: 42 }).gate_level).toBe(9);
    expect(normalizeGateInput("lesson", { gate_tier: "vip", gate_level: -3 }).gate_level).toBe(0);
  });
  test("tierSlotForGate (badge/filter slot)", () => {
    expect(tierSlotForGate("free")).toBe("standard");
    expect(tierSlotForGate("member")).toBe("standard");
    expect(tierSlotForGate("premium")).toBe("premium");
    expect(tierSlotForGate("vip")).toBe("vip");
    expect(tierSlotForGate(null)).toBe("standard");
  });
});

describe("gate.set permission + schema", () => {
  test("owner only sets gates; staff may view (capability truth C2)", () => {
    const actor = (role: number, isOwner = false) =>
      ({ userId: "u", role, isOwner, moderatorCategories: [] });
    expect(canSetGate(actor(10))).toBe(false);
    expect(canSetGate(actor(20))).toBe(false);
    expect(canSetGate(actor(50))).toBe(false);
    expect(canSetGate(actor(50, true))).toBe(true);
    expect(canViewGates(actor(10))).toBe(false);
    expect(canViewGates(actor(20))).toBe(true);
    expect(capabilitiesFor(actor(20))).toEqual(
      { canSetGate: false, canViewGates: true, canExportPii: false, canManageClassroom: false, canPaymentDesk: true, canPaymentRefund: false, canCashierSettings: false, canBroadcast: true, canBanPermanent: true });
    // §9.2/§9.3: an assigned moderator neither broadcasts nor bans
    // permanently (7-day category ban only).
    const mod = { userId: "u", role: 10, isOwner: false, moderatorCategories: ["cat1"] };
    expect(capabilitiesFor(mod).canBroadcast).toBe(false);
    expect(capabilitiesFor(mod).canBanPermanent).toBe(false);
    expect(capabilitiesFor(actor(40)).canManageClassroom).toBe(true);
  });
  test("schema accepts gate.set, rejects bad tier/level", () => {
    const ok = classroomInputSchema.parse({
      action: "gate.set", target: "module", target_id: "m1",
      gate_tier: "premium", gate_level: 3, gate_mode: "custom", apply_to_children: true,
    });
    expect(ok.gate_tier).toBe("premium");
    expect(() => classroomInputSchema.parse({
      action: "gate.set", target: "lesson", target_id: "l1", gate_level: 10,
    })).toThrow();
    expect(() => classroomInputSchema.parse({
      action: "gate.set", target: "lesson", target_id: "l1", gate_tier: "gold",
    })).toThrow();
  });
});

describe("effective gate source label + audit detail", () => {
  const course = { gate_tier: "premium", gate_level: 3, gate_mode: "custom" };
  const inherit = { gate_tier: null, gate_level: 0, gate_mode: "inherit" };
  test("source index names the ancestor the gate came from", () => {
    expect(effectiveGateWithSource([course, inherit, inherit]))
      .toEqual({ tier: "premium", level: 3, sourceIndex: 0 }); // from course
    expect(effectiveGateWithSource([course,
      { gate_tier: "vip", gate_level: 0, gate_mode: "custom" }, inherit]).sourceIndex).toBe(1);
    expect(effectiveGateWithSource([course, inherit,
      { gate_tier: "free", gate_level: 0, gate_mode: "custom" }]).sourceIndex).toBe(2);
  });
  test("audit detail is human-readable", () => {
    expect(gateSetDetail("module",
      { gate_tier: "premium", gate_level: 3, gate_mode: "custom" }, 4))
      .toBe("module gate -> Premium · Level 3 (+4 lessons)");
    expect(gateSetDetail("lesson",
      { gate_tier: null, gate_level: 0, gate_mode: "inherit" }))
      .toBe("lesson gate -> inherit");
  });
});
