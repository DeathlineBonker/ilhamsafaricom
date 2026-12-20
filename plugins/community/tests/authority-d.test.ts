// Kontrak D §9/§10 behaviour guard: one capability table answers
// every door. These tests assert ANSWERS per role, not source text.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  can, canRoleNumber, type Capability, type Role,
} from "../src/capability";
import { banLimitDays, type ActorContext } from "../src/admin-team";

const ROLES: Role[] = ["owner", "editor", "moderator", "member", "visitor"];

// Henry 2026-12-18 §9: gate.free owner-only; broadcast staff+ (never
// moderator); ban/mute staff+moderator; classroom Editor+ (not staff);
// exportPii owner/admin; refund owner; markPaid staff+.
const SECTION9: Partial<Record<Capability, Role[]>> = {
  "gate.free": ["owner"],
  "broadcast": ["owner", "editor"],
  "member.ban": ["owner", "editor", "moderator"],
  "member.mute": ["owner", "editor", "moderator"],
  "classroom.manage": ["owner", "editor"],
  "quest.manage": ["owner", "editor"],
  "quest.review": ["owner", "editor", "moderator"],
  "member.exportPii": ["owner"],
  "payment.refund": ["owner"],
  "payment.markPaid": ["owner", "editor", "moderator"],
  "gate.view": ["owner", "editor", "moderator"],
  "moderation.queue": ["owner", "editor", "moderator"],
};

describe("Kontrak D §9 capability x role matrix", () => {
  test("every §9 capability answers per role", () => {
    for (const [cap, allowed] of Object.entries(SECTION9) as [Capability, Role[]][])
      for (const role of ROLES)
        expect(can(role, cap), `${role} ${cap}`).toBe(allowed.includes(role));
  });

  test("moderator (category-scoped) never broadcasts or opens gates", () => {
    const mod = { role: "moderator" as Role, categoryScopes: ["cat1"] };
    expect(can(mod, "member.ban")).toBe(true);
    expect(can(mod, "broadcast")).toBe(false);
    expect(can(mod, "gate.free")).toBe(false);
    expect(can(mod, "classroom.manage")).toBe(false);
  });
});

describe("canRoleNumber parity with the old numeric predicates", () => {
  // Old answers: isStaffRole = role>=20, isEditorRole = role>=40,
  // isAdminRole = role>=50. Their capability rows must not drift.
  const NUMBERS = [0, 10, 19, 20, 30, 39, 40, 49, 50, 60];
  test("gate.view/payment.markPaid == Moderator floor; broadcast == Editor floor", () => {
    for (const cap of ["gate.view", "payment.markPaid"] as Capability[])
      for (const n of NUMBERS) expect(canRoleNumber(n, cap), `${cap} ${n}`).toBe(n >= 20);
    for (const n of NUMBERS) expect(canRoleNumber(n, "broadcast"), `broadcast ${n}`).toBe(n >= 40);
  });
  test("classroom/quest manage == Editor floor; exportPii owner-only", () => {
    for (const n of NUMBERS) {
      expect(canRoleNumber(n, "classroom.manage")).toBe(n >= 40);
      expect(canRoleNumber(n, "quest.manage")).toBe(n >= 40);
      expect(canRoleNumber(n, "member.exportPii")).toBe(false);
    }
    expect(canRoleNumber(0, "member.exportPii", { isOwner: true })).toBe(true);
  });
  test("null/undefined role is a visitor; owner flag wins at any number", () => {
    expect(canRoleNumber(null, "gate.view")).toBe(false);
    expect(canRoleNumber(undefined, "content.participate")).toBe(false);
    // Better-Auth-only owner (no EmDash role) is still the owner.
    for (const cap of Object.keys(SECTION9) as Capability[])
      expect(canRoleNumber(0, cap, { isOwner: true }), cap).toBe(true);
  });
  test("moderator categories lift a member only into moderator rows", () => {
    const opts = { moderatorCategories: ["cat1"] };
    expect(canRoleNumber(10, "member.ban", opts)).toBe(true);
    expect(canRoleNumber(10, "broadcast", opts)).toBe(false);
    expect(canRoleNumber(10, "gate.view", opts)).toBe(false);
  });
});

const STAFF_CAPS = Object.keys(SECTION9) as Capability[];

describe("downgrade + stale mirror give no authority", () => {
  test("role 30 -> 10 immediately loses every staff capability", () => {
    for (const cap of STAFF_CAPS.filter((c) => !["gate.free","payment.refund","member.exportPii","classroom.manage","quest.manage","broadcast"].includes(c)))
      expect(canRoleNumber(30, cap), `30 ${cap}`).toBe(true);
    for (const cap of STAFF_CAPS)
      expect(canRoleNumber(10, cap), `10 ${cap}`).toBe(false);
  });

  test("a stale staff_role mirror never grants rights: live role decides", () => {
    // The mirror column is display-only; the capability door only
    // ever receives the LIVE role, so a downgraded person whose
    // mirror still says 50 answers exactly like a plain member.
    const person = { liveRole: 10, staff_role: 50 };
    for (const cap of STAFF_CAPS)
      expect(canRoleNumber(person.liveRole, cap), cap).toBe(false);
    expect(canRoleNumber(person.liveRole, "content.participate")).toBe(true);
  });
});

describe("ban limits §9.3", () => {
  const actor = (over: Partial<ActorContext> = {}): ActorContext => ({
    userId: "u1", role: 10, isOwner: false, moderatorCategories: [], ...over,
  });
  test("moderator max 7 days", () => {
    const mod = actor({ moderatorCategories: ["cat1"] });
    expect(banLimitDays(mod)).toBe(7);
    expect(banLimitDays(mod, 7)).toBe(7);
    expect(() => banLimitDays(mod, 8)).toThrow(/at most 7 days/);
  });
  test("staff/editor/admin/owner may ban permanently (null)", () => {
    expect(banLimitDays(actor({ role: 20 }))).toBeNull();
    expect(banLimitDays(actor({ role: 30 }))).toBeNull();
    expect(banLimitDays(actor({ role: 40 }))).toBeNull();
    expect(banLimitDays(actor({ role: 50 }))).toBeNull();
    expect(banLimitDays(actor({ isOwner: true, role: 0 }))).toBeNull();
    expect(banLimitDays(actor({ role: 20 }), 30)).toBe(30);
  });
  test("plain member cannot ban at all", () => {
    expect(() => banLimitDays(actor())).toThrow();
  });
});
