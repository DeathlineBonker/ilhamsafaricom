// Architecture reason (mega P2): payment tab/route registration + base gate; retained locks pin registration wiring.
// Tahap 4 §3.3: Payment tab registration (nav + capability) and the
// payment-desk Manage route base gate. Desk authorization itself
// (team vs owner, settings write-only) is tested in
// plugins/payment/tests/payment-desk.test.ts.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MANAGE_TABS, visibleManageGroups } from "../src/manage-nav";
import {
  MANAGE_ROUTE_ACCESS, canAccessManageRoute,
} from "../src/manage-routes";
import { capabilitiesFor, type ActorContext } from "../src/admin-team";

const actor = (role: number, isOwner = false): ActorContext => ({
  userId: "u1", role, isOwner, moderatorCategories: [],
});
const src = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("payment tab + route registration", () => {
  test("Payment tab sits in Money & access, exactly once", () => {
    expect(MANAGE_TABS.map(([id]) => id)).toContain("payment");
    const groups = visibleManageGroups(() => true);
    const money = groups.find((g) => g.label === "Money & access");
    expect(money?.items.map((i) => i.id)).toEqual(["plans", "payment", "access"]);
  });

  test("payment-desk route base gate is staff (moderator excluded)", () => {
    expect(MANAGE_ROUTE_ACCESS["payment-desk"]).toBe("team");
    expect(canAccessManageRoute("payment-desk", actor(20))).toBe(true);
    expect(canAccessManageRoute("payment-desk", actor(50))).toBe(true);
    expect(canAccessManageRoute("payment-desk", actor(0, true))).toBe(true);
    expect(canAccessManageRoute("payment-desk",
      { ...actor(10), moderatorCategories: [""] })).toBe(false);
    expect(canAccessManageRoute("payment-desk", actor(10))).toBe(false);
  });

  test("capabilities: desk team, refund + settings owner identity only", () => {
    const staff = capabilitiesFor(actor(20));
    expect(staff.canPaymentDesk).toBe(true);
    expect(staff.canPaymentRefund).toBe(false);
    expect(staff.canCashierSettings).toBe(false);
    const admin = capabilitiesFor(actor(50));
    expect(admin.canPaymentDesk).toBe(true);
    expect(admin.canPaymentRefund).toBe(false);
    expect(admin.canCashierSettings).toBe(false);
    const owner = capabilitiesFor(actor(50, true));
    expect(owner.canPaymentDesk).toBe(true);
    expect(owner.canPaymentRefund).toBe(true);
    expect(owner.canCashierSettings).toBe(true);
    expect(capabilitiesFor(actor(10)).canPaymentDesk).toBe(false);
  });

  test("community reaches payment only via public door (adapter)", () => {
    const adapter = src("community/src/payment-adapter.ts");
    expect(adapter).toContain('import("../../payment/src/public")');
    expect(adapter).not.toContain("payment/src/orders");
    expect(adapter).not.toContain("payment/src/api");
    const routes = src("community/src/manage-routes.ts");
    expect(routes).not.toContain("payment/src/");
    expect(routes).toContain('"payment-desk"');
  });
});

describe("Fase 9 adapter forwards proof + null secret revoke", () => {
  test("no second cashier logic in the adapter", () => {
    const adapter = src("community/src/payment-adapter.ts");
    // Revoke/proof behavior is proven at the payment door
    // (payment-desk.test.ts) and live via MCP; the adapter must
    // not grow its own secret handling or proof serving.
    expect(adapter).not.toContain("apiToken");
    expect(adapter).not.toContain("serveProof");
    expect(adapter).not.toContain("data_base64");
  });
});
