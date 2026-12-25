// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { hmacSha256Hex, matchMutations, parseMutations, verifyWebhookSignature } from "../src/moota";
import { formatIdr } from "../../../src/lib/format";
import { availableMethods, isPaymentMethodId, parseMethodPrefs, validateSnapshot } from "../src/api";

describe("moota matching", () => {
  test("parses webhook array and matches exact total credit only", () => {
    const muts = parseMutations([
      { account_number: "1", amount: 150123, type: "CR", mutation_id: "a" },
      { account_number: "1", amount: 150124, type: "DB", mutation_id: "b" },
      { amount: "bad", type: "CR" },
    ]);
    expect(muts.length).toBe(2);
    const matched = matchMutations(
      [{ id: "o1", total: 150123 }, { id: "o2", total: 150124 }], muts);
    expect(matched.map((m) => m.order.id)).toEqual(["o1"]);
  });
  test("one mutation cannot pay two orders", () => {
    const muts = parseMutations([{ amount: 100, type: "CR", mutation_id: "x" }]);
    expect(matchMutations([{ id: "a", total: 100 }, { id: "b", total: 100 }], muts).length).toBe(1);
  });
  test("webhook signature HMAC-SHA256", async () => {
    const body = JSON.stringify([{ amount: 100, type: "CR" }]);
    const sig = await hmacSha256Hex("secret", body);
    expect(await verifyWebhookSignature("secret", body, sig)).toBe(true);
    expect(await verifyWebhookSignature("secret", body, "0".repeat(64))).toBe(false);
    expect(await verifyWebhookSignature("", body, sig)).toBe(false);
  });
  test("formatIdr", () => { expect(formatIdr(150123)).toContain("150"); });
});

describe("P0 mutation replay guard", () => {
  const order = {
    id: "o1", total: 150123,
    created_at: "2026-12-12T10:00:00.000Z", expires_at: "2026-12-13T10:00:00.000Z",
  };
  const mut = (over: object) => ({
    account_number: "1234567890", amount: 150123, type: "CR",
    mutation_id: "m1", date: "2026-12-12T11:00:00.000Z", ...over,
  });
  test("fresh in-window mutation matches", () => {
    expect(matchMutations([order], [mut({})]).length).toBe(1);
  });
  test("already-consumed mutation_id never pays again", () => {
    expect(matchMutations([order], [mut({})], { usedMutationIds: new Set(["m1"]) }).length).toBe(0);
  });
  test("old mutation cannot pay a future order (replay)", () => {
    expect(matchMutations([order], [mut({ date: "2026-12-01T11:00:00.000Z" })]).length).toBe(0);
  });
  test("mutation after expiry does not match; missing date rejected", () => {
    expect(matchMutations([order], [mut({ date: "2026-12-14T11:00:00.000Z" })]).length).toBe(0);
    expect(matchMutations([order], [mut({ date: undefined })]).length).toBe(0);
  });
  test("account mismatch rejected, formatted account accepted", () => {
    expect(matchMutations([order], [mut({ account_number: "999" })], { accountNumber: "1234567890" }).length).toBe(0);
    expect(matchMutations([order], [mut({})], { accountNumber: "1234-5678-90" }).length).toBe(1);
  });
  test("space-separated Moota date parses", () => {
    expect(matchMutations([order], [mut({ date: "2026-12-12 11:00:00" })]).length).toBe(1);
  });
});

describe("P1-7 late-payment recovery window", () => {
  const expired = {
    id: "o1", total: 150123,
    created_at: "2026-12-10T10:00:00.000Z", expires_at: "2026-12-11T10:00:00.000Z",
  };
  const mut = (date: string) => ({
    account_number: "1234567890", amount: 150123, type: "CR", mutation_id: "late1", date,
  });
  const grace = { lateGraceMs: 72 * 3600_000 };
  test("transfer 2 days after expiry still pays its expired order", () => {
    expect(matchMutations([expired], [mut("2026-12-13T10:00:00.000Z")], grace).length).toBe(1);
  });
  test("transfer beyond 72h grace does not auto-match (admin recovery)", () => {
    expect(matchMutations([expired], [mut("2026-12-15T10:00:00.000Z")], grace).length).toBe(0);
  });
  test("without grace, post-expiry still rejected (P0 window intact)", () => {
    expect(matchMutations([expired], [mut("2026-12-12T10:00:00.000Z")]).length).toBe(0);
  });
  test("pending order wins a mutation over an expired one (order matters)", () => {
    const pending = { ...expired, id: "o2", created_at: "2026-12-12T09:00:00.000Z", expires_at: "2026-12-13T09:00:00.000Z" };
    const matched = matchMutations([pending, expired], [mut("2026-12-12T10:00:00.000Z")], grace);
    expect(matched.map((m) => m.order.id)).toEqual(["o2"]);
  });
});

describe("Stage 1 method selection + snapshot", () => {
  test("GW0 one door: bank configured = bank-transfer only, moota changes confirmation not choice", () => {
    expect(availableMethods({ bankConfigured: false, mootaConfigured: true })).toEqual([]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: false }).map(m => m.id)).toEqual(["bank-transfer"]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: true }).map(m => m.id)).toEqual(["bank-transfer"]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: true })[0].automatic).toBe(true);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: false })[0].automatic).toBe(false);
    // Legacy alias prefs are dead (mega D3): they disable/order
    // nothing; only the real id operates the one door.
    expect(availableMethods({ bankConfigured: true, mootaConfigured: true }, parseMethodPrefs("moota", null)).map(m => m.id)).toEqual(["bank-transfer"]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: false }, parseMethodPrefs("manual-bank", null)).map(m => m.id)).toEqual(["bank-transfer"]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: false }, parseMethodPrefs("bank-transfer", null))).toEqual([]);
    expect(parseMethodPrefs("manual-bank,xendit", "moota,stripe")).toEqual({ disabled: [], order: [] });
    expect(parseMethodPrefs("bank-transfer", "bank-transfer")).toEqual({ disabled: ["bank-transfer"], order: ["bank-transfer"] });
  });
  test("GW0 buyer labels carry no gateway/manual names", () => {
    for (const m of Object.values(PAYMENT_METHODS)) {
      expect(`${m.label} ${m.detail}`).not.toMatch(/xendit|mayar|stripe|singapay|moota|manual/i);
    }
    expect(PAYMENT_METHODS["bank-transfer"].label).toBe("Bank transfer");
  });
  test("snapshot validates price and cleans benefits", () => {
    const s = validateSnapshot({ sourcePlugin: "community", productRef: "premium", title: "Premium membership", benefits: [" A ", "", "B"], periodLabel: "1 year", amountIdr: 100000 });
    expect(s.benefits).toEqual(["A", "B"]);
    expect(() => validateSnapshot({ sourcePlugin: "c", productRef: "x", title: "X", benefits: [], amountIdr: 0 })).toThrow();
  });
});

import { createXenditInvoice, validateXenditCallback, verifyCallbackToken } from "../src/providers/xendit";
describe("xendit provider", () => {
  test("Kontrak H dormant: catalog has no gateway input, never offered", () => {
    expect(availableMethods({ bankConfigured: false, mootaConfigured: false })).toEqual([]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: false }).map(m => m.id)).toEqual(["bank-transfer"]);
    expect(isPaymentMethodId("xendit")).toBe(false);
  });
  test("callback token constant-time check", () => {
    expect(verifyCallbackToken("tok123", "tok123")).toBe(true);
    expect(verifyCallbackToken("tok123", "tok124")).toBe(false);
    expect(verifyCallbackToken("", "tok123")).toBe(false);
    expect(verifyCallbackToken("tok123", null)).toBe(false);
  });
  test("callback validation amount/currency/external/status", () => {
    const order = { id: "ord1", total: 99000 };
    const good = { id: "inv1", external_id: "ord1", status: "PAID", paid_amount: 99000, currency: "IDR" };
    expect(validateXenditCallback(good, order)).toBe("inv1");
    expect(validateXenditCallback({ ...good, status: "SETTLED" }, order)).toBe("inv1");
    expect(validateXenditCallback({ ...good, paid_amount: 1000 }, order)).toBeNull();
    expect(validateXenditCallback({ ...good, currency: "USD" }, order)).toBeNull();
    expect(validateXenditCallback({ ...good, external_id: "other" }, order)).toBeNull();
    expect(validateXenditCallback({ ...good, status: "PENDING" }, order)).toBeNull();
  });
  test("create invoice request shape", async () => {
    let seen: any;
    const fake = async (url: string, init: any) => { seen = { url, init };
      return { ok: true, json: async () => ({ id: "inv1", invoice_url: "https://checkout.xendit.co/x", status: "PENDING", external_id: "ord1", amount: 99000 }) }; };
    const inv = await createXenditInvoice("xnd_development_test", {
      externalId: "ord1", amount: 99000, payerEmail: "a@b.c", description: "Premium",
      successUrl: "https://s/ok", failureUrl: "https://s/no" }, fake as any);
    expect(inv.invoice_url).toContain("xendit");
    expect(seen.url).toBe("https://api.xendit.co/v2/invoices");
    const body = JSON.parse(seen.init.body);
    expect(body.external_id).toBe("ord1"); expect(body.currency).toBe("IDR"); expect(body.amount).toBe(99000);
    expect(seen.init.headers.Authorization).toStartWith("Basic ");
  });
});

import { createMayarPayment, isMayarPaidEvent, mayarWebhookOrderId, validateMayarPayment } from "../src/providers/mayar";
describe("mayar provider", () => {
  test("Kontrak H dormant: catalog has no gateway input, never offered", () => {
    expect(availableMethods({ bankConfigured: false, mootaConfigured: false })).toEqual([]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: false }).map(m => m.id)).toEqual(["bank-transfer"]);
    expect(isPaymentMethodId("mayar")).toBe(false);
  });
  test("webhook event + order extraction", () => {
    const wh = { event: "payment.received", data: { id: "tx1", amount: 99000, extraData: { orderId: "ord1" } } };
    expect(isMayarPaidEvent(wh)).toBe(true);
    expect(isMayarPaidEvent({ event: "payment.reminder" })).toBe(false);
    expect(mayarWebhookOrderId(wh)).toBe("ord1");
    expect(mayarWebhookOrderId({ event: "payment.received", data: {} })).toBeNull();
  });
  test("API re-check validation status/amount/invoice", () => {
    const order = { total: 99000, provider_invoice_id: "pay1" };
    expect(validateMayarPayment({ id: "pay1", status: "paid", amount: 99000 }, order)).toBe("pay1");
    expect(validateMayarPayment({ id: "pay1", status: "unpaid", amount: 99000 }, order)).toBeNull();
    expect(validateMayarPayment({ id: "pay1", status: "paid", amount: 1000 }, order)).toBeNull();
    expect(validateMayarPayment({ id: "other", status: "paid", amount: 99000 }, order)).toBeNull();
    expect(validateMayarPayment(null, order)).toBeNull();
  });
  test("create payment request shape", async () => {
    let seen: any;
    const fake = async (url: string, init: any) => { seen = { url, init };
      return { ok: true, json: async () => ({ statusCode: 200, messages: "success", data: { id: "pay1", transactionId: "tx1", link: "https://x.myr.id/payments/abc" } }) }; };
    const pay = await createMayarPayment("key123", "https://api.mayar.io/hl/v2", {
      orderId: "ord1", amount: 99000, email: "a@b.c", name: "A", description: "Premium",
      redirectUrl: "https://s/ok", expiresAt: "2026-12-13T00:00:00.000Z" }, fake as any);
    expect(pay.link).toContain("myr.id");
    expect(seen.url).toBe("https://api.mayar.io/hl/v2/payments/create");
    const body = JSON.parse(seen.init.body);
    expect(body.amount).toBe(99000); expect(body.extraData.orderId).toBe("ord1");
    expect(seen.init.headers.Authorization).toBe("Bearer key123");
  });
});

import { createStripeCheckoutSession, stripeEventOrderId, validateStripeEvent, verifyStripeSignature } from "../src/providers/stripe";
describe("stripe provider", () => {
  test("Kontrak H dormant: catalog has no gateway input, never offered", () => {
    expect(availableMethods({ bankConfigured: false, mootaConfigured: false })).toEqual([]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: false }).map(m => m.id)).toEqual(["bank-transfer"]);
    expect(isPaymentMethodId("stripe")).toBe(false);
  });
  const ev = (over: any = {}) => ({ type: "checkout.session.completed",
    data: { object: { id: "cs_1", payment_status: "paid", amount_total: 9900000,
      currency: "idr", client_reference_id: "ord1", metadata: { order_id: "ord1" }, ...over } } });
  test("event validation amount x100/currency/metadata/session", () => {
    const order = { id: "ord1", total: 99000, provider_invoice_id: "cs_1" };
    expect(validateStripeEvent(ev(), order)).toBe("cs_1");
    expect(stripeEventOrderId(ev())).toBe("ord1");
    expect(validateStripeEvent(ev({ amount_total: 99000 }), order)).toBeNull(); // sen, not rupiah
    expect(validateStripeEvent(ev({ currency: "usd" }), order)).toBeNull();
    expect(validateStripeEvent(ev({ payment_status: "unpaid" }), order)).toBeNull();
    expect(validateStripeEvent(ev({ id: "cs_other" }), order)).toBeNull();
    expect(validateStripeEvent({ type: "payment_intent.succeeded", data: ev().data }, order)).toBeNull();
  });
  test("signature HMAC + tolerance + tamper", async () => {
    const secret = "whsec_test"; const raw = JSON.stringify(ev());
    const t = 1_700_000_000;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key,
      new TextEncoder().encode(`${t}.${raw}`)))].map(b => b.toString(16).padStart(2, "0")).join("");
    expect(await verifyStripeSignature(secret, raw, `t=${t},v1=${sig}`, t + 10)).toBe(true);
    expect(await verifyStripeSignature(secret, raw + " ", `t=${t},v1=${sig}`, t + 10)).toBe(false);
    expect(await verifyStripeSignature(secret, raw, `t=${t},v1=${sig}`, t + 1000)).toBe(false);
    expect(await verifyStripeSignature(secret, raw, null, t)).toBe(false);
    expect(await verifyStripeSignature("", raw, `t=${t},v1=${sig}`, t)).toBe(false);
  });
  test("create session request shape (form-encoded, IDR sen)", async () => {
    let seen: any;
    const fake = async (url: string, init: any) => { seen = { url, init };
      return { ok: true, json: async () => ({ id: "cs_1", url: "https://checkout.stripe.com/c/cs_1" }) }; };
    const s = await createStripeCheckoutSession("sk_test_x", {
      orderId: "ord1", amountIdr: 99000, email: "a@b.c", productName: "Premium membership",
      successUrl: "https://s/ok", cancelUrl: "https://s/no",
      expiresAt: new Date(Date.now() + 3600_000).toISOString() }, fake as any);
    expect(s.url).toContain("checkout.stripe.com");
    expect(seen.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    const body = new URLSearchParams(seen.init.body);
    expect(body.get("mode")).toBe("payment");
    expect(body.get("line_items[0][price_data][currency]")).toBe("idr");
    expect(body.get("line_items[0][price_data][unit_amount]")).toBe("9900000");
    expect(body.get("metadata[order_id]")).toBe("ord1");
    expect(seen.init.headers["Idempotency-Key"]).toBe("order-ord1");
  });
});

import { createSingaPayPaymentLink, normalizeJson, singapayWebhookRefs, validateSingaPayWebhook, verifySingaPayWebhook, SINGAPAY_WEBHOOK_ENDPOINT } from "../src/providers/singapay";
describe("singapay provider", () => {
  const cfg = { clientId: "cid", apiKey: "akey", clientSecret: "csecret", accountId: "01ULID", apiBase: "https://sandbox-payment-b2b.singapay.id" };
  const orderId = "123e4567-e89b-12d3-a456-426614174000";
  test("Kontrak H dormant: catalog has no gateway input, never offered", () => {
    expect(availableMethods({ bankConfigured: false, mootaConfigured: false })).toEqual([]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: false }).map(m => m.id)).toEqual(["bank-transfer"]);
    expect(isPaymentMethodId("singapay")).toBe(false);
  });
  const wh = (over: any = {}) => ({ success: true, data: {
    transaction: { reference_number: "18917720251110094037705", type: "pl", status: "paid",
      amount: { value: "99000.00", currency: "IDR" } },
    additional_info: { payment_link: { id: 189, reff_no: orderId, total_amount: "99000.00",
      optional_metadata: { order_id: orderId } } }, ...over } });
  test("webhook validation amount/currency/status/link", () => {
    const order = { id: orderId, total: 99000, provider_invoice_id: "189" };
    expect(validateSingaPayWebhook(wh(), order)).toBe("18917720251110094037705");
    expect(singapayWebhookRefs(wh()).paymentLinkId).toBe("189");
    const badAmount = wh(); badAmount.data.transaction.amount.value = "1000.00";
    badAmount.data.additional_info.payment_link.total_amount = "1000.00";
    expect(validateSingaPayWebhook(badAmount, order)).toBeNull();
    const unpaid = wh(); unpaid.data.transaction.status = "pending";
    expect(validateSingaPayWebhook(unpaid, order)).toBeNull();
    expect(validateSingaPayWebhook(wh(), { ...order, provider_invoice_id: "999" })).toBeNull();
  });
  test("signature HMAC-SHA512 normalized JSON + tolerance + tamper", async () => {
    const raw = JSON.stringify(wh());
    const t = 1_700_000_000;
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256",
      new TextEncoder().encode(JSON.stringify(normalizeJson(JSON.parse(raw))))))]
      .map(b => b.toString(16).padStart(2, "0")).join("");
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(cfg.clientSecret),
      { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
    const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key,
      new TextEncoder().encode(`POST:${SINGAPAY_WEBHOOK_ENDPOINT}:tok123:${hash}:${t}`)))]
      .map(b => b.toString(16).padStart(2, "0")).join("");
    const headers = { signature: sig, timestamp: String(t), authorization: "Bearer tok123", partnerId: cfg.apiKey };
    expect(await verifySingaPayWebhook(cfg, raw, headers, SINGAPAY_WEBHOOK_ENDPOINT, t + 10)).toBe(true);
    expect(await verifySingaPayWebhook(cfg, raw.replace("99000", "1000"), headers, SINGAPAY_WEBHOOK_ENDPOINT, t + 10)).toBe(false);
    expect(await verifySingaPayWebhook(cfg, raw, headers, SINGAPAY_WEBHOOK_ENDPOINT, t + 1000)).toBe(false);
    expect(await verifySingaPayWebhook(cfg, raw, { ...headers, partnerId: "other" }, SINGAPAY_WEBHOOK_ENDPOINT, t)).toBe(false);
  });
  test("create payment link: token then v2 link request shape", async () => {
    const calls: any[] = [];
    const fake = async (url: string, init: any) => { calls.push({ url, init });
      return { ok: true, json: async () => url.includes("access-token")
        ? { status: 200, success: true, data: { access_token: "jwt123" } }
        : { status: 200, success: true, data: { id: 189, payment_url: "https://pay.singapay.id/x" } } }; };
    const link = await createSingaPayPaymentLink(cfg, {
      orderId, amount: 99000, description: "Premium membership",
      successUrl: "https://s/ok", expiredUrl: "https://s/no",
      expiresAt: "2026-12-13T00:00:00.000Z", customerName: "A", customerEmail: "a@b.c" }, fake as any);
    expect(link).toEqual({ id: "189", payment_url: "https://pay.singapay.id/x" });
    expect(calls[0].url).toBe("https://sandbox-payment-b2b.singapay.id/api/v1.1/access-token/b2b");
    expect(calls[0].init.headers["X-PARTNER-ID"]).toBe("akey");
    expect(calls[0].init.headers["X-CLIENT-ID"]).toBe("cid");
    expect(calls[0].init.headers["X-Signature"]).toHaveLength(128);
    expect(calls[1].url).toBe("https://sandbox-payment-b2b.singapay.id/api/v2.0/payment-link/01ULID");
    expect(calls[1].init.headers.Authorization).toBe("Bearer jwt123");
    const body = JSON.parse(calls[1].init.body);
    expect(body.reff_no).toBe(orderId); expect(body.total_amount).toBe(99000);
    expect(body.payment_link_type).toBe("total"); expect(body.max_usage).toBe(1);
    expect(body.optional_metadata.order_id).toBe(orderId);
  });
});

import {
  PAYMENT_METHODS, canCancelOrder, canRefundOrder, canRetryFulfillment,
  confirmedOrderFromRow, dedupeDecision, dispatchConfirmation, isPaymentAdmin,
  normalizeCreateOrderInput, orderDescription, parseMetadata, registerSeller,
  resolveReturnUrl, uniqueCodeFor, validateReturnUrl, type ConfirmedOrder,
} from "../src/api";

describe("A1 generic order input", () => {
  const snapshot = { sourcePlugin: "shop", productRef: "ebook-1", title: "Ebook", benefits: [], amountIdr: 50000 };
  test("guest buyer with email only; defaults applied", () => {
    const n = normalizeCreateOrderInput({ buyer: { email: " a@b.c " }, snapshot });
    expect(n.buyer).toEqual({ userId: null, email: "a@b.c", name: "" });
    expect(n.method).toBe("unselected"); // buyer chooses on /pay
    expect(normalizeCreateOrderInput({ buyer: { userId: "u1" }, snapshot, method: "bank-transfer" }).method).toBe("bank-transfer");
    // Legacy alias ids are rejected, never normalized (mega D3).
    for (const legacy of ["manual-bank", "moota"] as const)
      expect(() => normalizeCreateOrderInput({ buyer: { userId: "u1" }, snapshot, method: legacy as never }))
        .toThrow(/not available/);
    for (const gw of ["xendit", "mayar", "stripe", "singapay"] as const)
      expect(() => normalizeCreateOrderInput({ buyer: { userId: "u1" }, snapshot, method: gw }))
        .toThrow(/not available/);
    expect(n.returnUrl).toBeNull(); expect(n.dedupeKey).toBeNull(); expect(n.metadata).toEqual({});
    expect(n.snapshot.currency).toBe("IDR");
  });
  test("buyer needs userId or email; bad email rejected", () => {
    expect(() => normalizeCreateOrderInput({ buyer: {}, snapshot })).toThrow();
    expect(() => normalizeCreateOrderInput({ buyer: { name: "A" }, snapshot })).toThrow();
    expect(() => normalizeCreateOrderInput({ buyer: { email: "nope" }, snapshot })).toThrow();
    expect(normalizeCreateOrderInput({ buyer: { userId: "u1" }, snapshot }).buyer.userId).toBe("u1");
  });
  test("non-IDR currency rejected instead of silently mischarging", () => {
    expect(() => normalizeCreateOrderInput({ buyer: { userId: "u" }, snapshot: { ...snapshot, currency: "USD" } })).toThrow(/IDR/);
    expect(normalizeCreateOrderInput({ buyer: { userId: "u" }, snapshot: { ...snapshot, currency: "idr" } }).snapshot.currency).toBe("IDR");
  });
  test("returnUrl: relative and https ok, open-redirect/script schemes rejected", () => {
    expect(validateReturnUrl("/checkout?order=1")).toBe("/checkout?order=1");
    expect(validateReturnUrl("https://example.com/ok")).toBe("https://example.com/ok");
    expect(validateReturnUrl("")).toBeNull();
    expect(() => validateReturnUrl("//evil.example/ok")).toThrow();
    expect(() => validateReturnUrl("javascript:alert(1)")).toThrow();
    expect(() => validateReturnUrl("not a url")).toThrow();
  });
  test("metadata must be a plain, serializable, bounded object", () => {
    expect(() => normalizeCreateOrderInput({ buyer: { userId: "u" }, snapshot, metadata: [] as any })).toThrow();
    expect(() => normalizeCreateOrderInput({ buyer: { userId: "u" }, snapshot, metadata: { big: "x".repeat(9000) } })).toThrow();
    const n = normalizeCreateOrderInput({ buyer: { userId: "u" }, snapshot, metadata: { tier: "premium" }, dedupeKey: " u:premium " });
    expect(n.metadata).toEqual({ tier: "premium" }); expect(n.dedupeKey).toBe("u:premium");
  });
  test("method copy is product-neutral", () => {
    for (const m of Object.values(PAYMENT_METHODS)) {
      // Rebuild copy: one short instruction, no system explanation.
      expect(m.detail).toBe("Transfer the exact total incl. code.");
      expect(m.detail.toLowerCase()).not.toContain("plan");
      expect(m.detail.toLowerCase()).not.toContain("membership");
    }
  });
});

describe("A1 dedupe + unique code", () => {
  const existing = { method: "bank-transfer", amount_idr: 50000, source_plugin: "shop", product_ref: "ebook-1" };
  const want = { method: "bank-transfer" as const, amountIdr: 50000, sourcePlugin: "shop", productRef: "ebook-1" };
  test("reuse only when the charge is identical", () => {
    expect(dedupeDecision(null, want)).toBe("create");
    expect(dedupeDecision(existing, want)).toBe("reuse");
    expect(dedupeDecision(existing, { ...want, method: "xendit" })).toBe("retire"); // method switch
    expect(dedupeDecision(existing, { ...want, amountIdr: 60000 })).toBe("retire"); // price change
    expect(dedupeDecision(existing, { ...want, productRef: "ebook-2" })).toBe("retire");
  });
  test("unique code 1..999 for bank-transfer only", () => {
    expect(uniqueCodeFor("bank-transfer", () => 0)).toBe(1);
    expect(uniqueCodeFor("bank-transfer", () => 0.9999)).toBe(999);
    expect(uniqueCodeFor("manual-bank", () => 0)).toBe(0); // legacy alias dead
    for (const m of ["xendit", "mayar", "stripe", "singapay", "unselected"])
      expect(uniqueCodeFor(m, () => 0.5)).toBe(0);
  });
});

describe("A1 order state transitions", () => {
  test("cancel pending only, refund paid only", () => {
    expect(canCancelOrder("pending")).toBe(true);
    for (const s of ["paid", "expired", "cancelled", "refunded"] as const)
      expect(canCancelOrder(s)).toBe(false);
    expect(canRefundOrder("paid")).toBe(true);
    for (const s of ["pending", "expired", "cancelled", "refunded"] as const)
      expect(canRefundOrder(s)).toBe(false);
  });
  test("retry fulfillment only for paid + pending/failed", () => {
    expect(canRetryFulfillment({ status: "paid", fulfillment_status: "failed" })).toBe(true);
    expect(canRetryFulfillment({ status: "paid", fulfillment_status: "pending" })).toBe(true);
    expect(canRetryFulfillment({ status: "paid", fulfillment_status: "done" })).toBe(false);
    expect(canRetryFulfillment({ status: "pending", fulfillment_status: "failed" })).toBe(false);
    expect(canRetryFulfillment({ status: "refunded", fulfillment_status: "failed" })).toBe(false);
  });
  test("payment admin is the explicit isAdmin flag, never a role number", () => {
    // Kontrak D: payment never derives authority from a host role.
    expect(isPaymentAdmin({ id: "u", isAdmin: true })).toBe(true);
    expect(isPaymentAdmin({ id: "u", role: 50 } as any)).toBe(false);
    expect(isPaymentAdmin({ id: "u", isAdmin: false })).toBe(false);
    expect(isPaymentAdmin({ id: "u" })).toBe(false);
    expect(isPaymentAdmin(null)).toBe(false);
    expect(isPaymentAdmin({ isAdmin: true })).toBe(false);
  });
});

describe("A1 stored-row helpers", () => {
  test("return url resolution + legacy fallback", () => {
    expect(resolveReturnUrl({ id: "o1", return_url: "https://x.example/ok" }, "https://s.example"))
      .toBe("https://x.example/ok");
    expect(resolveReturnUrl({ id: "o1", return_url: "/thanks?order=o1" }, "https://s.example/"))
      .toBe("https://s.example/thanks?order=o1");
    expect(resolveReturnUrl({ id: "o1", return_url: null }, "https://s.example"))
      .toBe("https://s.example/pay/o1");
    // {order_id} placeholder: caller cannot know the id before creation.
    expect(resolveReturnUrl({ id: "o 1", return_url: "/community/sdq/checkout?order={order_id}" }, "https://s.example"))
      .toBe("https://s.example/community/sdq/checkout?order=o%201");
  });
  test("description falls back generic, never to a tier label", () => {
    expect(orderDescription({ product_title: "Ebook" })).toBe("Ebook");
    expect(orderDescription({ product_title: "" })).toBe("Purchase");
    expect(orderDescription({})).toBe("Purchase");
  });
  test("metadata parsing tolerates corrupt legacy values", () => {
    expect(parseMetadata('{"a":1}')).toEqual({ a: 1 });
    expect(parseMetadata("not json")).toEqual({});
    expect(parseMetadata("[1]")).toEqual({});
    expect(parseMetadata(null)).toEqual({});
  });
  test("confirmed order from generic guest row", () => {
    const c = confirmedOrderFromRow({
      id: "o1", source_plugin: "shop", product_ref: "ebook-1", tier: "",
      user_id: "", email: "a@b.c", buyer_name: "A", product_title: "Ebook",
      product_snapshot: JSON.stringify({ sourcePlugin: "shop", productRef: "ebook-1", title: "Ebook", benefits: [], amountIdr: 50000 }),
      metadata: '{"gift":true}', currency: "IDR",
      amount_idr: 50000, total: 50123, method: "bank-transfer", provider: "moota",
    });
    expect(c.method).toBe("bank-transfer"); expect(c.provider).toBe("moota");
    expect(c.userId).toBeNull();
    expect(c.buyerEmail).toBe("a@b.c"); expect(c.buyerName).toBe("A");
    expect(c.snapshot?.title).toBe("Ebook");
    expect(c.metadata).toEqual({ gift: true }); expect(c.currency).toBe("IDR");
  });
  test("confirmed order from legacy community row (no snapshot/metadata columns)", () => {
    const c = confirmedOrderFromRow({
      id: "o2", source_plugin: "community", product_ref: "", tier: "premium",
      user_id: "u1", email: "a@b.c", product_title: "",
      product_snapshot: "{}", amount_idr: 99000, total: 99000, method: "xendit",
      offer_id: "off1", duration_days: 365,
    });
    expect(c.method).toBe("xendit"); expect(c.provider).toBe("xendit"); // pre-GW0 hosted row untouched
    expect(c.productRef).toBe("premium"); expect(c.userId).toBe("u1");
    expect(c.snapshot?.offerId).toBe("off1"); expect(c.snapshot?.durationDays).toBe(365);
    expect(c.metadata).toEqual({}); expect(c.currency).toBe("IDR"); expect(c.buyerName).toBe("");
  });
});

describe("A1 fulfillment dispatch", () => {
  const order = (sourcePlugin: string): ConfirmedOrder => ({
    id: "o1", orderId: "o1", sourcePlugin, seller: sourcePlugin, productRef: "p1", userId: null,
    buyerEmail: "a@b.c", email: "a@b.c", buyerName: "A",
    buyer: { userId: null, email: "a@b.c", name: "A" },
    snapshot: null, product: null, metadata: {},
    currency: "IDR", amountIdr: 50000, amount: 50000, total: 50000, method: "bank-transfer", provider: "manual",
    status: "paid", proof: null, paidAt: null, refundedAmount: 0, disputeStatus: null, expiresAt: "2026-12-17T00:00:00Z",
    createdAt: "2026-12-16T00:00:00Z",
  });
  test("no handler registered -> failure with reason, never throws", async () => {
    const r = await dispatchConfirmation(order("unregistered-plugin"), "test");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("unregistered-plugin");
  });
  test("handler success receives the full confirmed order", async () => {
    let seen: ConfirmedOrder | null = null; let seenActor = "";
    registerSeller("test-shop-ok", { onPaid: async (o, actor) => { seen = o; seenActor = actor; } });
    const r = await dispatchConfirmation(order("test-shop-ok"), "xendit");
    expect(r).toEqual({ ok: true });
    expect(seen!.buyerEmail).toBe("a@b.c"); expect(seenActor).toBe("xendit");
  });
  test("handler error is captured for fulfillment_error", async () => {
    registerSeller("test-shop-boom", { onPaid: async () => { throw new Error("grant failed"); } });
    const r = await dispatchConfirmation(order("test-shop-boom"), "admin");
    expect(r).toEqual({ ok: false, error: "grant failed" });
  });
});

describe("Fase A provider classification", () => {
  test("non-paid events classify instead of vanishing", async () => {
    const { classifyXenditCallback } = await import("../src/providers/xendit");
    const { classifyMayarWebhook } = await import("../src/providers/mayar");
    const order = { id: "o1", total: 99000 };
    expect(classifyXenditCallback(
      { id: "i1", external_id: "o1", status: "EXPIRED", amount: 99000 }).kind)
      .toBe("expired");
    expect(classifyMayarWebhook(
      { event: "payment.expired", data: { id: "p1", amount: 99000 } }).kind)
      .toBe("expired");
    expect(classifyMayarWebhook(
      { event: "payment.received", data: { id: "p1", amount: 99000 } }).currency)
      .toBeNull();
  });
});
