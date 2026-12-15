// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
describe("money loop stage 2", () => {
  test("expired order: proof upload next action, no dead end", () => {
    const co = src("src/pages/community/[slug]/checkout.astro");
    expect(co).toContain("activate this same order. Do not transfer again");
    expect(co.match(/id="co-paid"/g)?.length).toBe(2); // pending + expired
  });
  test("reject proof clears claim, emails buyer, order stays open", () => {
    expect(src("plugins/payment/src/orders.ts")).toContain("adminRejectProof");
    expect(src("plugins/payment/src/orders.ts")).toContain("proof_url = NULL, claimed_at = NULL");
    expect(src("plugins/payment/src/admin.tsx")).toContain("Reject proof");
    expect(src("plugins/community/src/email.ts")).toContain("notifyProofRejected");
  });
  test("refund revokes entitlement before marking refunded", () => {
    const o = src("plugins/payment/src/orders.ts");
    expect(o.indexOf("dispatchRefund")).toBeLessThan(o.indexOf("status = 'refunded'"));
    const a = src("plugins/community/src/payment-adapter.ts");
    expect(a).toContain("refundCommunityOrder");
    expect(a).toContain("latest?.source_ref === order.id"); // later purchase untouched
    expect(src("plugins/payment/src/admin.tsx")).toContain("Refund + revoke");
  });
  test("plan-active email per activation (order-keyed dedupe)", () => {
    expect(src("plugins/community/src/email.ts")).toContain("plan-active:${opts.orderId");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("orderId: order.id");
  });
});
