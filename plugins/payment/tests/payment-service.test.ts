// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test, beforeAll } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import {
  configurePaymentCore, createOrder, drainCashierEmailQueue, getSellerOrder,
  handlePaymentRequest, listSellerOrders, payPath, registerSeller,
  retryFulfillmentQueue, type ConfirmedOrder,
} from "../src/public";
import { canMarkPaid, canRefundPaymentOrder, namespacedDedupeKey } from "../src/api";
import { formatIdr } from "../src/format";
import { proofKeyFromUrl, validateProofUpload } from "../src/proof";
import { getOrder, listOrderCashierEmails, verifyGuestToken } from "../src/orders";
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
      siteOrigin: "https://shop.example",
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
    expect(matchMutations([{ id: "l", total: 50000, method: "manual-bank", ...win }], muts).length).toBe(1);
    expect(matchMutations([{ id: "l2", total: 50000, method: "moota", ...win }], muts).length).toBe(1);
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
      preselectMethod: "manual-bank",
    });
    expect(created.method).toBe("bank-transfer"); // legacy manual-bank alias normalized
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
      buyer: { email: "g2@example.com" }, preselectMethod: "manual-bank",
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

    // Seller without handlers: refund blocked explicitly.
    const orphan = await createOrder({
      seller: "handlerless", product: { ref: "y", title: "Y", amount: 10000 },
      buyer: { email: "g3@example.com" }, preselectMethod: "manual-bank",
    });
    await adminMarkPaid(orphan.orderId, "team-1", { id: "team-1", canMarkPaid: true });
    const orphanRow = await getOrder(orphan.orderId);
    expect(orphanRow?.fulfillment_status).toBe("failed");
    await expect(adminRefundOrder(
      orphan.orderId, "owner-1", { id: "owner-1", isOwner: true, canRefund: true }))
      .rejects.toThrow(/refund blocked/);
    expect((await getOrder(orphan.orderId))?.status).toBe("paid");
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
      buyer: { email: "g4@example.com" }, preselectMethod: "manual-bank",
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

  test("select-method: legacy alias selects bank-transfer, dormant rejected", async () => {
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
    const ok = await handlePaymentRequest(new Request("https://shop.example/api/payment", {
      method: "POST", headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
      body: JSON.stringify({ action: "select-method", order_id: created.orderId,
        guest_token: created.guestToken, method: "manual-bank" }),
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
      buyer: { email: "g6@example.com" }, preselectMethod: "moota",
    });
    expect(created.method).toBe("bank-transfer"); // legacy moota alias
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
    expect(src).toContain("method IN ('bank-transfer', 'manual-bank', 'moota')");
    expect(src).not.toContain("DEFAULT 'community'");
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
    // GW0 legacy bank rows present before first boot: migration must
    // rewrite them to bank-transfer/manual|moota, totals untouched.
    const now0 = new Date().toISOString();
    const exp0 = new Date(Date.now() + 3600_000).toISOString();
    legacy.raw.prepare(
      `INSERT INTO payment_orders (id, user_id, amount_idr, unique_code, total,
         source_plugin, method, provider, created_at, expires_at)
       VALUES ('legacy-manual', 'u1', 5000, 7, 5007, 'community', 'manual-bank', 'manual-bank', ?, ?),
              ('legacy-moota', 'u1', 6000, 8, 6008, 'community', 'moota', 'moota', ?, ?)`,
    ).run(now0, exp0, now0, exp0);
    configurePaymentCore({ db: legacy });
    const row = await getOrder("legacy-1");
    expect(row?.id).toBe("legacy-1");
    const cols = legacy.raw.prepare("PRAGMA table_info(payment_orders)").all()
      .map((c: any) => c.name);
    for (const legacyCol of ["community_id", "tier", "offer_id", "duration_days"])
      expect(cols).not.toContain(legacyCol);
    expect(cols).toContain("guest_token_hash");
    const lm = await getOrder("legacy-manual");
    expect(lm?.method).toBe("bank-transfer"); expect(lm?.provider).toBe("manual");
    expect(lm?.total).toBe(5007);
    const lmo = await getOrder("legacy-moota");
    expect(lmo?.method).toBe("bank-transfer"); expect(lmo?.provider).toBe("moota");
    const rawRows = legacy.raw.prepare(
      "SELECT id, method, provider FROM payment_orders WHERE id LIKE 'legacy-%' ORDER BY id").all();
    expect(rawRows).toContainEqual({ id: "legacy-manual", method: "bank-transfer", provider: "manual" });
    expect(rawRows).toContainEqual({ id: "legacy-moota", method: "bank-transfer", provider: "moota" });
    // Restore main test db for any later tests.
    configurePaymentCore({ db, media });
  });
});
