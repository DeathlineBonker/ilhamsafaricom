// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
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
});
