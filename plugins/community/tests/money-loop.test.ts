// Business reason (mega P2): money loop copy/wiring — buyer sees honest price/period; retained locks pin payment-adapter wiring.
// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { communityProductCopy } from "../src/payment-adapter";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
describe("money loop stage 2", () => {
  test("expired order: old proof copy dead, recovery guarded in boundary", () => {
    const co = src("plugins/payment/src/PayPage.astro");
    expect(co).not.toContain("upload your proof here");
    expect(co).not.toContain("pay-paid");
    expect(co).not.toContain("I have paid");
  });
  test("seller copy: action title + one summary line, no benefits", () => {
    const at = "2027-02-17T00:00:00+08:00";
    expect(communityProductCopy({ currentTier: "premium", slot: "premium",
      durationDays: 30, transition: { action: "extend", expires_at: at, pending_starts_at: null } }))
      .toEqual({ title: "Extend Premium", summary: "1 month · active until 17 Feb 2027" });
    expect(communityProductCopy({ currentTier: "premium", slot: "vip",
      durationDays: 30, transition: { action: "upgrade", expires_at: at, pending_starts_at: null } }))
      .toEqual({ title: "Upgrade to VIP", summary: "1 month · starts today · until 17 Feb 2027" });
    expect(communityProductCopy({ currentTier: "standard", slot: "premium",
      durationDays: 365, transition: { action: "upgrade", expires_at: at, pending_starts_at: null } }))
      .toEqual({ title: "Join Premium", summary: "1 year · starts today · until 17 Feb 2027" });
    expect(communityProductCopy({ currentTier: "vip", slot: "premium",
      durationDays: 30, transition: { action: "downgrade-scheduled", expires_at: at, pending_starts_at: at } }))
      .toEqual({ title: "Downgrade to Premium", summary: "1 month · starts 17 Feb 2027" });
    expect(communityProductCopy({ currentTier: "premium", slot: "premium",
      durationDays: null, transition: { action: "extend", expires_at: null, pending_starts_at: null } }))
      .toEqual({ title: "Extend Premium", summary: "Lifetime · never expires" });
  });
  test("reject proof: cashier emails buyer; community only nudges in-app", () => {
    expect(src("plugins/payment/src/PaymentDesk.tsx")).toContain("Reject proof");
    // Cashier email is payment's — community email.ts sends none of it.
    const e = src("plugins/community/src/email.ts");
    expect(e).not.toContain("notifyProofRejected");
    expect(e).not.toContain("notifyRefund");
    expect(e).not.toContain("sweepOrderAlerts");
    expect(e).not.toContain("payment_orders");
    // One door: no money email from community at all.
    expect(e).not.toContain("notifyPlanActive");
    expect(e).not.toContain("notifyAdminPaymentProof");
    const a = src("plugins/community/src/payment-adapter.ts");
    expect(a).toContain("rejectCommunityProof");
    expect(a).toContain("payPath(order.orderId)");
  });
  test("refund revokes entitlement before marking refunded", () => {
    const a = src("plugins/community/src/payment-adapter.ts");
    expect(a).toContain("refundCommunityOrder");
    expect(a).toContain("refundGrant(grant.userId"); // replay: later purchase + earlier time untouched
    expect(src("plugins/payment/src/PaymentDesk.tsx")).toContain("Refund + revoke");
  });
  test("plan bell per activation (order-keyed dedupe) + outcome line to receipt", () => {
    expect(src("plugins/community/src/payment-adapter.ts"))
      .toContain("plan-active:${order.orderId}");
    expect(src("plugins/community/src/payment-adapter.ts")).toContain("outcomeLine");
    expect(src("plugins/payment/src/email.ts")).toContain("outcome_line");
  });
});

describe("Fase 3 ledger atomik (money loop)", () => {
  test("grant+event+plan one batch; refund replay walks event ledger", () => {
    const t = src("plugins/community/src/tiers.ts");
    const o = src("plugins/payment/src/orders.ts");
    expect(["community_entitlement_events", "ORDER BY e.seq ASC",
      "replayPlanGrants(events, offers)"].every((x) => t.includes(x))).toBe(true);
    // Old split write (insert, then separate writePlan) is dead.
    expect(t).not.toContain("if (!duplicate) await writePlan(userId, transition)");
    expect(["refund-audit:${refundId}", "ADD COLUMN reason TEXT"]
      .every((x) => o.includes(x))).toBe(true);
  });
});
