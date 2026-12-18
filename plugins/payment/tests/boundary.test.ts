// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { normalizeCreateOrderInput, payPath, publicOrderView } from "../src/api";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const snap = { sourcePlugin: "shop", productRef: "x", title: "Thing", benefits: [], amountIdr: 10000 };

describe("payment boundary stage 1+2", () => {
  test("order can be created with no method; buyer chooses on /pay", () => {
    expect(normalizeCreateOrderInput({ buyer: { userId: "u1" }, snapshot: snap }).method).toBe("unselected");
    expect(payPath("o 1")).toBe("/pay/o%201");
    const orders = src("plugins/payment/src/orders.ts");
    expect(orders).toContain("selectOrderMethod");
    expect(orders).toContain("Proof already submitted");
  });
  test("pay page is payment's; community checkout only confirms product", () => {
    const pay = src("plugins/payment/src/PayPage.astro");
    expect(pay).toContain("Payment method");
    expect(pay).toContain('action: "select-method"');
    const co = src("src/pages/community/[slug]/checkout.astro");
    expect(co).not.toContain('name="co-method"');
    expect(co).not.toContain("Transfer proof");
    expect(co).toContain("Continue to payment");
    expect(src("src/pages/pay/[order].astro")).toContain("PayPage");
  });
  test("API doors split; webhook URL unchanged", () => {
    const pay = src("src/pages/api/payment.ts");
    expect(pay).toContain("select-method");
    expect(pay).not.toContain("start-trial");
    expect(pay).not.toContain("schedule-downgrade");
    const plan = src("src/pages/api/community/plan.ts");
    expect(plan).toContain("create-order");
    expect(plan).toContain("start-trial");
    expect(src("plugins/payment/src/providers/singapay.ts")).toContain('"/api/payment?provider=singapay"');
  });
  test("public order view hides seller metadata", () => {
    const v: any = publicOrderView({ id: "o1", metadata: "{}", mutation_id: "m", dedupe_key: "d", total: 5 });
    expect(v).toEqual({ id: "o1", total: 5 });
  });
  test("GW0 public view: legacy method normalized, provider hidden from buyer", () => {
    const v: any = publicOrderView({ id: "o1", method: "moota", provider: "moota", total: 5 });
    expect(v).toEqual({ id: "o1", method: "bank-transfer", total: 5 });
  });
  test("Kontrak H: one desk (Manage Payment tab), plugin admin revoked", () => {
    // Second desk deleted; providers kept intact for GW stages.
    expect(existsSync(new URL("../../../plugins/payment/src/admin.tsx", import.meta.url))).toBe(false);
    for (const gw of ["xendit", "mayar", "stripe", "singapay"])
      expect(existsSync(new URL(`../../../plugins/payment/src/providers/${gw}.ts`, import.meta.url))).toBe(true);
    const plugin = src("plugins/payment/src/plugin.ts");
    expect(plugin).not.toContain("admin:");
    expect(plugin).not.toContain("routes:");
    expect(plugin).not.toContain("test-xendit");
    expect(plugin).toContain("payment-cashier"); // back-office cron stays
    const constants = src("plugins/payment/src/constants.ts");
    expect(constants).not.toContain("ADMIN_PAGES");
    expect(constants).toContain("DORMANT_GATEWAY_SETTINGS_SCHEMA");
    // The surviving desk: team actions + owner refund/settings, no gateway.
    const tab = src("plugins/payment/src/PaymentDesk.tsx");
    for (const label of ["Mark paid", "Reject proof", "Refund + revoke", "Cashier settings"])
      expect(tab).toContain(label);
    for (const name of ["Xendit", "Mayar", "Stripe", "SingaPay"])
      expect(tab).not.toContain(name);
  });
  test("Kontrak H: dormant branches behind one registry, live settings clean", () => {
    const orders = src("plugins/payment/src/orders.ts");
    expect(orders).toContain("export const DORMANT_GATEWAYS");
    expect(orders).toContain("dormantGatewaySettings");
    // Live settings loader must not read gateway secrets.
    const live = orders.slice(orders.indexOf("export async function paymentSettings"),
      orders.indexOf("export interface DormantGatewaySettings"));
    for (const key of ["xenditSecretKey", "mayarApiKey", "stripeSecretKey", "singapayClientId"])
      expect(live).not.toContain(key);
    const pub = src("plugins/payment/src/public.ts");
    expect(pub).toContain("DORMANT_GATEWAYS[dormantId]");
    expect(pub).not.toContain("providers/xendit");
    expect(pub).not.toContain("providers/stripe");
    expect(pub).not.toContain("providers/singapay");
    // Buyer catalog has no gateway input at all.
    const api = src("plugins/payment/src/api.ts");
    const providerSettings = api.slice(api.indexOf("export interface ProviderSettings"),
      api.indexOf("}", api.indexOf("export interface ProviderSettings")));
    expect(providerSettings).not.toContain("Configured?:");
    // Legacy alias removal criterion is data-based, written down.
    expect(api).toContain("Removal criterion (data, not guesswork");
  });
  test("GW0 pay page: one bank-transfer door, no gateway names, proof fallback", () => {
    const pay = src("plugins/payment/src/PayPage.astro");
    for (const name of ["Xendit", "Mayar", "Stripe", "SingaPay", "Moota"])
      expect(pay).not.toContain(name);
    expect(pay).toContain('provider === "moota"'); // check-now gate
    // "I have paid — submit proof" copy: guarded in manual-loop.test.ts
    // (same PayPage source); unique-code copy: LT-04 lock below is the
    // longer form on the same source. Duplicates removed (guard I).
    expect(pay).toContain("Copy total");
  });
});

describe("LT-04 pay one screen (Henry 18 Des)", () => {
  const pay = src("plugins/payment/src/PayPage.astro");
  test("one live method: prepared server-side, picker only when >1", () => {
    // Exact total exists only after selectOrderMethod allocates the
    // unique code, so first render prepares it — no choose click, and
    // the base amount is never presented as the transfer total.
    expect(pay).toContain("methods.length === 1");
    expect(pay).toContain("selectOrderMethod(order.id");
    expect(pay).toContain('order.method === "unselected"');
    expect(pay).toContain("methods.length > 1");
    expect(pay).not.toContain("methods.length > 0");
    expect(pay).not.toContain("choose how to pay");
  });
  test("bank + exact total + copy + expiry on first screen; benefits visible", () => {
    // Copy buttons (data-copy bank/total): guarded in mobile-n3.test.ts
    // on the same PayPage source; duplicate locks removed (guard I).
    expect(pay).toContain("Pay by");
    expect(pay).toContain("unique code {view.unique_code}");
    // Benefits visible, never collapsed/hidden (absence form, guard I;
    // snapshot benefits behaviour is guarded in payment tests).
    expect(pay).not.toContain('<details class="pay-benefits');
    expect(pay).not.toContain('pay-benefits-wrap" hidden');
  });
  test("dead states never render transfer instructions", () => {
    // Bank details live only in the pending branch without proof;
    // expired/refunded/cancelled keep their own cards above it.
    const pending = pay.slice(pay.indexOf('view.status === "pending"'));
    // Absence form (guard I): bank instructions must never render once
    // proof is in; bank presence itself is guarded by the copy-button
    // (mobile-n3) and unique-code locks above.
    expect(pending).not.toContain("bankMethod && view.proof_url");
    for (const st of ["expired", "refunded", "cancelled"]) {
      const card = pay.slice(pay.indexOf(`view.status === "${st}"`),
        pay.indexOf('view.status === "pending"'));
      expect(card).not.toContain("pay-bank");
      expect(card).not.toContain("accountNumber");
    }
  });
});

describe("payment best practice generik (Henry 18 Des)", () => {
  test("public door narrow: no seller kitchen exports", () => {
    const pub = src("plugins/payment/src/public.ts");
    expect(pub).not.toContain("Backward-compat exports");
    expect(pub).not.toContain("export {\n  createOrderForProduct");
    expect(pub).not.toContain("export {\n  checkPayments");
  });
  test("desk owned by payment, community mounts thin", () => {
    const tab = src("plugins/community/src/admin/PaymentTab.tsx");
    expect(tab).not.toContain("Mark paid");
    expect(tab.split("\n").length).toBeLessThan(30);
  });
  test("dummy shop staging-only seller", () => {
    const shop = src("src/pages/dummy-shop.astro");
    expect(shop).not.toContain("plugins/community");
  });
});
