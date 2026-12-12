// Orders door. Payment plugin owns orders + provider verification; the
// community plugin owns tiers. On paid, we confirm back by granting the
// tier through the community plugin's own assignTier (same process/D1).
import { getPluginSetting } from "emdash";
import { COMMUNITY_ID } from "../../community/src/constants";
import { assignTier, listTiers } from "../../community/src/tiers";
import type { TierSlot } from "../../community/src/rules";
import { MOOTA_DEFAULT_BASE, ORDER_EXPIRY_HOURS, PLUGIN_ID, SETTINGS_KEYS } from "./constants";
import { fetchMutations, matchMutations, type Mutation } from "./moota";

export interface Order {
  id: string; community_id: string; user_id: string; email: string;
  tier: string; amount_idr: number; unique_code: number; total: number;
  status: "pending" | "paid" | "expired"; provider: string;
  mutation_id: string | null; created_at: string; expires_at: string; paid_at: string | null;
}

const getDb = async () => {
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const db = env.DB as any;
  if (!db) throw new Error("Payment storage binding (DB) is unavailable");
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
  return db;
};

export async function paymentSettings() {
  const [apiToken, webhookSecret, apiBase, bankName, bankAccountNumber, bankAccountName] =
    await Promise.all(Object.values(SETTINGS_KEYS).map((k) => getPluginSetting(PLUGIN_ID, k)));
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return {
    configured: !!s(apiToken),
    apiToken: s(apiToken), webhookSecret: s(webhookSecret),
    apiBase: s(apiBase) || MOOTA_DEFAULT_BASE,
    bankName: s(bankName), bankAccountNumber: s(bankAccountNumber), bankAccountName: s(bankAccountName),
    bankConfigured: !!(s(bankName) && s(bankAccountNumber)),
  };
}

async function expireStale(db: any) {
  await db.prepare(
    "UPDATE payment_orders SET status = 'expired' WHERE status = 'pending' AND expires_at < ?",
  ).bind(new Date().toISOString()).run();
}

/** Reuse the member's pending order for the tier, else create with a unique code. */
export async function createOrder(user: { id: string; email?: string | null }, slot: TierSlot): Promise<Order> {
  if (slot === "standard") throw new Error("Standard is free — no payment needed.");
  const tier = (await listTiers()).find((t) => t.slot === slot);
  if (!tier || tier.active !== 1) throw new Error("That plan is not available.");
  if (!tier.price_idr || tier.price_idr <= 0)
    throw new Error("Online payment price is not set for this plan yet. Contact the admin.");
  const db = await getDb();
  await expireStale(db);
  const existing = await db.prepare(
    "SELECT * FROM payment_orders WHERE user_id = ? AND tier = ? AND status = 'pending' ORDER BY created_at DESC",
  ).bind(user.id, slot).first();
  if (existing) return existing as Order;
  // Unique code 1..999, total must not collide with another pending order.
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = 1 + Math.floor(Math.random() * 999);
    const total = tier.price_idr + code;
    const clash = await db.prepare(
      "SELECT 1 AS x FROM payment_orders WHERE status = 'pending' AND total = ?",
    ).bind(total).first();
    if (clash) continue;
    const now = new Date();
    const order: Order = {
      id: crypto.randomUUID(), community_id: COMMUNITY_ID, user_id: user.id,
      email: user.email ?? "", tier: slot, amount_idr: tier.price_idr,
      unique_code: code, total, status: "pending", provider: "moota",
      mutation_id: null, created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + ORDER_EXPIRY_HOURS * 3600_000).toISOString(),
      paid_at: null,
    };
    await db.prepare(
      `INSERT INTO payment_orders (id, community_id, user_id, email, tier, amount_idr,
         unique_code, total, status, provider, mutation_id, created_at, expires_at, paid_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'moota', NULL, ?, ?, NULL)`,
    ).bind(order.id, order.community_id, order.user_id, order.email, order.tier,
      order.amount_idr, order.unique_code, order.total, order.created_at, order.expires_at).run();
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
  const res = await db.prepare(
    "UPDATE payment_orders SET status = 'paid', paid_at = ?, mutation_id = ? WHERE id = ? AND status = 'pending'",
  ).bind(new Date().toISOString(), mutationId, order.id).run();
  if ((res.meta?.changes ?? 0) === 0) return false; // already paid/expired: idempotent
  await assignTier(order.user_id, order.tier as TierSlot, actor);
  return true;
}

export async function adminMarkPaid(id: string, actor: string): Promise<Order | null> {
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  if (order.status === "pending") await markPaid(db, order, null, actor);
  return getOrder(id);
}

/** Match credit mutations against pending orders; grant tiers for matches. */
export async function applyMutations(mutations: Mutation[], actor = "moota"): Promise<number> {
  const db = await getDb();
  await expireStale(db);
  const rows = await db.prepare("SELECT * FROM payment_orders WHERE status = 'pending' ORDER BY created_at ASC LIMIT 500").all();
  const pending = (rows.results ?? []) as Order[];
  let paid = 0;
  for (const { order, mutation } of matchMutations(pending, mutations)) {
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
