// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test, beforeAll } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import {
  configurePaymentCore, createOrder, deskListOrders, deskOrderAction,
  drainCashierEmailQueue, getSellerOrder, handlePaymentRequest,
  listSellerOrders, payPath, paymentDeskOrderView, registerSeller,
  retryFulfillmentQueue, type ConfirmedOrder,
} from "../src/public";
import { canMarkPaid, canRefundPaymentOrder, namespacedDedupeKey } from "../src/api";
import { formatIdr } from "../../../src/lib/format";
import { proofKeyFromUrl, proofUrlForKey, proofUrlForOrder, validateProofUpload } from "../src/proof";
import { getOrder, listOrderCashierEmails, paymentSiteOrigin, verifyGuestToken } from "../src/orders";
// Admin transitions are internal since Tahap 4 §3.3 (desk door is the
// public surface); these unit tests exercise the internals directly.
import {
  adminMarkPaid, adminRefundOrder, adminRejectProof,
  applyMutations, DORMANT_GATEWAYS,
} from "../src/orders";
import { dispatchProofReject, dispatchRefund } from "../src/api";
import { hmacSha256Hex, matchMutations } from "../src/moota";
import { canServeProof } from "../src/proof";

// D1-shaped shim over bun:sqlite (prepare/bind/run/first/all + meta.changes).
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
  };
}
const mediaFake = () => {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    async put(key: string, value: Uint8Array) { store.set(key, value); },
    async get(key: string) {
      const v = store.get(key);
      return v ? { arrayBuffer: async () => v.buffer as ArrayBuffer,
        httpMetadata: { contentType: "image/png" } } : null;
    },
    async head(key: string) { return store.has(key) ? {} : null; },
    async delete(key: string) { store.delete(key); },
  };
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const db = d1Shim();
const media = mediaFake();
const paidCalls: ConfirmedOrder[] = [];
const refundCalls: ConfirmedOrder[] = [];
const rejectCalls: ConfirmedOrder[] = [];

beforeAll(() => {
  configurePaymentCore({
    db, media, origin: "https://shop.example",
    alertEmails: ["ops@example.com"],
    settings: {
      bankName: "BCA", bankAccountNumber: "1234567890", bankAccountName: "Shop",
      // Moota connected (provider=moota) + dormant Xendit credentials
      // configured: buyer still gets only bank-transfer (GW0).
      apiToken: "moota-token", webhookSecret: "moota-secret", apiBase: "http://127.0.0.1:9",
      xenditSecretKey: "xnd_test",
      xenditWebhookToken: "xendit-token", alertEmails: "ops@example.com",
    },
  });
  registerSeller("ticket-shop", {
    onPaid: async (o) => { paidCalls.push(o); },
    onRefund: async (o) => { refundCalls.push(o); },
    onProofRejected: async (o) => { rejectCalls.push(o); },
  });
});

describe("P1 public contract primitives", () => {
  test("format owned by payment; payPath carries guest token", () => {
    expect(formatIdr(150123)).toContain("150");
    expect(payPath("o1")).toBe("/pay/o1");
    expect(payPath("o1", "tok")).toBe("/pay/o1?t=tok");
  });
  test("Batch K origin door: empty/relative/wrong-env candidate never wins", async () => {
    // No manual setting: empty or relative candidate falls through
    // to the environment origin door (absolute https, own host).
    for (const bad of ["", "/pay/x", "not a url", "http://ilhamsafari.com"]) {
      const origin = await paymentSiteOrigin(bad);
      expect(origin).toMatch(/^https:\/\//);
      expect(origin).not.toContain("/pay");
    }
    // A canonical host from the wrong environment is refused:
    // door in tests resolves production apex, dev candidate loses.
    expect(await paymentSiteOrigin("https://dev.ilhamsafari.com"))
      .toBe("https://ilhamsafari.com");
    // Host-injected external origin (tests / other copies) honored.
    expect(await paymentSiteOrigin("https://shop.example"))
      .toBe("https://shop.example");
  });
  test("dedupe namespaced per seller, already-namespaced passes through", () => {
    expect(namespacedDedupeKey("ticket-shop", "u1:event")).toBe("ticket-shop:u1:event");
    expect(namespacedDedupeKey("community", "community:u1:premium:x"))
      .toBe("community:u1:premium:x");
    expect(namespacedDedupeKey("s", null)).toBeNull();
  });
  test("authority: explicit capability flags decide, role number never does", () => {
    // Kontrak D: payment is generic; the caller computes flags
    // (community payment.markPaid / payment.refund rows). A role
    // number alone grants nothing, however high.
    expect(canMarkPaid({ id: "t", canMarkPaid: true })).toBe(true);
    expect(canMarkPaid({ id: "t", role: 20 })).toBe(false);
    expect(canMarkPaid({ id: "t", role: 50 })).toBe(false);
    expect(canMarkPaid({ id: "m", role: 0 })).toBe(false);
    expect(canMarkPaid({ id: "a", isAdmin: true })).toBe(true);
    expect(canMarkPaid({ id: "o", isOwner: true })).toBe(true);
    expect(canMarkPaid({ canMarkPaid: true })).toBe(false);
    expect(canRefundPaymentOrder({ id: "o", isOwner: true, canRefund: true })).toBe(true);
    expect(canRefundPaymentOrder({ id: "a", role: 50 })).toBe(false);
    expect(canRefundPaymentOrder({ id: "a", isAdmin: true, canRefund: true })).toBe(false);
    expect(canRefundPaymentOrder({ id: "a", role: 50, isOwner: false })).toBe(false);
    // Owner identity alone decides (Better Auth owner may carry no
    // EmDash role number); an explicit canRefund=false still refuses.
    expect(canRefundPaymentOrder({ id: "t", isOwner: true })).toBe(true);
    expect(canRefundPaymentOrder({ id: "t", isOwner: true, canRefund: false })).toBe(false);
  });
  test("missing refund/reject handler throws explicitly, never no-ops", async () => {
    const order = { sourcePlugin: "no-such-seller" } as ConfirmedOrder;
    await expect(dispatchRefund(order, "admin")).rejects.toThrow(/refund blocked/);
    await expect(dispatchProofReject(order, "admin")).rejects.toThrow(/rejection blocked/);
    expect(() => registerSeller("x", {} as any)).toThrow(/onPaid/);
  });
  test("proof validation magic bytes + key shapes incl. legacy read", () => {
    expect(validateProofUpload(PNG).contentType).toBe("image/png");
    expect(() => validateProofUpload(new Uint8Array([1, 2, 3]))).toThrow(/JPG, PNG/);
    expect(() => validateProofUpload(new Uint8Array(6 * 1024 * 1024))).toThrow(/too large/);
    expect(proofKeyFromUrl("/api/payment/proof/payment/private/proof/a.png"))
      .toBe("payment/private/proof/a.png");
    expect(proofKeyFromUrl("/api/community/media/community/private/proof/a.png"))
      .toBe("community/private/proof/a.png");
    expect(proofKeyFromUrl("/api/community/media/community/public/a.png")).toBeNull();
    expect(proofKeyFromUrl("https://evil.example/payment/private/proof/a.png")).toBeNull();
  });
  test("canServeProof: owner/team/guest only, own key only", () => {
    const order = { user_id: "u1", proof_url: "/api/payment/proof/payment/private/proof/a.png" };
    const key = "payment/private/proof/a.png";
    expect(canServeProof({ order, key, userId: "u1" })).toBe(true);
    expect(canServeProof({ order, key, userId: "u2" })).toBe(false);
    expect(canServeProof({ order, key, isTeam: true })).toBe(true);
    expect(canServeProof({ order, key, guestTokenValid: true })).toBe(true);
    expect(canServeProof({ order, key: "payment/private/proof/b.png", isTeam: true })).toBe(false);
  });
  test("moota matching is bank-only", () => {
    const muts = [{ amount: 50000, type: "CR", mutation_id: "m1",
      date: "2026-12-16T10:00:00.000Z" }];
    const win = { created_at: "2026-12-16T09:00:00.000Z", expires_at: "2026-12-17T09:00:00.000Z" };
    expect(matchMutations([{ id: "h", total: 50000, method: "xendit", ...win }], muts)).toEqual([]);
    expect(matchMutations([{ id: "b", total: 50000, method: "bank-transfer", ...win }], muts).length).toBe(1);
    // Legacy alias rows never match (mega D3): only bank-transfer.
    expect(matchMutations([{ id: "l", total: 50000, method: "manual-bank", ...win }], muts)).toEqual([]);
    expect(matchMutations([{ id: "l2", total: 50000, method: "moota", ...win }], muts)).toEqual([]);
    expect(matchMutations([{ id: "u", total: 50000, method: "unselected", ...win }], muts)).toEqual([]);
  });
});

describe("P6 second seller end-to-end (no community anywhere)", () => {
  test("guest order -> proof -> mark paid -> refund, cashier email queued", async () => {
    const created = await createOrder({
      seller: "ticket-shop",
      product: { ref: "event-1", title: "Workshop ticket", amount: 200000,
        displayLines: ["1 seat", "Dec 20"] },
      buyer: { email: "guest@example.com", name: "Guest" },
      returnUrl: "/thanks?order={order_id}",
      metadata: { seat: "A1" },
      dedupeKey: "guest@example.com:event-1",
      preselectMethod: "bank-transfer",
    });
    expect(created.method).toBe("bank-transfer");
    expect(created.total).toBeGreaterThan(200000);
    expect(created.total - 200000).toBeLessThanOrEqual(999);
    expect(created.orderId).toBeTruthy();
    expect(created.guestToken.length).toBeGreaterThan(20);
    expect(created.payUrl).toContain(`https://shop.example/pay/${created.orderId}?t=`);
    expect(created.order.seller).toBe("ticket-shop");
    expect(created.order.product?.displayLines).toEqual(["1 seat", "Dec 20"]);

    // Seller scoping: other seller sees nothing.
    expect(await getSellerOrder("other-seller", created.orderId)).toBeNull();
    expect((await getSellerOrder("ticket-shop", created.orderId))?.buyer.email)
      .toBe("guest@example.com");
    expect((await listSellerOrders("ticket-shop")).length).toBeGreaterThan(0);
    expect(await listSellerOrders("other-seller")).toEqual([]);

    // Order-created cashier email queued with guest link; dedupe stored namespaced.
    let emails = await listOrderCashierEmails(created.orderId);
    expect(emails.map((e: any) => e.kind)).toContain("order-created");
    expect(emails[0].html).toContain("?t=");
    const row = await getOrder(created.orderId);
    expect(row?.method).toBe("bank-transfer");
    expect(row?.provider).toBe("moota"); // Moota configured -> auto-confirm behind the door
    expect(row?.dedupe_key).toBe("ticket-shop:guest@example.com:event-1");
    expect(row?.guest_token_hash).toBeTruthy();
    expect(row?.guest_token_hash).not.toContain(created.guestToken);
    expect(await verifyGuestToken(row!, created.guestToken)).toBe(true);
    expect(await verifyGuestToken(row!, "wrong-token")).toBe(false);

    // Guest uploads proof through the plugin request handler (no session).
    const upload = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({
        action: "upload-proof", order_id: created.orderId,
        guest_token: created.guestToken,
        proof_base64: Buffer.from(PNG).toString("base64"), content_type: "image/png",
      }),
    }));
    // Proof fallback always works, including on a Moota-provider order.
    expect(upload.status).toBe(200);
    const afterProof = await getOrder(created.orderId);
    expect(afterProof?.proof_url).toContain("/api/payment/proof/payment/private/proof/");
    expect([...media.store.keys()].some((k) => k.startsWith("payment/private/proof/"))).toBe(true);
    emails = await listOrderCashierEmails(created.orderId);
    expect(emails.map((e: any) => e.kind)).toEqual(
      expect.arrayContaining(["proof-received", "proof-alert"]));
    expect(emails.find((e: any) => e.kind === "proof-alert")?.recipient)
      .toBe("ops@example.com");

    // Stranger cannot check the order; guest token can.
    const stranger = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "check-order", order_id: created.orderId, guest_token: "nope" }),
    }));
    expect(stranger.status).toBe(404);
    const guestCheck = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "check-order", order_id: created.orderId, guest_token: created.guestToken }),
    }));
    expect(guestCheck.status).toBe(200);

    // Proof serve: guest token yes, stranger no.
    const key = proofKeyFromUrl(afterProof!.proof_url)!;
    const serveUrl = `https://shop.example/api/payment?order_id=${created.orderId}&proof=${encodeURIComponent(key)}`;
    const served = await handlePaymentRequest(
      new Request(`${serveUrl}&t=${created.guestToken}`));
    expect(served.status).toBe(200);
    const denied = await handlePaymentRequest(new Request(serveUrl));
    expect(denied.status).toBe(404);

    // A role number alone is not authority (Kontrak D).
    await expect(adminMarkPaid(created.orderId, "team-1", { id: "team-1", role: 20 }))
      .rejects.toThrow(/Only payment team/);
    // Team mark-paid (explicit canMarkPaid flag) -> onPaid with
    // complete ConfirmedOrder.
    const paid = await adminMarkPaid(created.orderId, "team-1", { id: "team-1", canMarkPaid: true });
    expect(paid?.status).toBe("paid");
    expect(paid?.fulfillment_status).toBe("done");
    expect(paidCalls.length).toBe(1);
    const confirmed = paidCalls[0];
    expect(confirmed.orderId).toBe(created.orderId);
    expect(confirmed.seller).toBe("ticket-shop");
    expect(confirmed.email).toBe("guest@example.com");
    expect(confirmed.buyer).toEqual({ userId: null, email: "guest@example.com", name: "Guest" });
    expect(confirmed.amount).toBe(200000);
    expect(confirmed.total).toBe(created.total);
    expect(confirmed.proof?.url).toContain("payment/private/proof/");
    expect(confirmed.proof?.submittedAt).toBeTruthy();
    expect(confirmed.expiresAt).toBe(created.expiresAt);
    expect(confirmed.paidAt).toBeTruthy();
    expect(confirmed.metadata).toEqual({ seat: "A1" });
    emails = await listOrderCashierEmails(created.orderId);
    expect(emails.map((e: any) => e.kind)).toContain("paid");

    // Drain through injected transport.
    const sent: any[] = [];
    const drained = await drainCashierEmailQueue(async (m) => { sent.push(m); });
    expect(drained.sent).toBeGreaterThan(0);
    expect(sent.some((m) => m.subject.includes("Payment received"))).toBe(true);

    // Refund: team and non-owner admin refused; owner succeeds.
    await expect(adminRefundOrder(created.orderId, "team-1", { id: "team-1", canMarkPaid: true }))
      .rejects.toThrow(/Only the owner/);
    await expect(adminRefundOrder(created.orderId, "admin-1", { id: "admin-1", isAdmin: true, canRefund: true }))
      .rejects.toThrow(/Only the owner/);
    const refunded = await adminRefundOrder(
      created.orderId, "owner-1", { id: "owner-1", isOwner: true, canRefund: true });
    expect(refunded?.status).toBe("refunded");
    expect(refundCalls.length).toBe(1);
    emails = await listOrderCashierEmails(created.orderId);
    const refundEmail = emails.find((e: any) => e.kind === "refund");
    expect(refundEmail?.text).toContain("processed manually");
    expect(refundEmail?.text).toContain("not automatically by the payment provider");
    // Refunding again is an honest error, never a second success.
    await expect(adminRefundOrder(
      created.orderId, "owner-1", { id: "owner-1", isOwner: true, canRefund: true }))
      .rejects.toThrow(/Only a paid order can be refunded/);
  });

  test("createOrder requires buyer email", async () => {
    await expect(createOrder({
      seller: "ticket-shop",
      product: { ref: "x", title: "X", amount: 1000 },
      buyer: { userId: "u1", email: "" },
    })).rejects.toThrow(/email is required/);
  });

  test("proof reject: handler + file deleted + email; missing handler blocks", async () => {
    const created = await createOrder({
      seller: "ticket-shop",
      product: { ref: "event-2", title: "Ticket 2", amount: 50000 },
      buyer: { email: "g2@example.com" }, preselectMethod: "bank-transfer",
    });
    await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "upload-proof", order_id: created.orderId,
        guest_token: created.guestToken,
        proof_base64: Buffer.from(PNG).toString("base64") }),
    }));
    const withProof = await getOrder(created.orderId);
    const key = proofKeyFromUrl(withProof!.proof_url)!;
    expect(media.store.has(key)).toBe(true);
    const rejected = await adminRejectProof(created.orderId, "team-1", { id: "team-1", canMarkPaid: true });
    expect(rejected?.proof_url).toBeNull();
    expect(media.store.has(key)).toBe(false);
    expect(rejectCalls.length).toBe(1);
    const emails = await listOrderCashierEmails(created.orderId);
    expect(emails.map((e: any) => e.kind)).toContain("proof-rejected");

    // Seller without handlers: desk mark-paid blocks explicitly BEFORE
    // money state moves (Stage 2 §3.3) — never paid-but-unfulfilled
    // because this isolate never registered the seller.
    const orphan = await createOrder({
      seller: "handlerless", product: { ref: "y", title: "Y", amount: 10000 },
      buyer: { email: "g3@example.com" }, preselectMethod: "bank-transfer",
    });
    await expect(adminMarkPaid(orphan.orderId, "team-1", { id: "team-1", canMarkPaid: true }))
      .rejects.toThrow(/mark-paid blocked/);
    expect((await getOrder(orphan.orderId))?.status).toBe("pending");
    // Once registered, the same order marks paid and refunds normally.
    registerSeller("handlerless", {
      onPaid: async () => {}, onRefund: async () => {},
    });
    await adminMarkPaid(orphan.orderId, "team-1", { id: "team-1", canMarkPaid: true });
    expect((await getOrder(orphan.orderId))?.status).toBe("paid");
    const refundedOrphan = await adminRefundOrder(
      orphan.orderId, "owner-1", { id: "owner-1", isOwner: true, canRefund: true });
    expect(refundedOrphan?.status).toBe("refunded");
  });
});

describe("P2/P5 lifecycle guards", () => {
  test("fulfillment retry queue recovers after handler fix", async () => {
    let attempts = 0;
    registerSeller("flaky-shop", {
      onPaid: async () => { attempts++; if (attempts === 1) throw new Error("boom"); },
      onRefund: async () => {},
    });
    const created = await createOrder({
      seller: "flaky-shop", product: { ref: "z", title: "Z", amount: 30000 },
      buyer: { email: "g4@example.com" }, preselectMethod: "bank-transfer",
    });
    await adminMarkPaid(created.orderId, "team-1", { id: "team-1", canMarkPaid: true });
    let row = await getOrder(created.orderId);
    expect(row?.fulfillment_status).toBe("failed");
    expect(row?.fulfillment_attempts).toBe(1);
    expect(row?.fulfillment_next_at).toBeTruthy();
    // Make it due, cron queue retries and succeeds.
    db.raw.prepare("UPDATE payment_orders SET fulfillment_next_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), created.orderId);
    const result = await retryFulfillmentQueue();
    expect(result.done).toBeGreaterThan(0);
    row = await getOrder(created.orderId);
    expect(row?.fulfillment_status).toBe("done");
    expect(attempts).toBe(2);
  });

  test("dormant preselect rejected; moota mutation does not pay hosted order", async () => {
    await expect(createOrder({
      seller: "ticket-shop", product: { ref: "h", title: "H", amount: 777000 },
      buyer: { email: "g5@example.com" }, preselectMethod: "xendit",
    })).rejects.toThrow(/not available/);
    // Pre-GW0 hosted order already in the DB: a bank mutation equal to
    // its total must not pay it.
    const hosted = await createOrder({
      seller: "ticket-shop", product: { ref: "h", title: "H", amount: 777000 },
      buyer: { email: "g5@example.com" }, preselectMethod: "bank-transfer",
    });
    db.raw.prepare("UPDATE payment_orders SET method = 'xendit', provider = 'xendit' WHERE id = ?")
      .run(hosted.orderId);
    const now = new Date().toISOString();
    const paidCount = await applyMutations([{
      amount: hosted.total, type: "CR", mutation_id: "mut-hosted", date: now,
      account_number: "1234567890",
    }]);
    expect(paidCount).toBe(0);
    expect((await getOrder(hosted.orderId))?.status).toBe("pending");
  });

  test("preselect legacy alias rejected at createOrder (mega D3)", async () => {
    await expect(createOrder({
      seller: "ticket-shop", product: { ref: "leg", title: "Leg", amount: 1000 },
      buyer: { email: "leg@example.com" }, preselectMethod: "manual-bank" as never,
    })).rejects.toThrow(/not available/);
  });

  test("select-method: legacy alias + dormant rejected, bank-transfer selects", async () => {
    const created = await createOrder({
      seller: "ticket-shop", product: { ref: "sel", title: "Sel", amount: 61000 },
      buyer: { email: "sel@example.com" },
    });
    expect(created.method).toBe("unselected");
    const dormant = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST", headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "select-method", order_id: created.orderId,
        guest_token: created.guestToken, method: "stripe" }),
    }));
    expect(dormant.status).toBe(400);
    const legacy = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST", headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "select-method", order_id: created.orderId,
        guest_token: created.guestToken, method: "manual-bank" }),
    }));
    expect(legacy.status).toBe(400); // legacy alias dead (mega D3)
    const ok = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST", headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "select-method", order_id: created.orderId,
        guest_token: created.guestToken, method: "bank-transfer" }),
    }));
    expect(ok.status).toBe(200);
    const body = await ok.json() as any;
    // Kontrak G envelope: {success, data:{order, redirect}}.
    expect(body.success).toBe(true);
    expect(body.data.order.method).toBe("bank-transfer");
    expect(body.data.order.provider).toBeUndefined(); // buyer never sees the provider
    expect(body.data.redirect).toBeNull();
    const row = await getOrder(created.orderId);
    expect(row?.provider).toBe("moota");
    expect(row!.unique_code).toBeGreaterThanOrEqual(1);
    expect(row!.unique_code).toBeLessThanOrEqual(999);
    expect(row!.total).toBe(61000 + row!.unique_code);
  });

  test("webhook signature verified inside plugin (moota)", async () => {
    const created = await createOrder({
      seller: "ticket-shop", product: { ref: "w", title: "W", amount: 123000 },
      buyer: { email: "g6@example.com" }, preselectMethod: "bank-transfer",
    });
    expect(created.method).toBe("bank-transfer");
    expect((await getOrder(created.orderId))?.provider).toBe("moota");
    const body = JSON.stringify([{
      amount: created.total, type: "CR", mutation_id: "mut-webhook",
      date: new Date().toISOString(), account_number: "1234567890",
    }]);
    const bad = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST", headers: { Signature: "0".repeat(64) }, body,
    }));
    expect(bad.status).toBe(401);
    const sig = await hmacSha256Hex("moota-secret", body);
    const good = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST", headers: { Signature: sig }, body,
    }));
    expect(good.status).toBe(200);
    expect((await getOrder(created.orderId))?.status).toBe("paid");
  });

  test("hosted invoice reuse checks status/method/expiry", async () => {
    const created = await createOrder({
      seller: "ticket-shop", product: { ref: "inv", title: "Inv", amount: 90000 },
      buyer: { email: "g7@example.com" }, preselectMethod: "bank-transfer",
    });
    // Pre-GW0 hosted order: dormant invoice reuse still guards it.
    db.raw.prepare("UPDATE payment_orders SET method = 'xendit', provider = 'xendit' WHERE id = ?")
      .run(created.orderId);
    db.raw.prepare(
      "UPDATE payment_orders SET provider_invoice_id = 'inv1', provider_invoice_url = 'https://x.example/inv1' WHERE id = ?",
    ).run(created.orderId);
    const row = await getOrder(created.orderId);
    expect(await DORMANT_GATEWAYS.xendit.createLink(row!, "https://shop.example"))
      .toBe("https://x.example/inv1");
    db.raw.prepare("UPDATE payment_orders SET expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), created.orderId);
    const expiredRow = { ...(await getOrder(created.orderId))!, status: "pending" as const };
    await expect(DORMANT_GATEWAYS.xendit.createLink(expiredRow, "https://shop.example"))
      .rejects.toThrow(/expired/);
  });

  test("mutation claim is checked after terminal status (source guard)", () => {
    const src = readFileSync(new URL("../src/orders.ts", import.meta.url), "utf8");
    const terminalCheck = src.indexOf('fresh.status !== "pending"');
    const claim = src.indexOf("INSERT OR IGNORE INTO payment_mutations");
    expect(terminalCheck).toBeGreaterThan(0);
    expect(claim).toBeGreaterThan(terminalCheck);
    expect(src).not.toContain("DEFAULT 'community'");
  });
});

describe("Stage 2 payment slice (§3.1 proof route, §3.3 order jujur)", () => {
  const staffActor = { id: "staff-2", canMarkPaid: true };
  const uploadProof = async (orderId: string, guestToken: string) => {
    const res = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "upload-proof", order_id: orderId,
        guest_token: guestToken,
        proof_base64: Buffer.from(PNG).toString("base64"), content_type: "image/png" }),
    }));
    expect(res.status).toBe(200);
  };

  test("proof opens through the real Astro route file, canonical URL only", async () => {
    const created = await createOrder({
      seller: "ticket-shop",
      product: { ref: "proof-route", title: "Proof route", amount: 41000 },
      buyer: { userId: "buyer-proof", email: "bp@example.com" },
      preselectMethod: "bank-transfer",
    });
    await uploadProof(created.orderId, created.guestToken);
    const row = (await getOrder(created.orderId))!;
    const key = proofKeyFromUrl(row.proof_url)!;
    // The exact address the desk hands a human = the one builder.
    const deskUrl = paymentDeskOrderView(row).proof_url!;
    expect(deskUrl).toBe(proofUrlForOrder(key, created.orderId));
    expect(deskUrl).toBe(`${proofUrlForKey(key)}?order_id=${created.orderId}`);
    expect(deskUrl.startsWith("/api/payment/proof/payment/private/proof/")).toBe(true);

    // Open it as a request to the ROUTE module (not the handler):
    // this is the routing LT-10 proved missing.
    const route = await import("../../../src/pages/api/payment/[...path].ts");
    const asViewer = (personId: string, effectiveRole: number) => ({
      viewer: { personId, email: "", name: "", effectiveRole },
    });
    const open = (url: string, locals: unknown = {}) =>
      route.GET({ locals, request: new Request(url) } as never);

    const buyer = await open(`https://shop.example${deskUrl}`,
      asViewer("buyer-proof", 10));
    expect(buyer.status).toBe(200);
    expect(buyer.headers.get("content-type")).toContain("image/png");
    const staff = await open(`https://shop.example${deskUrl}`,
      asViewer("staff-x", 30));
    expect(staff.status).toBe(200);
    const guest = await open(
      `https://shop.example${deskUrl}&t=${created.guestToken}`);
    expect(guest.status).toBe(200);
    // Stranger, wrong guest token, and another order's id: all 404.
    expect((await open(`https://shop.example${deskUrl}`,
      asViewer("stranger", 10))).status).toBe(404);
    expect((await open(`https://shop.example${deskUrl}&t=wrong`)).status).toBe(404);
    const other = await createOrder({
      seller: "ticket-shop",
      product: { ref: "proof-other", title: "Other", amount: 42000 },
      buyer: { email: "other@example.com" }, preselectMethod: "bank-transfer",
    });
    expect((await open(
      `https://shop.example${proofUrlForKey(key)}?order_id=${other.orderId}`,
      asViewer("staff-x", 30))).status).toBe(404);
    // Legacy query form still accepted for old links (declared §3.1),
    // but nothing generates it: desk/seller views are path-form above.
    const legacy = await handlePaymentRequest(new Request(
      `https://shop.example/api/payment?order_id=${created.orderId}`
      + `&proof=${encodeURIComponent(key)}&t=${created.guestToken}`));
    expect(legacy.status).toBe(200);
    // Guard: no second proof-URL maker outside proof.ts.
    for (const f of ["../src/public.ts", "../src/PaymentDesk.tsx"]) {
      const src = readFileSync(new URL(f, import.meta.url), "utf8");
      expect(src).not.toContain("order_id=${");
      expect(src).not.toContain("`/api/payment/proof/");
    }
  });

  test("isOwner one way into the payment door: owner refunds, staff cannot", async () => {
    const { paymentUserFor } = await import("../../../src/pages/api/payment.ts");
    const owner = paymentUserFor(
      { id: "owner-person", role: 10, name: "O", email: "o@example.com" },
      "owner-person");
    expect(owner.isOwner).toBe(true);
    expect(owner.canMarkPaid).toBe(true);
    expect(owner.canRefund).toBe(true);
    const staff = paymentUserFor(
      { id: "staff-person", role: 30, name: "S", email: "s@example.com" },
      "owner-person");
    expect(staff.isOwner).toBe(false);
    expect(staff.canMarkPaid).toBe(true);
    expect(staff.canRefund).toBe(false);
    const admin = paymentUserFor(
      { id: "admin-person", role: 50, name: "A", email: "a@example.com" },
      "owner-person");
    expect(admin.isAdmin).toBe(false); // editor: no PII export, not owner
    expect(admin.canRefund).toBe(false);
    const member = paymentUserFor(
      { id: "member-person", role: 10, name: "M", email: "m@example.com" },
      "owner-person");
    expect(member.canMarkPaid).toBe(false);
    expect(member.canRefund).toBe(false);
  });

  test("dedupe: proof invoice never handed back; near-expiry retired; normal reuse kept", async () => {
    const mk = (dedupeKey: string, amount: number) => createOrder({
      seller: "ticket-shop",
      product: { ref: "dedupe", title: "Dedupe", amount },
      buyer: { userId: "buyer-dedupe", email: "bd@example.com" },
      dedupeKey, preselectMethod: "bank-transfer",
    });
    // Normal reuse still dedupes.
    const a1 = await mk("stage2-reuse", 51000);
    const a2 = await mk("stage2-reuse", 51000);
    expect(a2.orderId).toBe(a1.orderId);
    // Ber-proof: fresh invoice, old proof order untouched for the desk.
    const b1 = await mk("stage2-proof", 52000);
    await uploadProof(b1.orderId, b1.guestToken);
    const b2 = await mk("stage2-proof", 52000);
    expect(b2.orderId).not.toBe(b1.orderId);
    expect(b2.order.proof).toBeNull();
    const oldProof = await getOrder(b1.orderId);
    expect(oldProof?.status).toBe("pending");
    expect(oldProof?.proof_url).toBeTruthy();
    // Sisa expiry pendek (<1h, no proof): retired, fresh 24h invoice.
    const c1 = await mk("stage2-expiry", 53000);
    db.raw.prepare("UPDATE payment_orders SET expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() + 30 * 60_000).toISOString(), c1.orderId);
    const c2 = await mk("stage2-expiry", 53000);
    expect(c2.orderId).not.toBe(c1.orderId);
    expect((await getOrder(c1.orderId))?.status).toBe("expired");
    expect(Date.parse(c2.expiresAt) - Date.now()).toBeGreaterThan(23 * 3600_000);
  });

  test("error jujur: known cause reaches buyer, unknown generic + logged", async () => {
    const { buyerOrderError } = await import(
      "../../../src/pages/api/community/plan.ts");
    expect(buyerOrderError(new Error(
      "Bank transfer is currently disabled. Contact the admin before paying.")))
      .toContain("currently disabled");
    expect(buyerOrderError(new Error(
      "Online payment price is not set for this plan yet. Contact the admin.")))
      .toContain("price is not set");
    expect(buyerOrderError(new Error("D1_ERROR: UNIQUE constraint failed")))
      .toBeNull();
    // Redirect: buyer path stays relative for the browser;
    // adapter/plan never hand the buyer the absolute payUrl.
    const created = await createOrder({
      seller: "ticket-shop",
      product: { ref: "redirect", title: "Redirect", amount: 61000 },
      buyer: { email: "redir@example.com" },
    });
    expect(created.payPath.startsWith("/pay/")).toBe(true);
    expect(created.payPath).not.toContain("shop.example");
    const adapter = readFileSync(new URL(
      "../../community/src/payment-adapter.ts", import.meta.url), "utf8");
    expect(adapter).not.toContain("created.payUrl");
    const plan = readFileSync(new URL(
      "../../../src/pages/api/community/plan.ts", import.meta.url), "utf8");
    expect(plan).toContain("pay_path: order.payPath");
    expect(plan).not.toContain("order.payUrl");
    // Unknown buyer-action error: generic on screen, logged with context.
    const logs: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => { logs.push(args.join(" ")); };
    try {
      configurePaymentCore({ media: {
        put: async () => { throw new Error("D1_ERROR secret internals"); },
        get: async () => null, delete: async () => {},
      } as never });
      const res = await handlePaymentRequest(new Request(
        "https://shop.example/api/payment", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
          body: JSON.stringify({ action: "upload-proof", order_id: created.orderId,
            guest_token: created.guestToken,
            proof_base64: Buffer.from(PNG).toString("base64") }),
        }));
      // Unselected order refuses proof before storage; select first via
      // a fresh bank-transfer order for the storage-failure path.
      expect([400, 500]).toContain(res.status);
      const bt = await createOrder({
        seller: "ticket-shop",
        product: { ref: "redirect2", title: "Redirect2", amount: 62000 },
        buyer: { email: "redir2@example.com" }, preselectMethod: "bank-transfer",
      });
      const res2 = await handlePaymentRequest(new Request(
        "https://shop.example/api/payment", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
          body: JSON.stringify({ action: "upload-proof", order_id: bt.orderId,
            guest_token: bt.guestToken,
            proof_base64: Buffer.from(PNG).toString("base64") }),
        }));
      expect(res2.status).toBe(500);
      const body2 = await res2.json() as any;
      expect(body2.error.message).toContain("Payment failed");
      expect(body2.error.message).not.toContain("D1_ERROR");
      expect(logs.some((l) => l.includes(bt.orderId)
        && l.includes("D1_ERROR"))).toBe(true);
    } finally {
      console.error = origError;
      configurePaymentCore({ media });
    }
  });

  test("unselected recovery: desk mark-paid (pending + expired) and reject-proof", async () => {
    const pending = await createOrder({
      seller: "ticket-shop",
      product: { ref: "unsel-1", title: "Unsel 1", amount: 71000 },
      buyer: { email: "u1@example.com" },
    });
    expect(pending.method).toBe("unselected");
    const paid = await deskOrderAction(staffActor, "mark-paid", pending.orderId);
    expect(paid.order?.status).toBe("paid");
    expect(paid.order?.method).toBe("bank-transfer");
    expect(paid.order?.provider).toBe("manual");
    expect(paid.order?.fulfillment_status).toBe("done");

    const late = await createOrder({
      seller: "ticket-shop",
      product: { ref: "unsel-2", title: "Unsel 2", amount: 72000 },
      buyer: { email: "u2@example.com" },
    });
    db.raw.prepare("UPDATE payment_orders SET expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 3600_000).toISOString(), late.orderId);
    expect((await getOrder(late.orderId))?.status).toBe("expired");
    const recovered = await deskOrderAction(staffActor, "mark-paid", late.orderId);
    expect(recovered.order?.status).toBe("paid");
    expect(recovered.order?.method).toBe("bank-transfer");

    // Reject on an unselected order carrying proof (legacy/manual row).
    const withProof = await createOrder({
      seller: "ticket-shop",
      product: { ref: "unsel-3", title: "Unsel 3", amount: 73000 },
      buyer: { email: "u3@example.com" },
    });
    const key = "payment/private/proof/stage2-unsel.png";
    media.store.set(key, PNG);
    db.raw.prepare(
      "UPDATE payment_orders SET proof_url = ?, claimed_at = ? WHERE id = ?",
    ).run(proofUrlForKey(key), new Date().toISOString(), withProof.orderId);
    const rejected = await deskOrderAction(
      staffActor, "reject-proof", withProof.orderId);
    expect(rejected.order?.proof_url).toBeNull();
    expect(media.store.has(key)).toBe(false);
  });

  test("kasir sentral: desk lists every seller; ensureSeller registers before dispatch", async () => {
    const late = await createOrder({
      seller: "late-shop",
      product: { ref: "late-1", title: "Late", amount: 81000 },
      buyer: { email: "late@example.com" }, preselectMethod: "bank-transfer",
    });
    const { orders, sellers } = await deskListOrders(staffActor, { limit: 200 });
    expect(sellers).toContain("ticket-shop");
    expect(sellers).toContain("late-shop");
    expect(orders.map((o) => o.id)).toContain(late.orderId);
    // Handler not yet registered in this isolate: ensureSeller is the
    // host's chance to register before dispatch — then it fulfills.
    let ensured = 0;
    const paid = await deskOrderAction(staffActor, "mark-paid", late.orderId, {
      ensureSeller: () => {
        ensured++;
        registerSeller("late-shop", {
          onPaid: async () => {}, onRefund: async () => {},
          onProofRejected: async () => {},
        });
      },
    });
    expect(ensured).toBe(1);
    expect(paid.order?.status).toBe("paid");
    expect(paid.order?.fulfillment_status).toBe("done");
    // Without ensure and without a handler: explicit block, no state move.
    const orphan = await createOrder({
      seller: "never-shop",
      product: { ref: "never-1", title: "Never", amount: 82000 },
      buyer: { email: "never@example.com" }, preselectMethod: "bank-transfer",
    });
    await expect(deskOrderAction(staffActor, "mark-paid", orphan.orderId))
      .rejects.toThrow(/mark-paid blocked/);
    expect((await getOrder(orphan.orderId))?.status).toBe("pending");
  });
});

describe("P6 legacy schema migration", () => {
  test("legacy seller columns dropped, default seller gone", async () => {
    const legacy = d1Shim();
    legacy.raw.exec(`CREATE TABLE payment_orders (
      id TEXT PRIMARY KEY, community_id TEXT, user_id TEXT, tier TEXT,
      offer_id TEXT, duration_days INTEGER,
      amount_idr INTEGER NOT NULL, unique_code INTEGER NOT NULL, total INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', provider TEXT NOT NULL DEFAULT 'moota',
      method TEXT NOT NULL DEFAULT 'unselected',
      source_plugin TEXT NOT NULL DEFAULT 'community',
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL, paid_at TEXT,
      mutation_id TEXT, email TEXT NOT NULL DEFAULT '')`);
    legacy.raw.prepare(
      `INSERT INTO payment_orders (id, community_id, user_id, tier, amount_idr,
         unique_code, total, source_plugin, created_at, expires_at)
       VALUES ('legacy-1', 'sdq', 'u1', 'premium', 1000, 1, 1001, 'community', ?, ?)`,
    ).run(new Date().toISOString(), new Date(Date.now() + 3600_000).toISOString());
    configurePaymentCore({ db: legacy });
    const row = await getOrder("legacy-1");
    expect(row?.id).toBe("legacy-1");
    const cols = legacy.raw.prepare("PRAGMA table_info(payment_orders)").all()
      .map((c: any) => c.name);
    for (const legacyCol of ["community_id", "tier", "offer_id", "duration_days"])
      expect(cols).not.toContain(legacyCol);
    expect(cols).toContain("guest_token_hash");
    // Mega D3: no legacy-alias rewrite migration remains (G0 proved
    // zero such rows in staging+production before removal).
    // Restore main test db for any later tests.
    configurePaymentCore({ db, media });
  });
});

describe("Stage 3 kabari owner (LT-11)", () => {
  test("onProofSubmitted dispatch + fallback alert + paid-alert", async () => {
    const proofCalls: ConfirmedOrder[] = [];
    registerSeller("stage3-shop", {
      onPaid: async () => {},
      onProofSubmitted: async (o) => { proofCalls.push(o); },
      resolveAlertEmails: async () => ["owner@stage3.example"],
      resolveAlertPath: () => "/manage#payment",
    });
    configurePaymentCore({ db, media, origin: "https://shop.example", alertEmails: [] });
    const created: any = await createOrder({
      seller: "stage3-shop",
      product: { ref: "p1", title: "Stage3", amount: 10000 },
      buyer: { email: "buyer@stage3.example", name: "Buyer" },
      dedupeKey: "stage3-1", preselectMethod: "bank-transfer",
    } as any);
    const up = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST", headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "upload-proof", order_id: created.orderId,
        guest_token: created.guestToken,
        proof_base64: Buffer.from(PNG).toString("base64"), content_type: "image/png" }),
    }));
    expect(up.status).toBe(200);
    expect(proofCalls.length).toBe(1);
    let emails: any[] = await listOrderCashierEmails(created.orderId);
    // One door: proof-alert email is payment's, sent even though the
    // seller handler ran (handler = bell only). Exactly one.
    expect(emails.filter((e) => e.kind === "proof-alert")).toHaveLength(1);
    expect(emails.find((e) => e.kind === "proof-alert")?.recipient)
      .toBe("owner@stage3.example");
    await adminMarkPaid(created.orderId, "owner");
    emails = await listOrderCashierEmails(created.orderId);
    const paidAlert = emails.find((e) => e.kind === "paid-alert");
    expect(paidAlert?.recipient).toBe("owner@stage3.example");
    expect(paidAlert?.html?.includes("/manage#payment")).toBe(true);
    expect(emails.some((e) => e.kind === "paid")).toBe(true);
    configurePaymentCore({ db, media, alertEmails: ["ops@example.com"] });
  });
});

describe("alert buyer exclusion + order email final total", () => {
  test("unselected: no order email; select method: one email, final total", async () => {
    configurePaymentCore({ db, media, origin: "https://shop.example", alertEmails: ["ops@example.com"] });
    const created: any = await createOrder({
      seller: "ticket-shop",
      product: { ref: "event-2", title: "Workshop 2", amount: 149000 },
      buyer: { email: "late@example.com", name: "Late" },
      dedupeKey: "late@example.com:event-2",
    } as any);
    expect(created.order.method).toBe("unselected");
    let emails: any[] = await listOrderCashierEmails(created.orderId);
    expect(emails.filter((e) => e.kind === "order-created")).toHaveLength(0);
    const sel = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST", headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "select-method", order_id: created.orderId,
        guest_token: created.guestToken, method: "bank-transfer" }),
    }));
    expect(sel.status).toBe(200);
    const row = await getOrder(created.orderId);
    expect(row!.total).toBeGreaterThan(149000);
    emails = await listOrderCashierEmails(created.orderId);
    const createdMails = emails.filter((e) => e.kind === "order-created");
    expect(createdMails).toHaveLength(1);
    expect(createdMails[0].text).toContain(formatIdr(row!.total));
    expect(createdMails[0].text).not.toContain("Rp149.000.");
  });
  test("buyer who is staff gets no alert for own order; other staff does", async () => {
    registerSeller("staff-buyer-shop", {
      onPaid: async () => {},
      resolveAlertEmails: async () => ["staffbuyer@example.com", "otherstaff@example.com"],
    });
    configurePaymentCore({ db, media, origin: "https://shop.example", alertEmails: [] });
    const created: any = await createOrder({
      seller: "staff-buyer-shop",
      product: { ref: "p9", title: "StaffBuy", amount: 50000 },
      buyer: { email: "staffbuyer@example.com", name: "Staff Buyer" },
      dedupeKey: "staffbuyer-1", preselectMethod: "bank-transfer",
    } as any);
    const up = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST", headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "upload-proof", order_id: created.orderId,
        guest_token: created.guestToken,
        proof_base64: Buffer.from(PNG).toString("base64"), content_type: "image/png" }),
    }));
    expect(up.status).toBe(200);
    await adminMarkPaid(created.orderId, "owner");
    const emails: any[] = await listOrderCashierEmails(created.orderId);
    for (const kind of ["proof-alert", "paid-alert"]) {
      const alerts = emails.filter((e) => e.kind === kind);
      expect(alerts.map((e) => e.recipient)).toEqual(["otherstaff@example.com"]);
    }
    configurePaymentCore({ db, media, alertEmails: ["ops@example.com"] });
  });
});

describe("Fase A desk partial refund", () => {
  test("partial keeps paid status, full remaining refunds", async () => {
    const created = await createOrder({
      seller: "ticket-shop",
      product: { ref: "seat", title: "Seat", amount: 50000, currency: "IDR" },
      buyer: { userId: "u9", email: "nine@example.com", name: "Nine" },
      dedupeKey: "fase-a-partial", preselectMethod: "bank-transfer",
    });
    const owner = { id: "owner", isOwner: true };
    await deskOrderAction(owner, "mark-paid", created.orderId);
    const partial = await deskOrderAction(owner, "refund", created.orderId,
      { refundAmount: 20000, refundReason: "goodwill" });
    expect(partial.order?.status).toBe("paid");
    expect(partial.order?.refunded_amount).toBe(20000);
    // Fase 3: refund audit row landed with the money transition,
    // reason in its own column (not buried in detail).
    const audit = db.raw.query(
      `SELECT action, detail, reason FROM payment_audit_log
        WHERE order_id = ? AND action LIKE 'order.refund%' ORDER BY created_at, id`,
    ).all(created.orderId) as any[];
    expect(audit).toHaveLength(1);
    expect(audit[0].action).toBe("order.refund-partial");
    expect(audit[0].reason).toBe("goodwill");
    expect(audit[0].detail).not.toContain("goodwill");
    const full = await deskOrderAction(owner, "refund", created.orderId);
    expect(full.order?.status).toBe("refunded");
    expect(full.order?.refunded_amount).toBe(50000);
  });
});
