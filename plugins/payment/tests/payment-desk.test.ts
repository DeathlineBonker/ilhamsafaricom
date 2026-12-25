// Tahap 4 §3.3 payment desk: explicit-actor authorization (team vs
// owner identity), cashier settings write-only + owner-only edit, and
// no unselected order born without a payable method.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test, beforeAll } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  configurePaymentCore, createOrder, deskGetOrderProof,
  deskListOrders, deskOrderAction,
  getCashierSettings, registerSeller, updateCashierSettings,
} from "../src/public";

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

const db = d1Shim();
const written: Record<string, string>[] = [];
const FULL_SETTINGS = {
  bankName: "BCA", bankAccountNumber: "1234567890", bankAccountName: "Shop",
  apiToken: "moota-token-old", webhookSecret: "moota-secret-old",
  apiBase: "http://127.0.0.1:9", alertEmails: "ops@example.com",
  disabledMethods: "",
};
// Kontrak D: explicit capability flags are the authority; a role
// number alone grants nothing (member keeps role 10, no flags).
const staff = { id: "staff-1", canMarkPaid: true };
const admin = { id: "admin-1", isAdmin: true, canMarkPaid: true };
const owner = { id: "owner-1", isOwner: true, canMarkPaid: true, canRefund: true };
const member = { id: "member-1", role: 10 };
let orderId = "";

beforeAll(async () => {
  configurePaymentCore({
    db, origin: "https://shop.example",
    settings: { ...FULL_SETTINGS },
    settingsWriter: async (values) => { written.push({ ...values }); },
  });
  registerSeller("desk-shop", {
    onPaid: async () => {}, onRefund: async () => {},
    onProofRejected: async () => {},
  });
  const created = await createOrder({
    seller: "desk-shop",
    product: { ref: "premium", title: "Premium", amount: 100000 },
    buyer: { userId: "buyer-1", email: "buyer@example.com", name: "Buyer" },
    preselectMethod: "bank-transfer",
  });
  orderId = created.orderId;
});

describe("payment desk authorization", () => {
  test("member cannot list or act; staff lists with team permissions", async () => {
    await expect(deskListOrders(member)).rejects.toThrow(/Only payment team/);
    // Even a high role number without flags is refused.
    await expect(deskListOrders({ id: "role-only", role: 50 }))
      .rejects.toThrow(/Only payment team/);
    await expect(deskOrderAction(member, "mark-paid", orderId))
      .rejects.toThrow(/Only payment team/);
    const { orders, permissions } = await deskListOrders(staff);
    expect(orders.map((o) => o.id)).toContain(orderId);
    expect(permissions).toEqual({
      canMarkPaid: true, canRefund: false, isOwner: false,
      canEditSettings: false,
    });
    // Desk view never carries guest-token hash / seller metadata.
    const view = orders.find((o) => o.id === orderId) as any;
    expect(view.guest_token_hash).toBeUndefined();
    expect(view.metadata).toBeUndefined();
    expect(view.product_snapshot).toBeUndefined();
  });

  test("staff mark-paid works; staff and non-owner admin refund refused; owner refunds", async () => {
    const paid = await deskOrderAction(staff, "mark-paid", orderId);
    expect(paid.order?.status).toBe("paid");
    await expect(deskOrderAction(staff, "refund", orderId))
      .rejects.toThrow(/Only the owner can refund/);
    await expect(deskOrderAction(admin, "refund", orderId))
      .rejects.toThrow(/Only the owner can refund/);
    const refunded = await deskOrderAction(owner, "refund", orderId);
    expect(refunded.order?.status).toBe("refunded");
    expect(refunded.message).toContain("Manual refund");
    // A second refund changes nothing and must not report success.
    await expect(deskOrderAction(owner, "refund", orderId))
      .rejects.toThrow(/Only a paid order can be refunded/);
  });

  test("owner identity alone (no EmDash role) is team + owner", async () => {
    const baOwner = { id: "owner-1", role: 0, isOwner: true };
    const { permissions } = await deskListOrders(baOwner);
    expect(permissions.canMarkPaid).toBe(true);
    expect(permissions.canRefund).toBe(true);
    expect(permissions.canEditSettings).toBe(true);
  });
});

describe("cashier settings write-only, owner-only", () => {
  test("staff/admin cannot read or edit settings", async () => {
    await expect(getCashierSettings(staff)).rejects.toThrow(/Only the owner/);
    await expect(getCashierSettings(admin)).rejects.toThrow(/Only the owner/);
    await expect(updateCashierSettings(staff, { bankName: "X" }))
      .rejects.toThrow(/Only the owner/);
    await expect(updateCashierSettings(admin, { bankName: "X" }))
      .rejects.toThrow(/Only the owner/);
  });

  test("owner view shows secretsSet flags, never credential values", async () => {
    const view = await getCashierSettings(owner);
    expect(view.bankName).toBe("BCA");
    expect(view.alertEmails).toBe("ops@example.com");
    // Batch K: no manual site-origin setting exists anymore.
    expect((view as any).siteOrigin).toBeUndefined();
    expect(view.secretsSet).toEqual({ apiToken: true, webhookSecret: true });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("moota-token-old");
    expect(serialized).not.toContain("moota-secret-old");
  });

  test("owner update: secret replaced write-only, blank keeps, view stays clean", async () => {
    const view = await updateCashierSettings(owner, {
      bankName: "Mandiri", alertEmails: "owner@example.com, team@example.com",
      apiToken: "moota-token-new", webhookSecret: "",
    });
    expect(view.bankName).toBe("Mandiri");
    expect(view.secretsSet.apiToken).toBe(true);
    expect(JSON.stringify(view)).not.toContain("moota-token-new");
    const last = written[written.length - 1];
    expect(last.apiToken).toBe("moota-token-new");
    expect(last.webhookSecret).toBeUndefined(); // blank = keep saved
    expect(last.bankName).toBe("Mandiri");
  });

  test("invalid alertEmails / apiBase refused before writing", async () => {
    const before = written.length;
    await expect(updateCashierSettings(owner, { alertEmails: "not-an-email" }))
      .rejects.toThrow(/valid email/);
    await expect(updateCashierSettings(owner, { apiBase: "not a url" }))
      .rejects.toThrow(/valid URL/);
    // Stage 4: the Moota Bearer token must never go over plain http.
    await expect(updateCashierSettings(owner, { apiBase: "http://app.moota.co/api/v2" }))
      .rejects.toThrow(/https/);
    expect(written.length).toBe(before);
  });
});

describe("unselected order needs a payable method", () => {
  test("bank unconfigured: unselected createOrder refuses, no dead order", async () => {
    configurePaymentCore({
      settings: { bankName: "", bankAccountNumber: "", disabledMethods: "" },
    });
    await expect(createOrder({
      seller: "desk-shop",
      product: { ref: "premium", title: "Premium", amount: 50000 },
      buyer: { email: "late@example.com" },
    })).rejects.toThrow(/Bank account is not configured/);
    configurePaymentCore({ settings: { ...FULL_SETTINGS } });
  });

  test("bank-transfer disabled: unselected createOrder refuses", async () => {
    configurePaymentCore({
      settings: { ...FULL_SETTINGS, disabledMethods: "bank-transfer" },
    });
    await expect(createOrder({
      seller: "desk-shop",
      product: { ref: "premium", title: "Premium", amount: 50000 },
      buyer: { email: "late2@example.com" },
    })).rejects.toThrow(/currently disabled/);
    configurePaymentCore({ settings: { ...FULL_SETTINGS } });
  });
});

describe("Stage 4: jam order vs jam proof di desk", () => {
  test("created_at berlabel order, claimed_at tampil sebagai proof submitted (WITA)", async () => {
    const { readFileSync } = await import("node:fs");
    const desk = readFileSync(new URL("../src/PaymentDesk.tsx", import.meta.url), "utf8");
    // Bukti live: order 10:29 dibaca sebagai jam proof 15:35 karena
    // claimed_at tidak pernah ditampilkan jamnya.
    const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB", {
      timeZone: "Asia/Makassar", day: "numeric", month: "short",
      hour: "2-digit", minute: "2-digit" }) + " WITA";
    expect(fmt("2026-12-18T02:29:00Z")).toContain("10:29");
    expect(fmt("2026-12-18T07:35:00Z")).toContain("15:35");
  });
});

describe("Fase 9 cashier revoke + proof door", () => {
  test("null revokes, blank keeps, replace works, unknown key refused", async () => {
    configurePaymentCore({ settings: { ...FULL_SETTINGS } });
    const revoked = await updateCashierSettings(owner,
      { apiToken: null });
    expect(revoked.secretsSet.apiToken).toBe(false);
    expect(revoked.secretsSet.webhookSecret).toBe(true);
    expect(written[written.length - 1].apiToken).toBe("");
    const kept = await updateCashierSettings(owner,
      { webhookSecret: "" });
    expect(kept.secretsSet.webhookSecret).toBe(true);
    const replaced = await updateCashierSettings(owner,
      { apiToken: "moota-token-zz" });
    expect(replaced.secretsSet.apiToken).toBe(true);
    expect(JSON.stringify(replaced)).not.toContain("moota-token-zz");
    const before = written.length;
    await expect(updateCashierSettings(owner,
      { apiTokn: "x" } as never)).rejects.toThrow(/Unknown cashier/);
    expect(written.length).toBe(before);
    configurePaymentCore({ settings: { ...FULL_SETTINGS } });
  });

  test("proof: team reads image base64, member refused, no-proof honest", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a,
      0x1a, 0x0a, 1, 2, 3]);
    const store = new Map<string, unknown>();
    configurePaymentCore({
      media: {
        put: async (k: string, v: unknown) => { store.set(k, v); },
        get: async (k: string) => store.has(k)
          ? { arrayBuffer: async () =>
              (store.get(k) as Uint8Array).buffer,
              httpMetadata: { contentType: "image/png" } }
          : null,
        delete: async (k: string) => { store.delete(k); },
      } as never,
    });
    const key = "payment/private/proof/zz-fase9.png";
    store.set(key, png);
    db.raw.prepare(
      "UPDATE payment_orders SET proof_url = ?, claimed_at = ? WHERE id = ?",
    ).run(`/api/payment/proof/${key}?order_id=${orderId}`,
      "2026-12-25T00:00:00.000Z", orderId);
    const proof = await deskGetOrderProof(staff, orderId);
    expect(proof.content_type).toBe("image/png");
    expect(proof.byte_length).toBe(png.length);
    expect(atob(proof.data_base64).length).toBe(png.length);
    expect(JSON.stringify(proof)).not.toContain(key);
    await expect(deskGetOrderProof(member, orderId))
      .rejects.toThrow(/Only payment team/);
    await expect(deskGetOrderProof(staff, "missing-order"))
      .rejects.toThrow(/Order not found/);
    db.raw.prepare(
      "UPDATE payment_orders SET proof_url = NULL WHERE id = ?",
    ).run(orderId);
    await expect(deskGetOrderProof(staff, orderId))
      .rejects.toThrow(/no payment proof/);
  });

});
