// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test, beforeAll } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  configurePaymentCore, createOrder, registerSeller,
  registerPaymentFactSink, type PaymentFact,
} from "../src/public";
import { adminMarkPaid, adminRefundOrder, applyProviderEvent, getOrder } from "../src/orders";
import { clearPaymentFactSinks, drainPaymentFacts } from "../src/facts";
import { classifyStripeEvent } from "../src/providers/stripe";
import { classifySingaPayWebhook } from "../src/providers/singapay";

function d1Shim() {
  const raw = new Database(":memory:");
  const norm = (v: unknown) => (v === undefined ? null : v);
  return {
    raw,
    prepare(sql: string) {
      let binds: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) { binds = args.map(norm); return stmt; },
        async run() {
          const r = raw.prepare(sql).run(...(binds as any[]));
          return { meta: { changes: r.changes } };
        },
        async first() { return raw.prepare(sql).get(...(binds as any[])) ?? null; },
        async all() { return { results: raw.prepare(sql).all(...(binds as any[])) }; },
      };
      return stmt;
    },
    async batch(stmts: any[]) {
      const out = [];
      raw.exec("BEGIN");
      try {
        for (const s of stmts) out.push(await s.run());
        raw.exec("COMMIT");
      } catch (e) { raw.exec("ROLLBACK"); throw e; }
      return out;
    },
  };
}
const db = d1Shim();
const facts: PaymentFact[] = [];
let partialCalls = 0, revokeCalls = 0, disputeCalls: string[] = [];

beforeAll(() => {
  configurePaymentCore({
    db, origin: "https://shop.example",
    settings: {
      bankName: "BCA", bankAccountNumber: "123", bankAccountName: "Shop",
      alertEmails: "ops@example.com",
    },
  });
  registerSeller("fact-shop", {
    onPaid: async () => {},
    onRefund: async () => { revokeCalls++; },
    onPartialRefund: async () => { partialCalls++; },
    onDispute: async (o) => {
      disputeCalls.push(o.disputeStatus ?? "");
      if (o.disputeStatus === "closed_lost") revokeCalls++;
    },
    onProofRejected: async () => {},
  });
  clearPaymentFactSinks();
  registerPaymentFactSink("test", async (f) => { facts.push(f); });
});

const makeOrder = (dedupeKey: string) => createOrder({
  seller: "fact-shop",
  product: { ref: "vip", title: "VIP", amount: 99000, currency: "IDR" },
  buyer: { userId: "u1", email: "buyer@example.com", name: "Buyer" },
  dedupeKey, preselectMethod: "bank-transfer",
  attribution: { utmSource: "meta", fbclid: "fb123",
    consent: { marketing: true } },
});
const factKinds = async () => {
  await drainPaymentFacts(db);
  return facts.map((f) => f.kind);
};

describe("payment facts Fase A", () => {
  test("order_created once, reuse is not a new fact, value excludes unique code", async () => {
    const a = await makeOrder("k1");
    const b = await makeOrder("k1");
    expect(b.orderId).toBe(a.orderId);
    expect(await factKinds()).toEqual(["order_created"]);
    const f = facts[0];
    expect(f.valueAmount).toBe(99000);
    expect(f.collectedAmount).toBe(a.total);
    expect(f.collectedAmount).toBeGreaterThan(f.valueAmount);
    expect(f.attribution?.utmSource).toBe("meta");
    expect(f.factId).toBe(`order_created:${a.orderId}`);
  });

  test("mark-paid once, replay no second succeeded fact", async () => {
    const o = await makeOrder("k2");
    facts.length = 0;
    await adminMarkPaid(o.orderId, "owner", { id: "owner", isOwner: true });
    await adminMarkPaid(o.orderId, "owner", { id: "owner", isOwner: true });
    const kinds = await factKinds();
    expect(kinds.filter((k) => k === "payment_succeeded")).toHaveLength(1);
    expect(facts.find((f) => f.kind === "payment_succeeded")?.valueAmount)
      .toBe(99000);
  });

  test("partial refunds cumulative, access policy, full revokes, over-refund refused", async () => {
    const o = await makeOrder("k3");
    await adminMarkPaid(o.orderId, "owner", { id: "owner", isOwner: true });
    facts.length = 0; partialCalls = 0; revokeCalls = 0;
    const owner = { id: "owner", isOwner: true };
    let done = await adminRefundOrder(o.orderId, "owner", owner, { amount: 40000 });
    expect(done?.status).toBe("paid");
    expect(done?.refunded_amount).toBe(40000);
    await expect(adminRefundOrder(o.orderId, "owner", owner, { amount: 60000 }))
      .rejects.toThrow(/between 1 and 59000/);
    done = await adminRefundOrder(o.orderId, "owner", owner, { amount: 59000 });
    expect(done?.status).toBe("refunded");
    expect(partialCalls).toBe(1);
    expect(revokeCalls).toBe(1);
    await drainPaymentFacts(db);
    const refunds = facts.filter((f) => f.kind === "refund_succeeded");
    expect(refunds.map((f) => f.detail?.refundedTotal)).toEqual([40000, 99000]);
    expect(refunds[1].detail?.refundRemaining).toBe(0);
  });

  test("provider failed/expired/refund/dispute are facts, dispute lost revokes", async () => {
    const o = await makeOrder("k4");
    const row = (await getOrder(o.orderId))!;
    facts.length = 0; disputeCalls = []; revokeCalls = 0;
    const ev = (kind: string, extra: object = {}) => ({
      kind, providerEventId: `e-${kind}-${Math.random()}`,
      orderRef: o.orderId, invoiceRef: null, amount: null,
      currency: "IDR", ...extra,
    }) as never;
    expect(await applyProviderEvent("stripe", ev("failed"), row)).toBe(true);
    await adminMarkPaid(o.orderId, "owner", { id: "owner", isOwner: true });
    const paid = (await getOrder(o.orderId))!;
    expect(await applyProviderEvent("stripe",
      ev("dispute", { disputeStatus: "opened" }), paid)).toBe(true);
    expect(revokeCalls).toBe(0);
    expect(await applyProviderEvent("stripe",
      ev("dispute", { disputeStatus: "closed_lost" }), paid)).toBe(true);
    expect(revokeCalls).toBe(1);
    expect(disputeCalls).toEqual(["opened", "closed_lost"]);
    await drainPaymentFacts(db);
    expect(facts.map((f) => f.kind)).toContain("payment_failed");
    expect(facts.map((f) => f.kind)).toContain("dispute_opened");
    expect(facts.map((f) => f.kind)).toContain("dispute_closed");
  });

  test("sink failure retries without duplicate fact rows", async () => {
    const o = await makeOrder("k5");
    clearPaymentFactSinks();
    let attempts = 0;
    const seen: string[] = [];
    registerPaymentFactSink("flaky", async (f) => {
      attempts++;
      if (attempts === 1) throw new Error("down");
      seen.push(f.factId);
    });
    const first = await drainPaymentFacts(db);
    expect(first.failed).toBeGreaterThan(0);
    // Backoff hides it until next_at; force due and drain again.
    db.raw.exec("UPDATE payment_fact_outbox SET next_at = NULL WHERE delivered_at IS NULL");
    await drainPaymentFacts(db);
    expect(seen.filter((id) => id === `order_created:${o.orderId}`))
      .toHaveLength(1);
    const rows = db.raw.prepare(
      "SELECT COUNT(*) AS n FROM payment_fact_outbox WHERE fact_id = ?",
    ).get(`order_created:${o.orderId}`) as { n: number };
    expect(rows.n).toBe(1);
    clearPaymentFactSinks();
    registerPaymentFactSink("test", async (f) => { facts.push(f); });
  });

  test("classification: stripe refund/dispute sen, singapay currency absent is null", () => {
    const refund = classifyStripeEvent({
      id: "evt_1", type: "charge.refunded",
      data: { object: { id: "ch_1", amount_refunded: 4000000,
        currency: "idr", metadata: { order_id: "o1" } } },
    } as never);
    expect(refund.kind).toBe("refund");
    expect(refund.amount).toBe(40000);
    const dispute = classifyStripeEvent({
      id: "evt_2", type: "charge.dispute.closed",
      data: { object: { id: "dp_1", status: "lost",
        metadata: { order_id: "o1" } } },
    } as never);
    expect(dispute.disputeStatus).toBe("closed_lost");
    const sp = classifySingaPayWebhook({
      data: { transaction: { status: "paid", amount: 99000 } },
    } as never);
    expect(sp.currency).toBeNull();
  });
});
