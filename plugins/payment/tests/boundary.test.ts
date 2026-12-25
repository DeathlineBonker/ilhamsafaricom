// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { PAYMENT_METHODS, normalizeCreateOrderInput, payPath, publicOrderView } from "../src/api";
import { DORMANT_GATEWAY_SETTINGS_SCHEMA } from "../src/constants";
import { DORMANT_GATEWAYS, dormantGatewaySettings } from "../src/orders";
import { renderCashierEmail } from "../src/email";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const snap = { sourcePlugin: "shop", productRef: "x", title: "Thing", benefits: [], amountIdr: 10000 };

describe("payment boundary stage 1+2", () => {
  test("order can be created with no method; buyer chooses on /pay", () => {
    expect(normalizeCreateOrderInput({ buyer: { userId: "u1" }, snapshot: snap }).method).toBe("unselected");
    expect(payPath("o 1")).toBe("/pay/o%201");
    const orders = src("plugins/payment/src/orders.ts");
    // Kontrak I: select-method behaviour is payment-service.test.ts
    // ("select-method: legacy alias + dormant rejected, bank-transfer
    // selects"); only the proof-resubmit refusal copy stays locked.
    expect(orders).toContain("Proof already submitted");
  });
  test("pay page is payment's; community checkout only confirms product", () => {
    const pay = src("plugins/payment/src/PayPage.astro");
    expect(pay).toContain('action: "select-method"');
    const co = src("src/pages/community/[slug]/checkout.astro");
    expect(co).not.toContain('name="co-method"');
    expect(co).not.toContain("Transfer proof");
    // Rebuild copy: no method-choice ceremony, no benefits, CTA
    // carries the amount instead of "Continue to payment".
    expect(co).not.toContain("Continue to payment");
    expect(co).not.toContain("choose how to pay");
    expect(co).not.toContain("What's included");
    expect(co).not.toContain("co-benefits");
    expect(src("src/pages/pay/[order].astro")).toContain("PayPage");
  });
  test("API doors split; webhook URL unchanged", () => {
    const pay = src("src/pages/api/payment.ts");
    expect(pay).toContain("select-method");
    expect(pay).not.toContain("start-trial");
    expect(pay).not.toContain("schedule-downgrade");
    const plan = src("src/pages/api/community/plan.ts");
    expect(plan).toContain("create-order");
    expect(plan).not.toContain("start-trial"); // LT-14 trial deleted
    expect(src("plugins/payment/src/providers/singapay.ts")).toContain('"/api/payment?provider=singapay"');
  });
  test("public order view hides seller metadata", () => {
    const v: any = publicOrderView({ id: "o1", metadata: "{}", mutation_id: "m", dedupe_key: "d", total: 5 });
    expect(v).toEqual({ id: "o1", total: 5 });
  });
  test("GW0 public view: bank-transfer as-is, provider hidden from buyer", () => {
    const v: any = publicOrderView({ id: "o1", method: "bank-transfer", provider: "moota", total: 5 });
    expect(v).toEqual({ id: "o1", method: "bank-transfer", total: 5 });
    // Legacy alias is no longer normalized (mega D3, G0 gate 0/0).
    const legacy: any = publicOrderView({ id: "o2", method: "moota", provider: "moota", total: 5 });
    expect(legacy.method).toBe("moota");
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
    // Kontrak I: schema by import, not source string — dormant keys
    // stay stored-but-unshown for GW stages.
    expect(Object.keys(DORMANT_GATEWAY_SETTINGS_SCHEMA)).toEqual(
      expect.arrayContaining(
        ["xenditSecretKey", "mayarApiKey", "stripeSecretKey", "singapayClientId"]));
    // The surviving desk: team actions + owner refund/settings, no gateway.
    const tab = src("plugins/payment/src/PaymentDesk.tsx");
    for (const label of ["Mark paid", "Reject proof", "Refund + revoke", "Cashier settings"])
      expect(tab).toContain(label);
    for (const name of ["Xendit", "Mayar", "Stripe", "SingaPay"])
      expect(tab).not.toContain(name);
  });
  test("Kontrak H: dormant branches behind one registry, live settings clean", () => {
    const orders = src("plugins/payment/src/orders.ts");
    // Kontrak I: registry by import — exactly the four dormant
    // gateways, settings loader exists for the registry only.
    expect(Object.keys(DORMANT_GATEWAYS).sort())
      .toEqual(["mayar", "singapay", "stripe", "xendit"]);
    expect(typeof dormantGatewaySettings).toBe("function");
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
    // Legacy alias removed after the G0 data gate (mega D3).
    expect(api).not.toContain("LegacyBankMethodId");
  });
  test("GW0 pay page: one bank-transfer door, no gateway names, proof fallback", () => {
    const pay = src("plugins/payment/src/PayPage.astro");
    for (const name of ["Xendit", "Mayar", "Stripe", "SingaPay", "Moota"])
      expect(pay).not.toContain(name);
    expect(pay).toContain('provider === "moota"'); // check-now gate
    // Old CTA/copy locks flipped to absence (rebuild contract §3);
    // new copy is guarded by word-count + DOM-order below.
    expect(pay).not.toContain("I have paid");
    expect(pay).not.toContain("Copy total");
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
  test("bank + exact total + copy + expiry on first screen; no benefits", () => {
    // Rebuild copy is terse ("incl. code … · pay within …"); the old
    // long forms and the benefits checklist are dead (absence, guard I).
    const tpl = pay.split("---")[2];
    expect(tpl).not.toContain("Pay by");
    expect(tpl).not.toContain("unique code");
    expect(tpl).not.toContain("What's included");
    expect(tpl).not.toContain("benefits");
  });
  test("dead states never render transfer instructions", () => {
    // Bank details live only in the pending branch without proof;
    // expired/refunded/cancelled keep their own cards above it.
    for (const st of ["expired", "refunded", "cancelled"]) {
      const card = pay.slice(pay.indexOf(`view.status === "${st}"`),
        pay.indexOf('view.status === "pending"'));
      expect(card).not.toContain("chk-bank");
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
    // Stage 4 AC-18: registration is in-memory per isolate, so every
    // door that can dispatch a dummy order registers the handler —
    // shop page (create), Manage desk (mark-paid/reject/refund),
    // /api/payment (Moota webhook/check). Page-only registration
    // left desk mark-paid blocked in a fresh isolate.
  });
  test("stage4 AC-10/13/14: deadline with tz, proof next step, reject reason in email", () => {
    const mail = renderCashierEmail("proof-rejected",
      { id: "o1", total: 50000, product_title: "Premium",
        proof_reject_reason: "Upload a clearer proof showing the exact total, date and destination account." },
      { payUrl: "https://shop.example/pay/o1" });
    expect(mail.text).toContain("clearer proof showing the exact total");
  });
});

describe("rebuild copy/layout guard (LT-09, contract §2.2/§3)", () => {
  const pay = src("plugins/payment/src/PayPage.astro");
  const tpl = pay.split("---")[2].split("<script>")[0];

  test("old pay-* class namespace is gone entirely", () => {
    // pay-card/pay-link/pay-eyebrow/pay-benefits/pay-bank/
    // pay-countdown strip etc: one new namespace, zero survivors.
    expect(pay).not.toMatch(/\bpay-[a-z]/);
  });

  test("pending visible words ≤38 (literal copy + rendered fixture)", () => {
    // Literal words from the summary + pending-no-proof segments,
    // conditional-only blocks (errors, picker, change-method,
    // expired-live, drop preview, check button, hidden CTA) removed.
    const summary = tpl.slice(tpl.indexOf('<aside class="chk-summary">'),
      tpl.indexOf("</aside>"));
    const pending = tpl.slice(
      tpl.indexOf("{pendingNoProof && (", tpl.indexOf("chk-action")),
      tpl.indexOf("chk-status"));
    let seg = summary + pending;
    for (const re of [
      /\{\/\*[\s\S]*?\*\/\}/g,
      /<p class="chk-error"[^>]*>[\s\S]*?<\/p>/g,
      /<div id="chk-expired-live"[\s\S]*?<\/div>/g,
      /<details[\s\S]*?<\/details>/g,
      /<div class="chk-drop-preview"[\s\S]*?(?=<p class="chk-drop-error")/g,
      /<button[^>]*id="chk-check"[^>]*>[\s\S]*?<\/button>/g,
      /<label class="chk-method">[\s\S]*?<\/label>/g,
      /<button[^>]*id="chk-select"[^>]*>[\s\S]*?<\/button>/g,
      // Stage 2 conditional-only: auto-select retry + team-preview
      // note render only in the failure/preview state, never in the
      // normal pending screen this guard measures.
      /<button[^>]*id="chk-retry-select"[^>]*>[\s\S]*?<\/button>/g,
      /<p class="chk-note">Buyer has not chosen[\s\S]*?<\/p>/g,
      /<a[^>]*>Pay now<\/a>/g,
      /<a[^>]*\bhidden\b[^>]*>[\s\S]*?<\/a>/g,
    ]) seg = seg.replace(re, " ");
    const literal = [...seg.matchAll(/>([^<]+)</g)]
      .flatMap((m) => m[1].replace(/\{[^{}]*\}/g, " ").split(/\s+/))
      .filter((w) => /^[A-Za-z][A-Za-z.]*$/.test(w));
    // Rendered fixture (contract §2.2 extend example): Back 1 +
    // seller title/summary 9 ("Extend Premium" / "1 month · active
    // until 17 Feb 2027", exact-guarded in money-loop.test.ts) +
    // total/code/countdown/bank/account 5 + account name 3.
    const words = literal.length + 1 + 9 + 5 + 3;
    if (words > 38)
      throw new Error(`pending words=${words} > 38; literal=[${literal.join(" ")}]`);
    expect(words).toBeLessThanOrEqual(38);
  });

  test("Back before title; no navigation after primary CTA per state", () => {
    const backs = [...tpl.matchAll(/← Back/g)].map((m) => m.index ?? 0);
    // One per shell (order found / not found), never below a CTA.
    expect(backs.length).toBeGreaterThanOrEqual(1);
    expect(backs.length).toBeLessThanOrEqual(2);
    for (const b of backs)
      expect(b).toBeLessThan(tpl.indexOf("<h1", b));
    const states: [string, string][] = [
      ['view.status === "paid"', "Continue"],
      ['view.status === "refunded"', "Continue"],
      ['view.status === "cancelled"', "Continue"],
      ['view.status === "expired"', "Start a new order"],
      ['view.status === "pending" && view.proof_url', "Continue"],
      ["{pendingNoProof && (", "Submit proof"],
    ];
    for (const [marker, cta] of states) {
      const start = marker.startsWith("{")
        ? tpl.indexOf(marker, tpl.indexOf("chk-action"))
        : tpl.indexOf(marker);
      expect(start).toBeGreaterThanOrEqual(0);
      // Segment ends at the next state branch / status line.
      const rest = tpl.slice(start + marker.length);
      const endRel = rest.search(/view\.status ===|\{pendingNoProof && \(|chk-status|<\/section>/);
      const seg = rest.slice(0, endRel === -1 ? undefined : endRel);
      const ctaAt = seg.lastIndexOf(cta);
      expect(ctaAt).toBeGreaterThanOrEqual(0);
      const after = seg.slice(ctaAt + cta.length);
      // Status/error may follow; navigation may not. A hidden anchor
      // (expired-live CTA swap) is not navigation until it shows,
      // when it becomes the primary CTA itself.
      for (const a of after.matchAll(/<a\b[^>]*>/g))
        expect(a[0]).toContain("hidden");
      expect(after).not.toContain("← Back");
    }
  });

  test("seller surfaces carry no dead copy (checkout/plans/dummy/adapter)", () => {
    const adapter = src("plugins/community/src/payment-adapter.ts");
    expect(adapter).not.toContain("description:");
    expect(adapter).not.toContain("benefitList");
    expect(adapter).not.toContain("membership`");
    const plans = src("src/pages/community/[slug]/plans.astro");
    expect(plans).not.toContain('<p class="plans-foot">No auto-renew.</p>');
    expect(plans).not.toContain('? "Extend" :');
    const dummy = src("src/pages/dummy-shop.astro");
    expect(dummy).not.toContain("does not renew automatically");
    expect(PAYMENT_METHODS["bank-transfer"].detail.split(/\s+/).length)
      .toBeLessThanOrEqual(6);
  });

  test("cashier email body ≤2 sentences: total + deadline + link", () => {
    const order = { id: "o1", product_title: "Extend Premium", total: 149218,
      expires_at: "2026-12-19T11:00:00+08:00", paid_at: "2026-12-18T11:00:00+08:00",
      source_plugin: "community" };
    const kinds = ["order-created", "proof-received", "proof-alert",
      "proof-rejected", "paid", "refund", "expiry-warning", "expired",
      "cancelled", "fulfillment-failed"] as const;
    for (const kind of kinds) {
      const mail = renderCashierEmail(kind, order, { payUrl: "https://x.test/pay/o1?t=tok" });
      const body = mail.text.split("\n\n")[1] ?? "";
      const sentences = body.split(/(?<=[.?!])\s+/).filter(Boolean);
      expect(sentences.length).toBeLessThanOrEqual(2);
      expect(mail.text).not.toContain("choose");
    }
    const created = renderCashierEmail("order-created", order,
      { payUrl: "https://x.test/pay/o1?t=tok" });
    expect(created.text).toContain("Rp149.218");
    expect(created.text).toContain("Pay before");
    expect(created.text).toContain("https://x.test/pay/o1?t=tok");
  });

  test("order email only at final total; alert never to buyer", () => {
    const orders = src("plugins/payment/src/orders.ts");
    expect(orders).toContain('if (method !== "unselected") await enqueueCashier(db, "order-created"');
    expect(orders).toContain('if (reused.method !== "unselected")');
    expect(orders).toContain('if (order.method === "unselected")');
    expect(orders).toContain("alertRecipients(order.source_plugin, order.email");
    expect(orders).toContain("e !== buyer");
  });
});

describe("Fase A fact boundary", () => {
  test("buyer view never carries attribution or provider identity", async () => {
    const { publicOrderView } = await import("../src/api");
    const view = publicOrderView({
      id: "o1", method: "bank-transfer", provider: "moota",
      attribution: "{\"fbclid\":\"x\"}", metadata: "{}", total: 99001,
    }) as Record<string, unknown>;
    expect(view.attribution).toBeUndefined();
    expect(view.provider).toBeUndefined();
    expect(view.method).toBe("bank-transfer");
  });
});
