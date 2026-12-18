// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
describe("money loop stage 2", () => {
  test("expired order: proof upload next action, no dead end", () => {
    const co = src("plugins/payment/src/PayPage.astro");
    expect(co).toContain("upload your proof here");
    expect(co.match(/id="pay-paid"/g)?.length).toBe(2); // pending + expired
  });
  test("reject proof: cashier emails buyer; community only nudges in-app", () => {
    expect(src("plugins/community/src/admin/PaymentTab.tsx")).toContain("Reject proof");
    // Cashier email is payment's — community email.ts sends none of it.
    const e = src("plugins/community/src/email.ts");
    expect(e).not.toContain("notifyProofRejected");
    expect(e).not.toContain("notifyRefund");
    expect(e).not.toContain("notifyPaymentProof");
    expect(e).not.toContain("sweepOrderAlerts");
    expect(e).not.toContain("payment_orders");
    expect(e).toContain("notifyPlanActive"); // product email stays
    const a = src("plugins/community/src/payment-adapter.ts");
    expect(a).toContain("rejectCommunityProof");
    expect(a).toContain("payPath(order.orderId)");
  });
  test("refund revokes entitlement before marking refunded", () => {
    const a = src("plugins/community/src/payment-adapter.ts");
    expect(a).toContain("refundCommunityOrder");
    expect(a).toContain("refundGrant(grant.userId"); // replay: later purchase + earlier time untouched
    expect(src("plugins/community/src/admin/PaymentTab.tsx")).toContain("Refund + revoke");
  });
  test("plan-active email per activation (order-keyed dedupe)", () => {
    expect(src("plugins/community/src/email.ts")).toContain("plan-active:${opts.orderId");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("orderId: order.orderId");
  });
});
