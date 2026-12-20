// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  can, capabilityActorFromLegacy, isOwnerPerson,
  CAPABILITY_TABLE, type Capability, type Role,
} from "../src/capability";
import {
  banLimitDays, canExportPii, canModerateCategory, canSetGate,
  canViewGates, capabilitiesFor, isAdminActor, isModeratorActor,
  isStaffActor, type ActorContext,
} from "../src/admin-team";

const ROLES: Role[] = ["owner", "editor", "moderator", "member", "visitor"];

// Expected matrix: parity except classroom.manage — Henry decision
// 2026-12-17: classroom manager = EmDash Editor (40)+, generic staff
// (Contributor 20 / Author 30) excluded; editor keeps staff rows.
const EXPECTED: Record<Capability, Role[]> = {
  "business.decide": ["owner"],
  "tier.grant": ["owner"],
  "payment.refund": ["owner"],
  "payment.markPaid": ["owner", "editor", "moderator"],
  "classroom.manage": ["owner", "editor"],
  "quest.manage": ["owner", "editor"],
  "quest.review": ["owner", "editor", "moderator"],
  "gate.free": ["owner"],
  "gate.view": ["owner", "editor", "moderator"],
  "moderation.queue": ["owner", "editor", "moderator"],
  "member.ban": ["owner", "editor", "moderator"],
  "member.mute": ["owner", "editor", "moderator"],
  "broadcast": ["owner", "editor"],
  "member.manage": ["owner", "editor", "moderator"],
  "member.exportPii": ["owner"],
  "content.participate": ["owner", "editor", "moderator", "member"],
};

describe("capability table parity", () => {
  test("every capability x role matches the expected matrix", () => {
    for (const cap of Object.keys(EXPECTED) as Capability[])
      for (const role of ROLES)
        expect(can(role, cap)).toBe(EXPECTED[cap].includes(role));
  });

  test("table has no capability outside the expected set", () => {
    expect(Object.keys(CAPABILITY_TABLE).sort())
      .toEqual(Object.keys(EXPECTED).sort());
  });

  test("visitor can do nothing; member only participates", () => {
    for (const cap of Object.keys(EXPECTED) as Capability[]) {
      expect(can("visitor", cap)).toBe(false);
      expect(can("member", cap)).toBe(cap === "content.participate");
    }
  });

  test("can() accepts an actor object with category scopes", () => {
    const mod = { role: "moderator" as Role, categoryScopes: ["cat1"] };
    expect(can(mod, "moderation.queue")).toBe(true);
    expect(can(mod, "broadcast")).toBe(false);
  });
});

describe("one owner definition", () => {
  test("explicit equality only", () => {
    expect(isOwnerPerson("u1", "u1")).toBe(true);
    expect(isOwnerPerson("u2", "u1")).toBe(false);
  });

  test("no fallback when owner is unset or person is empty", () => {
    expect(isOwnerPerson("u1", null)).toBe(false);
    expect(isOwnerPerson("u1", undefined)).toBe(false);
    expect(isOwnerPerson("u1", "")).toBe(false);
    expect(isOwnerPerson("", "")).toBe(false);
    expect(isOwnerPerson(null, "u1")).toBe(false);
    expect(isOwnerPerson(undefined, undefined)).toBe(false);
  });
});

describe("legacy actor conversion + admin-team predicate parity", () => {
  const actor = (over: Partial<ActorContext> = {}): ActorContext => ({
    userId: "u1", role: 10, isOwner: false, moderatorCategories: [], ...over,
  });

  test("numeric role ladder maps to the one Role vocabulary", () => {
    expect(capabilityActorFromLegacy(actor({ isOwner: true })).role).toBe("owner");
    expect(capabilityActorFromLegacy(actor({ role: 50 })).role).toBe("editor");
    expect(capabilityActorFromLegacy(actor({ role: 40 })).role).toBe("editor");
    expect(capabilityActorFromLegacy(actor({ role: 30 })).role).toBe("moderator");
    expect(capabilityActorFromLegacy(actor({ role: 20 })).role).toBe("moderator");
    expect(capabilityActorFromLegacy(actor({ moderatorCategories: ["c1"] })).role).toBe("moderator");
    expect(capabilityActorFromLegacy(actor({ moderatorCategories: [""] })).role).toBe("moderator");
    expect(capabilityActorFromLegacy(actor()).role).toBe("member");
    expect(capabilityActorFromLegacy(actor({ role: 0 })).role).toBe("visitor");
    // Owner flag wins over a low numeric role; staff role wins over
    // a moderator assignment (staff are global).
    expect(capabilityActorFromLegacy(actor({ isOwner: true, role: 0 })).role).toBe("owner");
    expect(capabilityActorFromLegacy(actor({ role: 20, moderatorCategories: ["c1"] })).role).toBe("moderator");
    expect(capabilityActorFromLegacy(actor({ role: 20, moderatorCategories: ["c1"] })).categoryScopes).toContain("");
  });

  test("predicates keep pre-refactor answers", () => {
    const owner = actor({ isOwner: true, role: 0 });
    const admin = actor({ role: 50 });
    const staff = actor({ role: 20 });
    const mod = actor({ moderatorCategories: ["cat1"] });
    const member = actor();

    expect([owner, admin, staff, mod, member].map(isAdminActor))
      .toEqual([true, false, false, false, false]);
    expect([owner, admin, staff, mod, member].map(isStaffActor))
      .toEqual([true, true, true, false, false]);
    expect([owner, admin, staff, mod, member].map(isModeratorActor))
      .toEqual([true, true, true, true, false]);
    expect([owner, admin, staff, mod, member].map(canSetGate))
      .toEqual([true, false, false, false, false]);
    expect([owner, admin, staff, mod, member].map(canViewGates))
      .toEqual([true, true, true, false, false]);
    expect([owner, admin, staff, mod, member].map(canExportPii))
      .toEqual([true, false, false, false, false]);
    expect(capabilitiesFor(staff))
      .toEqual({ canSetGate: false, canViewGates: true, canExportPii: false, canManageClassroom: false, canManageQuests: false, canReviewQuests: true, canPaymentDesk: true, canPaymentRefund: false, canCashierSettings: false, canBroadcast: false, canBanPermanent: true });
    // Kontrak D §9.2/§9.3 additions: broadcast + permanent ban are
    // staff+ only; moderator/member get neither, owner gets both.
    expect([owner, admin, staff, mod, member].map((a) => capabilitiesFor(a).canBroadcast))
      .toEqual([true, true, false, false, false]);
    expect([owner, admin, staff, mod, member].map((a) => capabilitiesFor(a).canBanPermanent))
      .toEqual([true, true, true, false, false]);
    // Editor 40 manages classroom; Author 30 / Contributor 20 do not.
    expect(capabilitiesFor(actor({ role: 40 })).canManageClassroom).toBe(true);
    expect(capabilitiesFor(actor({ role: 30 })).canManageClassroom).toBe(false);
    expect(capabilitiesFor(owner).canManageClassroom).toBe(true);
  });

  test("category scope: staff global, moderator scoped, member none", () => {
    const mod = actor({ moderatorCategories: ["cat1"] });
    expect(canModerateCategory(mod, "cat1")).toBe(true);
    expect(canModerateCategory(mod, "cat2")).toBe(false);
    expect(canModerateCategory(mod, null)).toBe(false);
    expect(canModerateCategory(actor({ moderatorCategories: [""] }), null)).toBe(true);
    expect(canModerateCategory(actor({ role: 20 }), "anything")).toBe(true);
    expect(canModerateCategory(actor({ isOwner: true, role: 0 }), null)).toBe(true);
    expect(canModerateCategory(actor(), "cat1")).toBe(false);
  });

  test("ban limits §9.3: staff+ permanent, moderator capped at 7", () => {
    expect(banLimitDays(actor({ role: 50 }))).toBeNull();
    expect(banLimitDays(actor({ isOwner: true, role: 0 }), 30)).toBe(30);
    expect(banLimitDays(actor({ role: 20 }))).toBeNull();
    expect(banLimitDays(actor({ role: 40 }))).toBeNull();
    expect(banLimitDays(actor({ moderatorCategories: ["c1"] }), 1)).toBe(1);
    expect(() => banLimitDays(actor({ moderatorCategories: ["c1"] }), 8)).toThrow();
    expect(() => banLimitDays(actor())).toThrow(/Only moderators/);
  });
});
