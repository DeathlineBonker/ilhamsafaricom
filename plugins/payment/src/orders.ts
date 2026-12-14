// Orders door. Payment plugin owns orders + provider verification; the
// community plugin owns tiers. On paid, we confirm back by granting the
// tier through the community plugin's own assignTier (same process/D1).
import { getPluginSetting } from "emdash";
import { COMMUNITY_ID } from "../../community/src/constants";
import { grantTier, listOffers, listTiers, memberTier } from "../../community/src/tiers";
import { assertActiveMember, ensureMember } from "../../community/src/store";
import { checkoutAllowed, durationLabel, tierRank } from "../../community/src/rules";
import type { TierSlot } from "../../community/src/rules";
import { LATE_PAYMENT_GRACE_HOURS, MOOTA_DEFAULT_BASE, ORDER_EXPIRY_HOURS, PLUGIN_ID, SETTINGS_KEYS } from "./constants";
import { fetchMutations, matchMutations, type Mutation } from "./moota";
import { availableMethods, dispatchConfirmation, validateSnapshot, type PaymentMethodId, type ProductSnapshot } from "./api";
import { createXenditInvoice, testXendit, validateXenditCallback, type XenditCallback } from "./providers/xendit";
import { createMayarPayment, getMayarPayment, isMayarPaidEvent, mayarWebhookOrderId, testMayar, validateMayarPayment, MAYAR_DEFAULT_BASE, type MayarWebhook } from "./providers/mayar";
import { createStripeCheckoutSession, stripeEventOrderId, testStripe, validateStripeEvent, type StripeEvent } from "./providers/stripe";
import { createSingaPayPaymentLink, singapayWebhookRefs, testSingaPay, validateSingaPayWebhook, SINGAPAY_DEFAULT_BASE, type SingaPayConfig, type SingaPayWebhook } from "./providers/singapay";
import { TIER_LABELS } from "../../community/src/rules";

export interface Order {
  id: string; community_id: string; user_id: string; email: string;
  tier: string; amount_idr: number; unique_code: number; total: number;
  status: "pending" | "paid" | "expired"; provider: string;
  source_plugin: string; product_ref: string; product_title: string;
  product_snapshot: string; method: PaymentMethodId;
  mutation_id: string | null; created_at: string; expires_at: string; paid_at: string | null;
  provider_invoice_id?: string | null; provider_invoice_url?: string | null;
  offer_id?: string | null; duration_days?: number | null;
}

let paymentReady: Promise<void> | null = null;
const getDb = async () => {
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const db = env.DB as any;
  if (!db) throw new Error("Payment storage binding (DB) is unavailable");
  // P2 DDL gate: create tables once per isolate, not on every request.
  paymentReady ??= (async () => {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS payment_orders (
       id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
       email TEXT NOT NULL DEFAULT '', tier TEXT NOT NULL,
       amount_idr INTEGER NOT NULL, unique_code INTEGER NOT NULL, total INTEGER NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending', provider TEXT NOT NULL DEFAULT 'moota',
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
  // Stage 1: product snapshot + chosen method (additive, old orders keep
  // provider='moota' and get method backfilled from it).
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
  ] as const) if (!names.has(name))
    await db.prepare(`ALTER TABLE payment_orders ADD COLUMN ${name} ${ddl}`).run();
  })().catch((e) => { paymentReady = null; throw e; });
  await paymentReady;
  return db;
};

export async function paymentSettings() {
  const [apiToken, webhookSecret, apiBase, bankName, bankAccountNumber, bankAccountName, xenditSecretKey, xenditWebhookToken, mayarApiKey, mayarWebhookToken, mayarApiBase, stripeSecretKey, stripeWebhookSecret, singapayClientId, singapayApiKey, singapayClientSecret, singapayAccountId, singapayApiBase] =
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
  };
}

async function expireStale(db: any) {
  await db.prepare(
    "UPDATE payment_orders SET status = 'expired' WHERE status = 'pending' AND expires_at < ?",
  ).bind(new Date().toISOString()).run();
}

/** Reuse the member's pending order for the tier, else create with a unique code. */
export async function createOrder(
  user: { id: string; email?: string | null; role?: number; name?: string | null }, slot: TierSlot,
  method: PaymentMethodId = "manual-bank", offerId?: string,
): Promise<Order> {
  if (slot === "standard") throw new Error("Standard is free — no payment needed.");
  // P0: active members only (banned/left/non-member cannot checkout),
  // and checkout only upgrades — never a paid downgrade/same-tier rebuy.
  await ensureMember(COMMUNITY_ID, user);
  await assertActiveMember(user);
  const currentTier = await memberTier(user.id);
  if (!checkoutAllowed(currentTier, slot))
    throw new Error("You already have this plan or a higher one.");
  const tier = (await listTiers()).find((t) => t.slot === slot);
  if (!tier || tier.active !== 1) throw new Error("That plan is not available.");
  const offers = (await listOffers(true)).filter((o) => o.tier === slot && o.price_idr > 0);
  const offer = offerId ? offers.find((o) => o.id === offerId) : offers[0];
  if (!offer) throw new Error("Online payment price is not set for this plan yet. Contact the admin.");
  const priceIdr = offer.price_idr;
  // P1-7: never create an order the member cannot pay — no bank account
  // configured means no order, not an order plus an error afterwards.
  const settings = await paymentSettings();
  if (method !== "xendit" && method !== "mayar" && method !== "stripe" && method !== "singapay" && !settings.bankConfigured)
    throw new Error("Bank account is not configured yet. Contact the admin before paying.");
  const methods = availableMethods({ bankConfigured: settings.bankConfigured, mootaConfigured: settings.configured, xenditConfigured: settings.xenditConfigured, mayarConfigured: settings.mayarConfigured, stripeConfigured: settings.stripeConfigured, singapayConfigured: settings.singapayConfigured });
  if (!methods.some((m) => m.id === method))
    throw new Error("That payment method is not available yet. Pick another method.");
  const snapshot: ProductSnapshot = validateSnapshot({
    sourcePlugin: "community", productRef: slot,
    title: `${TIER_LABELS[slot]} membership`,
    benefits: (tier.benefits ?? "").split("\n"),
    periodLabel: durationLabel(offer.duration_days), durationDays: offer.duration_days, offerId: offer.id,
    amountIdr: priceIdr,
  });
  const db = await getDb();
  await expireStale(db);
  const existing = await db.prepare(
    "SELECT * FROM payment_orders WHERE user_id = ? AND tier = ? AND offer_id = ? AND status = 'pending' ORDER BY created_at DESC",
  ).bind(user.id, slot, offer.id).first();
  if (existing && existing.method === method) return existing as Order;
  if (existing) // method switch: retire the old pending order first
    await db.prepare("UPDATE payment_orders SET status='expired' WHERE id=? AND status='pending'")
      .bind(existing.id).run();
  // Unique code 1..999, total must not collide with another pending order.
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = method === "xendit" || method === "mayar" || method === "stripe" || method === "singapay" ? 0 : 1 + Math.floor(Math.random() * 999);
    const total = priceIdr + code;
    // P1-7: totals of recently-expired orders stay reserved through the
    // late-payment grace window, so a late transfer can only ever match
    // its own order, never a new order that reused the total.
    const graceCutoff = new Date(Date.now() - LATE_PAYMENT_GRACE_HOURS * 3600_000).toISOString();
    const clash = method === "xendit" || method === "mayar" || method === "stripe" || method === "singapay" ? null : await db.prepare(
      `SELECT 1 AS x FROM payment_orders WHERE total = ?
         AND (status = 'pending' OR (status = 'expired' AND expires_at > ?))`,
    ).bind(total, graceCutoff).first();
    if (clash) continue;
    const now = new Date();
    const order: Order = {
      id: crypto.randomUUID(), community_id: COMMUNITY_ID, user_id: user.id,
      email: user.email ?? "", tier: slot, amount_idr: priceIdr, offer_id: offer.id, duration_days: offer.duration_days,
      unique_code: code, total, status: "pending", provider: method,
      source_plugin: snapshot.sourcePlugin, product_ref: snapshot.productRef,
      product_title: snapshot.title, product_snapshot: JSON.stringify(snapshot), method,
      mutation_id: null, created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + ORDER_EXPIRY_HOURS * 3600_000).toISOString(),
      paid_at: null,
    };
    await db.prepare(
      `INSERT INTO payment_orders (id, community_id, user_id, email, tier, amount_idr,
         unique_code, total, status, provider, mutation_id, created_at, expires_at, paid_at,
         source_plugin, product_ref, product_title, product_snapshot, method, offer_id, duration_days)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(order.id, order.community_id, order.user_id, order.email, order.tier,
      order.amount_idr, order.unique_code, order.total, order.provider,
      order.created_at, order.expires_at, order.source_plugin, order.product_ref,
      order.product_title, order.product_snapshot, order.method, order.offer_id, order.duration_days).run();
    return order;
  }
  throw new Error("Could not allocate a unique payment amount. Try again shortly.");
}

export async function getOrder(id: string): Promise<Order | null> {
  const db = await getDb();
  await expireStale(db);
  return (await db.prepare("SELECT * FROM payment_orders WHERE id = ?").bind(id).first()) as Order | null;
}

export async function listOrders(limit = 100): Promise<Order[]> {
  limit = Math.min(200, Math.max(1, limit));
  const db = await getDb();
  await expireStale(db);
  const rows = await db.prepare(
    "SELECT * FROM payment_orders ORDER BY created_at DESC LIMIT ?",
  ).bind(limit).all();
  return (rows.results ?? []) as Order[];
}

async function markPaid(db: any, order: Order, mutationId: string | null, actor: string) {
  // P0: claim the mutation atomically first; a replayed mutation_id
  // (already consumed by another order) can never pay again.
  if (mutationId) {
    const claim = await db.prepare(
      "INSERT OR IGNORE INTO payment_mutations (mutation_id, order_id, consumed_at) VALUES (?, ?, ?)",
    ).bind(mutationId, order.id, new Date().toISOString()).run();
    if ((claim.meta?.changes ?? 0) === 0) return false;
  }
  // P1-7 recovery: pending OR expired can become paid (late transfer /
  // admin mark-paid on an expired order); paid stays terminal.
  const res = await db.prepare(
    "UPDATE payment_orders SET status = 'paid', paid_at = ?, mutation_id = ? WHERE id = ? AND status IN ('pending', 'expired')",
  ).bind(new Date().toISOString(), mutationId, order.id).run();
  if ((res.meta?.changes ?? 0) === 0) return false; // already paid/expired: idempotent
  // Never downgrade: an order created before an upgrade must not pull
  // the member back down when it finally gets paid.
  const currentTier = await memberTier(order.user_id);
  if (tierRank(order.tier) >= tierRank(currentTier))
    await grantTier(order.user_id, order.tier as TierSlot, order.duration_days ?? null, actor);
  await dispatchConfirmation({
    id: order.id, sourcePlugin: order.source_plugin || "community",
    productRef: order.product_ref || order.tier, userId: order.user_id,
    amountIdr: order.amount_idr, total: order.total, method: order.method,
  }, actor).catch(() => false);
  return true;
}

export async function adminMarkPaid(id: string, actor: string): Promise<Order | null> {
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  // Admin recovery path: expired orders can be marked paid too (member
  // transferred late / Moota missed it) — grants the tier, no new order.
  if (order.status === "pending" || order.status === "expired")
    await markPaid(db, order, null, actor);
  return getOrder(id);
}

/** Match credit mutations against pending orders; grant tiers for matches. */
export async function applyMutations(mutations: Mutation[], actor = "moota"): Promise<number> {
  const db = await getDb();
  await expireStale(db);
  // P1-7: pending first, then expired orders still inside the late-
  // payment grace window — a late transfer recovers its own order.
  const graceCutoff = new Date(Date.now() - LATE_PAYMENT_GRACE_HOURS * 3600_000).toISOString();
  const rows = await db.prepare(
    `SELECT * FROM payment_orders
      WHERE status = 'pending' OR (status = 'expired' AND expires_at > ?)
      ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at ASC LIMIT 500`,
  ).bind(graceCutoff).all();
  const pending = (rows.results ?? []) as Order[];
  // Replay guard inputs: already-consumed mutation ids + receiving account.
  const candidateIds = mutations.map((m) => m.mutation_id).filter(Boolean) as string[];
  const usedRows = candidateIds.length
    ? await db.prepare(
        `SELECT mutation_id FROM payment_mutations WHERE mutation_id IN (${candidateIds.map(() => "?").join(",")})`,
      ).bind(...candidateIds).all()
    : { results: [] };
  const usedMutationIds = new Set<string>(
    (usedRows.results ?? []).map((r: any) => r.mutation_id as string),
  );
  const settings = await paymentSettings().catch(() => null);
  let paid = 0;
  for (const { order, mutation } of matchMutations(pending, mutations, {
    usedMutationIds,
    accountNumber: settings?.bankAccountNumber || undefined,
    lateGraceMs: LATE_PAYMENT_GRACE_HOURS * 3600_000,
  })) {
    if (await markPaid(db, order, mutation.mutation_id ?? null, actor)) paid++;
  }
  return paid;
}

/** Poll Moota now (admin "Check payments" + member "I have paid"). */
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
  const back = `${origin}/community/sdq/checkout?order=${order.id}`;
  const invoice = await createXenditInvoice(settings.xenditSecretKey, {
    externalId: order.id, amount: order.total, payerEmail: order.email,
    description: order.product_title || `${order.tier} membership`,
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
    name: name || order.email || "Member",
    description: order.product_title || `${order.tier} membership`,
    redirectUrl: `${origin}/community/sdq/checkout?order=${order.id}`,
    expiresAt: order.expires_at,
  });
  const db = await getDb();
  await db.prepare("UPDATE payment_orders SET provider_invoice_id=?, provider_invoice_url=? WHERE id=?")
    .bind(payment.id, payment.link, order.id).run();
  return payment.link;
}

/** Mayar webhook: token checked by route; here we re-check via API before
 *  granting (Mayar does not sign payloads), amount-matched + replay-guarded. */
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
  const back = `${origin}/community/sdq/checkout?order=${order.id}`;
  const session = await createStripeCheckoutSession(settings.stripeSecretKey, {
    orderId: order.id, amountIdr: order.total, email: order.email,
    productName: order.product_title || `${order.tier} membership`,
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
  const back = `${origin}/community/sdq/checkout?order=${order.id}`;
  const link = await createSingaPayPaymentLink(settings.singapay, {
    orderId: order.id, amount: order.total,
    description: order.product_title || `${order.tier} membership`,
    successUrl: back, expiredUrl: back, expiresAt: order.expires_at,
    customerName: name, customerEmail: order.email,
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
