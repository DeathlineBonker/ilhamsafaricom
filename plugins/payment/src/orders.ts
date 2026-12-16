// Orders door. Payment plugin owns orders + provider verification and is
// product-agnostic: selling plugins create orders from a snapshot
// (createOrderForProduct) and fulfill paid orders through the confirmation
// handler they registered in api.ts. Payment never grants anything itself.
import { getPluginSetting } from "emdash";
import { LATE_PAYMENT_GRACE_HOURS, MOOTA_DEFAULT_BASE, ORDER_EXPIRY_HOURS, PLUGIN_ID, SETTINGS_KEYS } from "./constants";
import { fetchMutations, matchMutations, type Mutation } from "./moota";
import {
  availableMethods, parseMethodPrefs, canCancelOrder, canRefundOrder, canRetryFulfillment,
  confirmedOrderFromRow, dedupeDecision, dispatchConfirmation, dispatchProofReject, dispatchRefund, isHostedMethod,
  normalizeCreateOrderInput, nullableId, orderDescription,
  uniqueCodeFor, payPath, type CreateOrderInput, type FulfillmentStatus,
  type OrderMethod, type OrderStatus, type PaymentMethodId,
} from "./api";
import { createXenditInvoice, testXendit, validateXenditCallback, type XenditCallback } from "./providers/xendit";
import { createMayarPayment, getMayarPayment, isMayarPaidEvent, mayarWebhookOrderId, testMayar, validateMayarPayment, MAYAR_DEFAULT_BASE, type MayarWebhook } from "./providers/mayar";
import { createStripeCheckoutSession, stripeEventOrderId, testStripe, validateStripeEvent, type StripeEvent } from "./providers/stripe";
import { createSingaPayPaymentLink, singapayWebhookRefs, testSingaPay, validateSingaPayWebhook, SINGAPAY_DEFAULT_BASE, type SingaPayConfig, type SingaPayWebhook } from "./providers/singapay";

export type { CreateOrderInput } from "./api";

export interface Order {
  id: string;
  /** Legacy community columns: null on generic orders ('' in a pre-A1 DB
   *  whose NOT NULL constraint cannot be dropped in SQLite; see getDb). */
  community_id: string | null;
  /** Null for guest orders. */
  user_id: string | null;
  email: string;
  buyer_name: string;
  tier: string | null;
  amount_idr: number; unique_code: number; total: number;
  currency: string;
  status: OrderStatus; provider: string;
  source_plugin: string; product_ref: string; product_title: string;
  product_snapshot: string; method: OrderMethod;
  /** JSON object string: opaque selling-plugin data. */
  metadata: string;
  return_url: string | null;
  dedupe_key: string | null;
  fulfillment_status: FulfillmentStatus;
  fulfillment_error: string | null;
  mutation_id: string | null; created_at: string; expires_at: string; paid_at: string | null;
  provider_invoice_id?: string | null; provider_invoice_url?: string | null;
  proof_url?: string | null; claimed_at?: string | null;
  offer_id?: string | null; duration_days?: number | null;
}

/** Normalize a raw DB row: legacy '' placeholders become null, and columns
 *  added by later migrations get their defaults for very old rows. */
function rowToOrder(row: any): Order {
  if (!row) return row;
  return {
    ...row,
    community_id: nullableId(row.community_id),
    user_id: nullableId(row.user_id),
    tier: nullableId(row.tier),
    email: row.email ?? "",
    buyer_name: row.buyer_name ?? "",
    currency: row.currency?.trim() || "IDR",
    metadata: row.metadata ?? "{}",
    return_url: row.return_url ?? null,
    dedupe_key: row.dedupe_key ?? null,
    fulfillment_status: row.fulfillment_status ?? "pending",
    fulfillment_error: row.fulfillment_error ?? null,
  } as Order;
}

let paymentReady: Promise<void> | null = null;
const getDb = async () => {
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const db = env.DB as any;
  if (!db) throw new Error("Payment storage binding (DB) is unavailable");
  // P2 DDL gate: create tables once per isolate, not on every request.
  paymentReady ??= (async () => {
  // Fresh installs get the generic schema: legacy community_id/user_id/tier
  // are nullable. Existing databases keep their NOT NULL legacy columns
  // (SQLite cannot drop a NOT NULL constraint without a table rebuild), so
  // generic orders write '' placeholders there and rowToOrder reads them
  // back as null. All A1 columns below are additive.
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS payment_orders (
       id TEXT PRIMARY KEY, community_id TEXT, user_id TEXT,
       email TEXT NOT NULL DEFAULT '', buyer_name TEXT NOT NULL DEFAULT '',
       tier TEXT,
       amount_idr INTEGER NOT NULL, unique_code INTEGER NOT NULL, total INTEGER NOT NULL,
       currency TEXT NOT NULL DEFAULT 'IDR',
       status TEXT NOT NULL DEFAULT 'pending', provider TEXT NOT NULL DEFAULT 'moota',
       source_plugin TEXT NOT NULL DEFAULT 'community',
       product_ref TEXT NOT NULL DEFAULT '', product_title TEXT NOT NULL DEFAULT '',
       product_snapshot TEXT NOT NULL DEFAULT '{}',
       method TEXT NOT NULL DEFAULT 'moota',
       metadata TEXT NOT NULL DEFAULT '{}', return_url TEXT, dedupe_key TEXT,
       fulfillment_status TEXT NOT NULL DEFAULT 'pending', fulfillment_error TEXT,
       provider_invoice_id TEXT, provider_invoice_url TEXT,
       offer_id TEXT, duration_days INTEGER,
       mutation_id TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, paid_at TEXT)`,
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON payment_orders (status, total)",
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders (user_id, created_at)",
  ).run();
  // P0: one mutation pays exactly one order, forever (replay guard).
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS payment_mutations (
       mutation_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, consumed_at TEXT NOT NULL)`,
  ).run();
  // Additive columns for databases created before each stage; old orders
  // keep provider='moota' and get method backfilled from its default.
  const cols = await db.prepare("PRAGMA table_info(payment_orders)").all();
  const names = new Set((cols.results ?? []).map((r: any) => r.name));
  for (const [name, ddl] of [
    ["source_plugin", "TEXT NOT NULL DEFAULT 'community'"],
    ["product_ref", "TEXT NOT NULL DEFAULT ''"],
    ["product_title", "TEXT NOT NULL DEFAULT ''"],
    ["product_snapshot", "TEXT NOT NULL DEFAULT '{}'"],
    ["method", "TEXT NOT NULL DEFAULT 'moota'"],
    ["provider_invoice_id", "TEXT"],
    ["provider_invoice_url", "TEXT"],
    ["offer_id", "TEXT"],
    ["duration_days", "INTEGER"],
    // A1 generic core.
    ["currency", "TEXT NOT NULL DEFAULT 'IDR'"],
    ["metadata", "TEXT NOT NULL DEFAULT '{}'"],
    ["return_url", "TEXT"],
    ["dedupe_key", "TEXT"],
    ["fulfillment_status", "TEXT NOT NULL DEFAULT 'pending'"],
    ["fulfillment_error", "TEXT"],
    ["buyer_name", "TEXT NOT NULL DEFAULT ''"],
    ["proof_url", "TEXT"],
    ["claimed_at", "TEXT"],
  ] as const) if (!names.has(name)) {
    await db.prepare(`ALTER TABLE payment_orders ADD COLUMN ${name} ${ddl}`).run();
    if (name === "fulfillment_status") {
      // One-time backfill, only when the column is first added: orders
      // already paid under the old direct-grant flow were fulfilled.
      // (Running this on every boot would mask genuinely pending
      // fulfillment after a crash between payment and dispatch.)
      await db.prepare(
        "UPDATE payment_orders SET fulfillment_status = 'done' WHERE status = 'paid'",
      ).run();
    }
  }
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_dedupe ON payment_orders (dedupe_key, status)",
  ).run();
  // Money audit log (stage 11): every order state change that moves
  // or promises money, with actor + amounts at that moment. Append-only.
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS payment_audit_log (
       id TEXT PRIMARY KEY, order_id TEXT NOT NULL, actor TEXT NOT NULL,
       action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
       amount_idr INTEGER, total INTEGER, method TEXT,
       created_at TEXT NOT NULL)`,
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_audit_order ON payment_audit_log (order_id, created_at)",
  ).run();
  // Bank-transfer totals are the matching key: enforce uniqueness for
  // pending bank orders in the DB, not only by the clash-check loop
  // (two concurrent creates could both pass the check). Guarded: a
  // legacy DB with existing duplicate pending totals must not brick
  // payment boot — the loop still protects new creates there.
  await db.prepare(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_pending_bank_total
       ON payment_orders (total)
       WHERE status = 'pending' AND method IN ('manual-bank', 'moota')`,
  ).run().catch(() => {});
  })().catch((e) => { paymentReady = null; throw e; });
  await paymentReady;
  return db;
};

/** Append one money-audit row. Best-effort: an audit write failure
 *  must never block or roll back the money transition itself. */
async function logPaymentAudit(
  db: any, order: { id: string; amount_idr?: number; total?: number; method?: string },
  actor: string, action: string, detail = "",
): Promise<void> {
  await db.prepare(
    `INSERT INTO payment_audit_log
       (id, order_id, actor, action, detail, amount_idr, total, method, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), order.id, actor || "system", action,
    detail.slice(0, 500), order.amount_idr ?? null, order.total ?? null,
    order.method ?? null, new Date().toISOString()).run().catch(() => {});
}

export async function listPaymentAudit(orderId: string, limit = 100) {
  const db = await getDb();
  const rows = await db.prepare(
    "SELECT * FROM payment_audit_log WHERE order_id = ? ORDER BY created_at ASC LIMIT ?",
  ).bind(orderId, Math.min(500, Math.max(1, limit))).all();
  return rows.results ?? [];
}

export async function paymentSettings() {
  const [apiToken, webhookSecret, apiBase, bankName, bankAccountNumber, bankAccountName, xenditSecretKey, xenditWebhookToken, mayarApiKey, mayarWebhookToken, mayarApiBase, stripeSecretKey, stripeWebhookSecret, singapayClientId, singapayApiKey, singapayClientSecret, singapayAccountId, singapayApiBase, disabledMethods, methodOrder] =
    await Promise.all(Object.values(SETTINGS_KEYS).map((k) => getPluginSetting(PLUGIN_ID, k)));
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return {
    configured: !!s(apiToken),
    apiToken: s(apiToken), webhookSecret: s(webhookSecret),
    apiBase: s(apiBase) || MOOTA_DEFAULT_BASE,
    bankName: s(bankName), bankAccountNumber: s(bankAccountNumber), bankAccountName: s(bankAccountName),
    bankConfigured: !!(s(bankName) && s(bankAccountNumber)),
    xenditSecretKey: s(xenditSecretKey), xenditWebhookToken: s(xenditWebhookToken),
    xenditConfigured: !!(s(xenditSecretKey) && s(xenditWebhookToken)),
    mayarApiKey: s(mayarApiKey), mayarWebhookToken: s(mayarWebhookToken),
    mayarApiBase: s(mayarApiBase) || MAYAR_DEFAULT_BASE,
    mayarConfigured: !!(s(mayarApiKey) && s(mayarWebhookToken)),
    stripeSecretKey: s(stripeSecretKey), stripeWebhookSecret: s(stripeWebhookSecret),
    stripeConfigured: !!(s(stripeSecretKey) && s(stripeWebhookSecret)),
    singapay: {
      clientId: s(singapayClientId), apiKey: s(singapayApiKey),
      clientSecret: s(singapayClientSecret), accountId: s(singapayAccountId),
      apiBase: s(singapayApiBase) || SINGAPAY_DEFAULT_BASE,
    } as SingaPayConfig,
    singapayConfigured: !!(s(singapayClientId) && s(singapayApiKey) && s(singapayClientSecret) && s(singapayAccountId)),
    disabledMethods: s(disabledMethods), methodOrder: s(methodOrder),
  };
}

async function expireStale(db: any) {
  await db.prepare(
    "UPDATE payment_orders SET status = 'expired' WHERE status = 'pending' AND expires_at < ?",
  ).bind(new Date().toISOString()).run();
}

/**
 * Create (or dedupe-reuse) a pending order for any product snapshot.
 * The selling plugin has already decided the buyer may buy this at this
 * price; payment validates the snapshot, that the method is configured,
 * and allocates a clash-free total for bank-transfer methods.
 */
export async function createOrderForProduct(input: CreateOrderInput): Promise<Order> {
  const { buyer, snapshot, method, returnUrl, metadata, dedupeKey } =
    normalizeCreateOrderInput(input);
  const settings = await paymentSettings();
  // P1-7: never create an order the buyer cannot pay — no bank account
  // configured means no order, not an order plus an error afterwards.
  if (method !== "unselected" && !isHostedMethod(method) && !settings.bankConfigured)
    throw new Error("Bank account is not configured yet. Contact the admin before paying.");
  const methods = availableMethods({ bankConfigured: settings.bankConfigured, mootaConfigured: settings.configured, xenditConfigured: settings.xenditConfigured, mayarConfigured: settings.mayarConfigured, stripeConfigured: settings.stripeConfigured, singapayConfigured: settings.singapayConfigured }, parseMethodPrefs(settings.disabledMethods, settings.methodOrder));
  if (method !== "unselected" && !methods.some((m) => m.id === method))
    throw new Error("That payment method is not available yet. Pick another method.");
  const db = await getDb();
  await expireStale(db);
  if (dedupeKey) {
    const existingRow = await db.prepare(
      "SELECT * FROM payment_orders WHERE dedupe_key = ? AND status = 'pending' ORDER BY created_at DESC",
    ).bind(dedupeKey).first();
    const decision = dedupeDecision(existingRow, {
      method, amountIdr: snapshot.amountIdr,
      sourcePlugin: snapshot.sourcePlugin, productRef: snapshot.productRef,
    });
    if (decision === "reuse") {
      // Same charge: refresh the caller-owned fields and hand it back.
      await db.prepare(
        `UPDATE payment_orders SET email = ?, buyer_name = ?, return_url = ?,
           metadata = ?, product_title = ?, product_snapshot = ?
         WHERE id = ? AND status = 'pending'`,
      ).bind(buyer.email, buyer.name, returnUrl, JSON.stringify(metadata),
        snapshot.title, JSON.stringify(snapshot), existingRow.id).run();
      return rowToOrder(await db.prepare("SELECT * FROM payment_orders WHERE id = ?")
        .bind(existingRow.id).first());
    }
    if (decision === "retire") // method/product/price switch: retire first
      await db.prepare("UPDATE payment_orders SET status='expired' WHERE id=? AND status='pending'")
        .bind(existingRow.id).run();
  }
  // Unique code 1..999, total must not collide with another pending order.
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = method === "unselected" ? 0 : uniqueCodeFor(method);
    const total = snapshot.amountIdr + code;
    // P1-7: totals of recently-expired (or admin-cancelled) orders stay
    // reserved through the late-payment grace window, so a late transfer
    // can only ever match its own order, never a new order that reused
    // the total.
    const graceCutoff = new Date(Date.now() - LATE_PAYMENT_GRACE_HOURS * 3600_000).toISOString();
    const clash = method === "unselected" || isHostedMethod(method) ? null : await db.prepare(
      `SELECT 1 AS x FROM payment_orders WHERE total = ?
         AND (status = 'pending'
              OR (status IN ('expired', 'cancelled') AND expires_at > ?))`,
    ).bind(total, graceCutoff).first();
    if (clash) continue;
    const now = new Date();
    const order: Order = {
      id: crypto.randomUUID(), community_id: null, user_id: buyer.userId,
      email: buyer.email, buyer_name: buyer.name, tier: null,
      amount_idr: snapshot.amountIdr, offer_id: snapshot.offerId ?? null,
      duration_days: snapshot.durationDays ?? null,
      unique_code: code, total, currency: snapshot.currency ?? "IDR",
      status: "pending", provider: method,
      source_plugin: snapshot.sourcePlugin, product_ref: snapshot.productRef,
      product_title: snapshot.title, product_snapshot: JSON.stringify(snapshot), method,
      metadata: JSON.stringify(metadata), return_url: returnUrl, dedupe_key: dedupeKey,
      fulfillment_status: "pending", fulfillment_error: null,
      mutation_id: null, created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + ORDER_EXPIRY_HOURS * 3600_000).toISOString(),
      paid_at: null,
    };
    // Legacy NOT NULL columns (community_id/tier/user_id on a pre-A1 DB)
    // get '' placeholders; rowToOrder reads them back as null.
    try {
    await db.prepare(
      `INSERT INTO payment_orders (id, community_id, user_id, email, buyer_name, tier,
         amount_idr, unique_code, total, currency, status, provider, mutation_id,
         created_at, expires_at, paid_at, source_plugin, product_ref, product_title,
         product_snapshot, method, offer_id, duration_days, metadata, return_url,
         dedupe_key, fulfillment_status, fulfillment_error)
       VALUES (?, '', ?, ?, ?, '', ?, ?, ?, ?, 'pending', ?, NULL, ?, ?, NULL,
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL)`,
    ).bind(order.id, order.user_id ?? "", order.email, order.buyer_name,
      order.amount_idr, order.unique_code, order.total, order.currency,
      order.provider, order.created_at, order.expires_at, order.source_plugin,
      order.product_ref, order.product_title, order.product_snapshot,
      order.method, order.offer_id, order.duration_days, order.metadata,
      order.return_url, order.dedupe_key).run();
    } catch (e) {
      // Lost the unique-total race: allocate another code and retry.
      if (String(e).includes("UNIQUE") && attempt < 49) continue;
      throw e;
    }
    await logPaymentAudit(db, order, buyer.userId ?? "guest", "order.created",
      `${snapshot.sourcePlugin}:${snapshot.productRef}`);
    return order;
  }
  throw new Error("Could not allocate a unique payment amount. Try again shortly.");
}

/** Buyer picks (or changes) the payment method on /pay/<id>. Bank methods
 *  allocate the unique code now; hosted methods create their invoice now
 *  and return its URL. Switching after a proof was submitted is refused —
 *  the admin is already checking that transfer. */
export async function selectOrderMethod(
  id: string, userId: string, method: PaymentMethodId, origin: string, buyerName = "",
): Promise<{ order: Order; redirect: string | null }> {
  const db = await getDb();
  await expireStale(db);
  const order = await getOrder(id);
  if (!order || order.user_id !== userId) throw new Error("Order not found");
  if (order.status !== "pending")
    throw new Error("This order is not awaiting payment.");
  if (order.proof_url)
    throw new Error("Proof already submitted — the admin is checking it. Do not pay again.");
  const settings = await paymentSettings();
  const methods = availableMethods({ bankConfigured: settings.bankConfigured, mootaConfigured: settings.configured, xenditConfigured: settings.xenditConfigured, mayarConfigured: settings.mayarConfigured, stripeConfigured: settings.stripeConfigured, singapayConfigured: settings.singapayConfigured }, parseMethodPrefs(settings.disabledMethods, settings.methodOrder));
  if (!methods.some((m) => m.id === method))
    throw new Error("That payment method is not available yet. Pick another method.");
  if (order.method !== method) {
    // Allocate a clash-free total for bank methods; hosted charge exact.
    let code = 0, total = order.amount_idr, done = false;
    for (let attempt = 0; attempt < 50 && !done; attempt++) {
      code = uniqueCodeFor(method); total = order.amount_idr + code;
      if (isHostedMethod(method)) { done = true; break; }
      const graceCutoff = new Date(Date.now() - LATE_PAYMENT_GRACE_HOURS * 3600_000).toISOString();
      const clash = await db.prepare(
        `SELECT 1 AS x FROM payment_orders WHERE total = ? AND id != ?
           AND (status = 'pending'
                OR (status IN ('expired', 'cancelled') AND expires_at > ?))`,
      ).bind(total, id, graceCutoff).first();
      done = !clash;
    }
    if (!done) throw new Error("Could not allocate a unique payment amount. Try again shortly.");
    await db.prepare(
      `UPDATE payment_orders SET method = ?, provider = ?, unique_code = ?, total = ?,
         provider_invoice_id = NULL, provider_invoice_url = NULL
       WHERE id = ? AND status = 'pending' AND proof_url IS NULL`,
    ).bind(method, method, code, total, id).run();
    await logPaymentAudit(db, { ...order, method, total }, userId,
      "order.method-selected", `${order.method} -> ${method}`);
  }
  const fresh = (await getOrder(id))!;
  let redirect: string | null = null;
  if (method === "xendit") redirect = await xenditInvoiceForOrder(fresh, origin);
  else if (method === "stripe") redirect = await stripeCheckoutForOrder(fresh, origin);
  else if (method === "singapay") redirect = await singapayLinkForOrder(fresh, origin, buyerName);
  else if (method === "mayar") redirect = await mayarPaymentForOrder(fresh, origin, buyerName);
  return { order: (await getOrder(id))!, redirect };
}

export async function getOrder(id: string): Promise<Order | null> {
  const db = await getDb();
  await expireStale(db);
  const row = await db.prepare("SELECT * FROM payment_orders WHERE id = ?").bind(id).first();
  return row ? rowToOrder(row) : null;
}

export async function listOrders(limit = 100): Promise<Order[]> {
  limit = Math.min(200, Math.max(1, limit));
  const db = await getDb();
  await expireStale(db);
  const rows = await db.prepare(
    "SELECT * FROM payment_orders ORDER BY created_at DESC LIMIT ?",
  ).bind(limit).all();
  return (rows.results ?? []).map(rowToOrder);
}

/** Dispatch fulfillment for a paid order and record the outcome. The
 *  payment stands either way; failure is stored for admin retry. */
async function runFulfillment(db: any, order: Order, actor: string): Promise<void> {
  const result = await dispatchConfirmation(confirmedOrderFromRow(order), actor);
  if (result.ok) {
    await db.prepare(
      "UPDATE payment_orders SET fulfillment_status = 'done', fulfillment_error = NULL WHERE id = ?",
    ).bind(order.id).run();
    await logPaymentAudit(db, order, actor, "order.fulfilled");
  } else {
    await db.prepare(
      "UPDATE payment_orders SET fulfillment_status = 'failed', fulfillment_error = ? WHERE id = ?",
    ).bind(result.error.slice(0, 500), order.id).run();
    await logPaymentAudit(db, order, actor, "order.fulfillment-failed",
      result.error.slice(0, 300));
  }
}

async function markPaid(db: any, order: Order, mutationId: string | null, actor: string) {
  // Method required to move money: an "unselected" order has no
  // payment channel and no unique code — a bank mutation matching its
  // bare amount, or an admin click, must never mark it paid.
  if (order.method === "unselected") return false;
  // P0: claim the mutation atomically first; a replayed mutation_id
  // (already consumed by another order) can never pay again.
  if (mutationId) {
    const claim = await db.prepare(
      "INSERT OR IGNORE INTO payment_mutations (mutation_id, order_id, consumed_at) VALUES (?, ?, ?)",
    ).bind(mutationId, order.id, new Date().toISOString()).run();
    if ((claim.meta?.changes ?? 0) === 0) return false;
  }
  // P1-7 recovery: pending OR expired can become paid (late transfer /
  // admin mark-paid on an expired order); paid/cancelled/refunded are
  // terminal for payment. Fulfillment starts pending and is dispatched
  // exactly here — the one path every provider/admin confirmation takes.
  const res = await db.prepare(
    `UPDATE payment_orders SET status = 'paid', paid_at = ?, mutation_id = ?,
       fulfillment_status = 'pending', fulfillment_error = NULL
     WHERE id = ? AND status IN ('pending', 'expired')`,
  ).bind(new Date().toISOString(), mutationId, order.id).run();
  if ((res.meta?.changes ?? 0) === 0) return false; // already paid/terminal: idempotent
  await logPaymentAudit(db, order, actor, "order.paid",
    mutationId ? `mutation ${mutationId}` : "no mutation (admin/provider)");
  await runFulfillment(db, { ...order, status: "paid" }, actor);
  return true;
}

/** Buyer claims manual payment + proof image URL (uploaded via media).
 *  Only pending/expired manual/moota orders, owner only. Idempotent-ish:
 *  re-submit replaces proof and refreshes claimed_at. */
export async function submitPaymentProof(id: string, userId: string, proofUrl: string): Promise<Order> {
  if (!/^\/api\/community\/media\/community\/private\/proof\/[A-Za-z0-9._-]+$/.test(proofUrl))
    throw new Error("Upload a proof image first.");
  const db = await getDb();
  const order = rowToOrder(await db.prepare("SELECT * FROM payment_orders WHERE id = ?").bind(id).first());
  if (!order || order.user_id !== userId) throw new Error("Order not found");
  if (!["pending","expired"].includes(order.status)) throw new Error("This order is not awaiting payment.");
  if (!["manual-bank","moota"].includes(order.method)) throw new Error("Proof upload is for bank transfer orders.");
  await db.prepare("UPDATE payment_orders SET proof_url = ?, claimed_at = ? WHERE id = ?")
    .bind(proofUrl, new Date().toISOString(), id).run();
  await logPaymentAudit(db, order, userId, "order.proof-submitted");
  return rowToOrder(await db.prepare("SELECT * FROM payment_orders WHERE id = ?").bind(id).first());
}

export async function adminMarkPaid(id: string, actor: string): Promise<Order | null> {
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  // Admin recovery path: expired orders can be marked paid too (buyer
  // transferred late / Moota missed it) — fulfills, no new order.
  if ((order.status === "pending" || order.status === "expired")
      && order.method === "unselected")
    throw new Error("Buyer has not picked a payment method yet — there is no payment to confirm.");
  if (order.status === "pending" || order.status === "expired")
    await markPaid(db, order, null, actor);
  else if (canRetryFulfillment(order))
    // Already paid but fulfillment failed/never ran: Mark paid doubles
    // as the retry so a paid-without-grant order is never stuck.
    await runFulfillment(db, order, actor);
  else if (order.status === "cancelled" || order.status === "refunded")
    throw new Error(`A ${order.status} order cannot be marked paid.`);
  return getOrder(id);
}

/** Re-dispatch fulfillment for a paid order whose handler failed or
 *  never ran (e.g. no handler was registered when payment landed). */
export async function adminRetryFulfillment(id: string, actor: string): Promise<Order | null> {
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  if (!canRetryFulfillment(order))
    throw new Error(order.status !== "paid"
      ? "Only a paid order can be fulfilled."
      : "This order is already fulfilled.");
  await runFulfillment(db, order, actor);
  return getOrder(id);
}

/** Cancel a still-pending order. Its total stays reserved through the
 *  late-payment grace window (see createOrderForProduct clash check). */
export async function adminCancelOrder(id: string, actor: string): Promise<Order | null> {
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  if (!canCancelOrder(order.status))
    throw new Error(`Only a pending order can be cancelled (this one is ${order.status}).`);
  const cancelled = await db.prepare(
    "UPDATE payment_orders SET status = 'cancelled' WHERE id = ? AND status = 'pending'",
  ).bind(id).run();
  if (cancelled.meta?.changes) await logPaymentAudit(db, order, actor, "order.cancelled");
  return getOrder(id);
}

/** Mark a paid order refunded. Bookkeeping only: no provider refund call
 *  is made, and revoking whatever fulfillment granted is the selling
 *  plugin's responsibility — the admin must do both out of band. */
export async function adminRefundOrder(id: string, actor: string): Promise<Order | null> {
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  if (!canRefundOrder(order.status))
    throw new Error(`Only a paid order can be refunded (this one is ${order.status}).`);
  // Revoke first: if the selling plugin fails, order stays paid and the
  // admin can retry — never refunded-but-still-entitled.
  await dispatchRefund(confirmedOrderFromRow(order), actor);
  const refunded = await db.prepare(
    "UPDATE payment_orders SET status = 'refunded' WHERE id = ? AND status = 'paid'",
  ).bind(id).run();
  if (refunded.meta?.changes)
    await logPaymentAudit(db, order, actor, "order.refunded",
      "bookkeeping only; money returned out of band");
  return getOrder(id);
}

/** Reject a submitted proof: clear claim so buyer can re-upload; order
 *  stays pending/expired. Selling plugin emails the buyer. */
export async function adminRejectProof(id: string, actor: string): Promise<Order | null> {
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  if (!order.proof_url || !["pending", "expired"].includes(order.status))
    throw new Error("No submitted proof to reject on this order.");
  await db.prepare("UPDATE payment_orders SET proof_url = NULL, claimed_at = NULL WHERE id = ?").bind(id).run();
  await logPaymentAudit(db, order, actor, "order.proof-rejected");
  // Dispatch with the pre-clear order so handlers can dedupe per proof.
  await dispatchProofReject(confirmedOrderFromRow(order), actor).catch(() => 0);
  return getOrder(id);
}

/** Match credit mutations against pending orders; fulfill matches. */
export async function applyMutations(mutations: Mutation[], actor = "moota"): Promise<number> {
  const db = await getDb();
  await expireStale(db);
  // P1-7: pending first, then expired orders still inside the late-
  // payment grace window — a late transfer recovers its own order.
  const graceCutoff = new Date(Date.now() - LATE_PAYMENT_GRACE_HOURS * 3600_000).toISOString();
  const rows = await db.prepare(
    `SELECT * FROM payment_orders
      WHERE method != 'unselected'
        AND (status = 'pending' OR (status = 'expired' AND expires_at > ?))
      ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at ASC LIMIT 500`,
  ).bind(graceCutoff).all();
  const pending = (rows.results ?? []).map(rowToOrder);
  // Replay guard inputs: already-consumed mutation ids + receiving account.
  const candidateIds = mutations.map((m) => m.mutation_id).filter(Boolean) as string[];
  const usedResults: any[] = [];
  for (let i = 0; i < candidateIds.length; i += 90) {
    const part = candidateIds.slice(i, i + 90);
    const rows = await db.prepare(
      `SELECT mutation_id FROM payment_mutations WHERE mutation_id IN (${part.map(() => "?").join(",")})`,
    ).bind(...part).all();
    usedResults.push(...(rows.results ?? []));
  }
  const usedRows = { results: usedResults };
  const usedMutationIds = new Set<string>(
    (usedRows.results ?? []).map((r: any) => r.mutation_id as string),
  );
  const settings = await paymentSettings().catch(() => null);
  let paid = 0;
  for (const { order, mutation } of matchMutations<Order>(pending, mutations, {
    usedMutationIds,
    accountNumber: settings?.bankAccountNumber || undefined,
    lateGraceMs: LATE_PAYMENT_GRACE_HOURS * 3600_000,
  })) {
    if (await markPaid(db, order, mutation.mutation_id ?? null, actor)) paid++;
  }
  return paid;
}

/** Poll Moota now (admin "Check payments" + buyer "I have paid"). */
export async function checkPayments(): Promise<{ checked: boolean; paid: number; message: string }> {
  const settings = await paymentSettings();
  if (!settings.configured)
    return { checked: false, paid: 0, message: "Moota is not connected yet. Add the access token in Payment settings." };
  const mutations = await fetchMutations(settings);
  const paid = await applyMutations(mutations);
  return { checked: true, paid, message: paid ? `${paid} order(s) marked paid.` : "No matching payment found yet." };
}

export async function testConnection(): Promise<{ ok: boolean; message: string }> {
  const settings = await paymentSettings();
  if (!settings.configured) return { ok: false, message: "Moota access token is not set." };
  try {
    const mutations = await fetchMutations(settings);
    return { ok: true, message: `Connected. Moota returned ${mutations.length} recent mutation(s).` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Connection failed." };
  }
}

/** Create (or reuse) the Xendit hosted invoice for a pending order. */
export async function xenditInvoiceForOrder(order: Order, origin: string): Promise<string> {
  if (order.provider_invoice_url) return order.provider_invoice_url;
  const settings = await paymentSettings();
  if (!settings.xenditConfigured) throw new Error("Xendit is not configured yet. Contact the admin.");
  const back = `${origin.replace(/\/$/, "")}${payPath(order.id)}`;
  const invoice = await createXenditInvoice(settings.xenditSecretKey, {
    externalId: order.id, amount: order.total, payerEmail: order.email,
    description: orderDescription(order),
    successUrl: back, failureUrl: back,
  });
  const db = await getDb();
  await db.prepare("UPDATE payment_orders SET provider_invoice_id=?, provider_invoice_url=? WHERE id=?")
    .bind(invoice.id, invoice.invoice_url, order.id).run();
  return invoice.invoice_url;
}

/** Xendit invoice callback: validated + replay-guarded via mutation claim. */
export async function applyXenditCallback(cb: XenditCallback): Promise<boolean> {
  if (!cb.external_id) return false;
  const order = await getOrder(cb.external_id);
  if (!order || order.method !== "xendit") return false;
  const invoiceId = validateXenditCallback(cb, order);
  if (!invoiceId) return false;
  if (order.provider_invoice_id && order.provider_invoice_id !== invoiceId) return false;
  const db = await getDb();
  return markPaid(db, order, `xendit:${invoiceId}`, "xendit");
}

export async function testXenditConnection(): Promise<{ ok: boolean; message: string }> {
  const settings = await paymentSettings();
  if (!settings.xenditSecretKey) return { ok: false, message: "Xendit secret key is not set." };
  try {
    const ok = await testXendit(settings.xenditSecretKey);
    return ok
      ? { ok: true, message: `Connected to Xendit (${settings.xenditSecretKey.startsWith("xnd_development") ? "test" : "live"} mode).` }
      : { ok: false, message: "Xendit rejected the secret key." };
  } catch { return { ok: false, message: "Could not reach Xendit." }; }
}

/** Create (or reuse) the Mayar hosted payment link for a pending order. */
export async function mayarPaymentForOrder(order: Order, origin: string, name = ""): Promise<string> {
  if (order.provider_invoice_url) return order.provider_invoice_url;
  const settings = await paymentSettings();
  if (!settings.mayarConfigured) throw new Error("Mayar is not configured yet. Contact the admin.");
  const payment = await createMayarPayment(settings.mayarApiKey, settings.mayarApiBase, {
    orderId: order.id, amount: order.total, email: order.email,
    name: name || order.buyer_name || order.email || "Customer",
    description: orderDescription(order),
    redirectUrl: `${origin.replace(/\/$/, "")}${payPath(order.id)}`,
    expiresAt: order.expires_at,
  });
  const db = await getDb();
  await db.prepare("UPDATE payment_orders SET provider_invoice_id=?, provider_invoice_url=? WHERE id=?")
    .bind(payment.id, payment.link, order.id).run();
  return payment.link;
}

/** Mayar webhook: token checked by route; here we re-check via API before
 *  fulfilling (Mayar does not sign payloads), amount-matched + replay-guarded. */
export async function applyMayarWebhook(wh: MayarWebhook): Promise<boolean> {
  if (!isMayarPaidEvent(wh)) return false;
  const db = await getDb();
  let order: Order | null = null;
  const orderId = mayarWebhookOrderId(wh);
  if (orderId) order = await getOrder(orderId);
  if (!order) {
    const pid = wh.data?.productId ?? wh.data?.id;
    if (pid) order = (await db.prepare(
      "SELECT * FROM payment_orders WHERE provider_invoice_id = ? AND method = 'mayar'",
    ).bind(pid).first()) as Order | null;
  }
  if (!order || order.method !== "mayar" || !order.provider_invoice_id) return false;
  if (wh.data?.amount != null && wh.data.amount !== order.total) return false;
  const settings = await paymentSettings();
  if (!settings.mayarApiKey) return false;
  const payment = await getMayarPayment(settings.mayarApiKey, settings.mayarApiBase, order.provider_invoice_id);
  const paymentId = validateMayarPayment(payment, order);
  if (!paymentId) return false;
  return markPaid(db, order, `mayar:${paymentId}`, "mayar");
}

export async function testMayarConnection(): Promise<{ ok: boolean; message: string }> {
  const settings = await paymentSettings();
  if (!settings.mayarApiKey) return { ok: false, message: "Mayar API key is not set." };
  try {
    const ok = await testMayar(settings.mayarApiKey, settings.mayarApiBase);
    return ok
      ? { ok: true, message: `Connected to Mayar (${settings.mayarApiBase.includes("mayar.io") ? "sandbox" : "production"}).` }
      : { ok: false, message: "Mayar rejected the API key (check key matches the API base environment)." };
  } catch { return { ok: false, message: "Could not reach Mayar." }; }
}

/** Create (or reuse) the Stripe hosted Checkout session for a pending order. */
export async function stripeCheckoutForOrder(order: Order, origin: string): Promise<string> {
  if (order.provider_invoice_url) return order.provider_invoice_url;
  const settings = await paymentSettings();
  if (!settings.stripeConfigured) throw new Error("Stripe is not configured yet. Contact the admin.");
  const back = `${origin.replace(/\/$/, "")}${payPath(order.id)}`;
  const session = await createStripeCheckoutSession(settings.stripeSecretKey, {
    orderId: order.id, amountIdr: order.total, email: order.email,
    productName: orderDescription(order),
    successUrl: back, cancelUrl: back, expiresAt: order.expires_at,
  });
  const db = await getDb();
  await db.prepare("UPDATE payment_orders SET provider_invoice_id=?, provider_invoice_url=? WHERE id=?")
    .bind(session.id, session.url, order.id).run();
  return session.url;
}

/** Stripe webhook: signature verified by route; here amount/currency/
 *  metadata validated, replay-guarded via mutation claim, idempotent. */
export async function applyStripeEvent(ev: StripeEvent): Promise<boolean> {
  const orderId = stripeEventOrderId(ev);
  if (!orderId) return false;
  const order = await getOrder(orderId);
  if (!order || order.method !== "stripe") return false;
  const sessionId = validateStripeEvent(ev, order);
  if (!sessionId) return false;
  const db = await getDb();
  return markPaid(db, order, `stripe:${sessionId}`, "stripe");
}

export async function testStripeConnection(): Promise<{ ok: boolean; message: string }> {
  const settings = await paymentSettings();
  if (!settings.stripeSecretKey) return { ok: false, message: "Stripe secret key is not set." };
  try {
    const ok = await testStripe(settings.stripeSecretKey);
    return ok
      ? { ok: true, message: `Connected to Stripe (${settings.stripeSecretKey.startsWith("sk_test") ? "test" : "live"} mode).` }
      : { ok: false, message: "Stripe rejected the secret key." };
  } catch { return { ok: false, message: "Could not reach Stripe." }; }
}

/** Create (or reuse) the SingaPay hosted payment link for a pending order. */
export async function singapayLinkForOrder(order: Order, origin: string, name = ""): Promise<string> {
  if (order.provider_invoice_url) return order.provider_invoice_url;
  const settings = await paymentSettings();
  if (!settings.singapayConfigured) throw new Error("SingaPay is not configured yet. Contact the admin.");
  const back = `${origin.replace(/\/$/, "")}${payPath(order.id)}`;
  const link = await createSingaPayPaymentLink(settings.singapay, {
    orderId: order.id, amount: order.total,
    description: orderDescription(order),
    successUrl: back, expiredUrl: back, expiresAt: order.expires_at,
    customerName: name || order.buyer_name, customerEmail: order.email,
  });
  const db = await getDb();
  await db.prepare("UPDATE payment_orders SET provider_invoice_id=?, provider_invoice_url=? WHERE id=?")
    .bind(link.id, link.payment_url, order.id).run();
  return link.payment_url;
}

/** SingaPay payment-link webhook: HMAC verified by route; here amount/
 *  status/link validated, replay-guarded via mutation claim, idempotent. */
export async function applySingaPayWebhook(wh: SingaPayWebhook): Promise<boolean> {
  const refs = singapayWebhookRefs(wh);
  let order: Order | null = null;
  if (refs.orderId) order = await getOrder(refs.orderId);
  const db = await getDb();
  if (!order && refs.paymentLinkId)
    order = (await db.prepare(
      "SELECT * FROM payment_orders WHERE provider_invoice_id = ? AND method = 'singapay'",
    ).bind(refs.paymentLinkId).first()) as Order | null;
  if (!order || order.method !== "singapay") return false;
  const ref = validateSingaPayWebhook(wh, order);
  if (!ref) return false;
  return markPaid(db, order, `singapay:${ref}`, "singapay");
}

export async function testSingaPayConnection(): Promise<{ ok: boolean; message: string }> {
  const settings = await paymentSettings();
  if (!settings.singapayConfigured)
    return { ok: false, message: "SingaPay needs Client ID, API key, Client Secret and account ID." };
  try {
    await testSingaPay(settings.singapay);
    return { ok: true, message: `Connected to SingaPay (${settings.singapay.apiBase.includes("sandbox") ? "sandbox" : "production"}).` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Could not reach SingaPay." };
  }
}
