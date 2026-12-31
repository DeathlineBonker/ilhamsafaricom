// Orders door. Payment plugin owns orders + provider verification and is
// product-agnostic: selling plugins create orders from a snapshot
// (createOrderForProduct) and fulfill paid orders through the confirmation
// handler they registered in api.ts. Payment never grants anything itself.
import { encryptPluginSetting, getPluginSetting, resolvePluginEncryptionKeys } from "emdash";
import { siteConfig } from "../../../site.config";
import { sha256 } from "../../../src/lib/format";
import { absoluteBrandUrl } from "../../community/src/brand";
import { clampLimit, pageMeta } from "../../../src/lib/pagination";
import { DORMANT_GATEWAY_SETTINGS_KEYS, EXPIRY_WARNING_HOURS, FULFILLMENT_CLAIM_STALE_MINUTES, FULFILLMENT_MAX_ATTEMPTS, LATE_PAYMENT_GRACE_HOURS, LIVE_SETTINGS_KEYS, MOOTA_DEFAULT_BASE, ORDER_EXPIRY_HOURS, PLUGIN_ID, SETTINGS_KEYS, SETTINGS_SCHEMA } from "./constants";
import {
  cashierDedupeKey, cashierOutboxStatus, drainCashierEmails, enqueueCashierEmail, ensureCashierEmailTable, listCashierEmails, requeueCashierOutbox, sweepCashierEmailRetention,
  MANUAL_REFUND_COPY, type CashierEmailKind, type EmailTransport,
} from "./email";
import {
  configureProofMedia, deleteProof, getProofMedia, proofExists, proofKeyFromUrl,
  proofUrlForKey, storeProof, type ProofMedia,
} from "./proof";
import { fetchMutations, matchMutations, type Mutation } from "./moota";
import {
  availableMethods, parseMethodPrefs, canCancelOrder, canRefundOrder, canRetryFulfillment,
  canMarkPaid, canRefundPaymentOrder, canRejectProof, hasSellerHandler,
  bankProviderFor, confirmedOrderFromRow, dedupeDecision, dispatchConfirmation, dispatchDispute, dispatchPartialRefund, dispatchProofReject, dispatchProofSubmitted, dispatchRefund, resolveSellerAlertEmails, resolveSellerAlertPath, isHostedMethod,
  namespacedDedupeKey, normalizeCreateOrderInput, normalizeMethodInput, normalizeStoredMethodProvider, nullableId, orderDescription,
  uniqueCodeFor, payPath, type CreateOrderInput, type DormantGatewayId, type FulfillmentStatus,
  type OrderMethod, type OrderStatus, type PaymentActor, type PaymentMethodInput,
} from "./api";
import { classifyXenditCallback, createXenditInvoice, testXendit, verifyCallbackToken, type XenditCallback } from "./providers/xendit";
import { classifyMayarPayment, classifyMayarWebhook, createMayarPayment, getMayarPayment, mayarWebhookOrderId, testMayar, MAYAR_DEFAULT_BASE, type MayarWebhook } from "./providers/mayar";
import { classifyStripeEvent, createStripeCheckoutSession, stripeEventOrderId, testStripe, verifyStripeSignature, type StripeEvent } from "./providers/stripe";
import { classifySingaPayWebhook, createSingaPayPaymentLink, singapayWebhookRefs, testSingaPay, verifySingaPayWebhook, SINGAPAY_DEFAULT_BASE, type SingaPayConfig, type SingaPayWebhook } from "./providers/singapay";
import {
  buildFact, drainPaymentFacts, emitFact, ensurePaymentFactTable, factStatement,
  runBatch, type PaymentFact, type ProviderEvent,
} from "./facts";

export type { CreateOrderInput } from "./api";

export interface Order {
  id: string;
  /** Legacy columns, dropped by migration when present; never written.
   *  Optional so old rows / old callers still typecheck during transition. */
  community_id?: string | null;
  /** Null for guest orders. */
  user_id: string | null;
  email: string;
  buyer_name: string;
  tier?: string | null;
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
  fulfillment_attempts?: number;
  fulfillment_next_at?: string | null;
  fulfillment_claimed_at?: string | null;
  /** SHA-256 hex of the guest access token; plain token never stored. */
  guest_token_hash?: string | null;
  guest_token_expires_at?: string | null;
  /** Transient: plain guest token, only on the createOrder return value. */
  guest_token?: string;
  mutation_id: string | null; created_at: string; expires_at: string; paid_at: string | null;
  provider_invoice_id?: string | null; provider_invoice_url?: string | null;
  proof_url?: string | null; claimed_at?: string | null;
  proof_reject_reason?: string | null;
  offer_id?: string | null; duration_days?: number | null;
  refunded_amount?: number; dispute_status?: string | null;
  dispute_id?: string | null; attribution?: string | null;
}

/** Normalize a raw DB row: legacy '' placeholders become null, and columns
 *  added by later migrations get their defaults for very old rows. */
function rowToOrder(row: any): Order {
  if (!row) return row;
  return {
    ...row,
    // Bank-transfer pins its confirmation provider on read.
    ...normalizeStoredMethodProvider(row.method, row.provider),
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
    fulfillment_attempts: row.fulfillment_attempts ?? 0,
    fulfillment_next_at: row.fulfillment_next_at ?? null,
    fulfillment_claimed_at: row.fulfillment_claimed_at ?? null,
    guest_token_hash: row.guest_token_hash ?? null,
    guest_token_expires_at: row.guest_token_expires_at ?? null,
    source_plugin: row.source_plugin ?? "",
    refunded_amount: row.refunded_amount ?? 0,
    dispute_status: row.dispute_status ?? null,
    dispute_id: row.dispute_id ?? null,
    attribution: row.attribution ?? null,
  } as Order;
}

// --- Injectable core deps -------------------------------------------------
// Production deps come from the EmDash env + plugin settings + ctx.email.
// Tests / host adapters inject fakes here; sellers never touch this.
export interface PaymentCoreDeps {
  db?: any;
  /** Partial settings override (tests); merged over plugin settings. */
  settings?: Record<string, unknown>;
  emailTransport?: EmailTransport | null;
  media?: ProofMedia | null;
  /** Absolute origin for cashier email /pay links. */
  origin?: string;
  alertEmails?: string[] | string;
  onFulfillmentAlert?: (order: Order, error: string) => void | Promise<void>;
  /** Test seam: cashier-settings persistence (production: options
   *  table upsert in writeCashierSettings below). */
  settingsWriter?: (values: Record<string, string>) => Promise<void>;
}
let coreDeps: PaymentCoreDeps = {};
export function configurePaymentCore(deps: PaymentCoreDeps | null): void {
  coreDeps = deps ? { ...coreDeps, ...deps } : {};
  if (deps && "media" in deps) configureProofMedia(deps.media ?? null);
  if (!deps) { paymentReady = null; readyDb = null; configureProofMedia(null); }
}
export function setCashierEmailTransport(transport: EmailTransport | null): void {
  coreDeps.emailTransport = transport;
}

let paymentReady: Promise<void> | null = null;
let readyDb: any = null;
const getDb = async () => {
  let db = coreDeps.db;
  if (!db) {
    const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
    db = env.DB as any;
  }
  if (!db) throw new Error("Payment storage binding (DB) is unavailable");
  if (readyDb !== db) { paymentReady = null; readyDb = db; }
  // DDL gate: create/migrate tables once per isolate+db, not per request.
  paymentReady ??= (async () => {
  // Fresh installs get the generic schema only: no seller columns, no
  // default seller. Snapshot + metadata are the product truth.
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS payment_orders (
       id TEXT PRIMARY KEY, user_id TEXT,
       email TEXT NOT NULL DEFAULT '', buyer_name TEXT NOT NULL DEFAULT '',
       amount_idr INTEGER NOT NULL, unique_code INTEGER NOT NULL, total INTEGER NOT NULL,
       currency TEXT NOT NULL DEFAULT 'IDR',
       status TEXT NOT NULL DEFAULT 'pending', provider TEXT NOT NULL DEFAULT 'unselected',
       source_plugin TEXT NOT NULL DEFAULT '',
       product_ref TEXT NOT NULL DEFAULT '', product_title TEXT NOT NULL DEFAULT '',
       product_snapshot TEXT NOT NULL DEFAULT '{}',
       method TEXT NOT NULL DEFAULT 'unselected',
       metadata TEXT NOT NULL DEFAULT '{}', return_url TEXT, dedupe_key TEXT,
       fulfillment_status TEXT NOT NULL DEFAULT 'pending', fulfillment_error TEXT,
       fulfillment_attempts INTEGER NOT NULL DEFAULT 0,
       fulfillment_next_at TEXT, fulfillment_claimed_at TEXT,
       provider_invoice_id TEXT, provider_invoice_url TEXT,
       proof_url TEXT, claimed_at TEXT, proof_reject_reason TEXT,
       guest_token_hash TEXT, guest_token_expires_at TEXT,
       mutation_id TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, paid_at TEXT)`,
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON payment_orders (status, total)",
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders (user_id, created_at)",
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_seller ON payment_orders (source_plugin, created_at)",
  ).run();
  // Pagination phase 1: desk list sorts (created_at, id) — index it so
  // paging never scans+sorts the whole orders table.
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_created ON payment_orders (created_at, id)",
  ).run();
  // One mutation pays exactly one order, forever (replay guard).
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS payment_mutations (
       mutation_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, consumed_at TEXT NOT NULL)`,
  ).run();
  // Additive columns for databases created before each stage.
  const cols = await db.prepare("PRAGMA table_info(payment_orders)").all();
  const names = new Set((cols.results ?? []).map((r: any) => r.name));
  for (const [name, ddl] of [
    ["source_plugin", "TEXT NOT NULL DEFAULT ''"],
    ["product_ref", "TEXT NOT NULL DEFAULT ''"],
    ["product_title", "TEXT NOT NULL DEFAULT ''"],
    ["product_snapshot", "TEXT NOT NULL DEFAULT '{}'"],
    ["method", "TEXT NOT NULL DEFAULT 'unselected'"],
    ["provider_invoice_id", "TEXT"],
    ["provider_invoice_url", "TEXT"],
    ["currency", "TEXT NOT NULL DEFAULT 'IDR'"],
    ["metadata", "TEXT NOT NULL DEFAULT '{}'"],
    ["return_url", "TEXT"],
    ["dedupe_key", "TEXT"],
    ["fulfillment_status", "TEXT NOT NULL DEFAULT 'pending'"],
    ["fulfillment_error", "TEXT"],
    ["fulfillment_attempts", "INTEGER NOT NULL DEFAULT 0"],
    ["fulfillment_next_at", "TEXT"],
    ["fulfillment_claimed_at", "TEXT"],
    ["buyer_name", "TEXT NOT NULL DEFAULT ''"],
    ["proof_url", "TEXT"],
    ["claimed_at", "TEXT"],
    ["proof_reject_reason", "TEXT"],
    ["guest_token_hash", "TEXT"],
    ["guest_token_expires_at", "TEXT"],
    ["refunded_amount", "INTEGER NOT NULL DEFAULT 0"],
    ["dispute_status", "TEXT"],
    ["dispute_id", "TEXT"],
    ["attribution", "TEXT"],
  ] as const) if (!names.has(name)) {
    await db.prepare(`ALTER TABLE payment_orders ADD COLUMN ${name} ${ddl}`).run();
    if (name === "fulfillment_status") {
      // One-time backfill, only when the column is first added: orders
      // already paid under the old direct-grant flow were fulfilled.
      await db.prepare(
        "UPDATE payment_orders SET fulfillment_status = 'done' WHERE status = 'paid'",
      ).run();
    }
    names.add(name);
  }
  // P6 legacy cleanup: seller-shaped columns leave the cashier schema.
  // Guarded per column: old SQLite / indexed columns that refuse the
  // drop must not brick payment boot (code never reads/writes them).
  for (const legacy of ["community_id", "tier", "offer_id", "duration_days"]) {
    if (names.has(legacy))
      await db.prepare(`ALTER TABLE payment_orders DROP COLUMN ${legacy}`).run().catch(() => {});
  }
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_dedupe ON payment_orders (dedupe_key, status)",
  ).run();
  // Money audit log: every order state change that moves or promises
  // money, with actor + amounts at that moment. Append-only.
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
  // Fase 3: audit reason is its own column, never buried in detail.
  const auditCols = await db.prepare("PRAGMA table_info(payment_audit_log)").all();
  if (!(auditCols.results ?? []).some((r: any) => r.name === "reason"))
    await db.prepare(
      "ALTER TABLE payment_audit_log ADD COLUMN reason TEXT NOT NULL DEFAULT ''",
    ).run();
  await ensureCashierEmailTable(db);
  await ensurePaymentFactTable(db);
  // Bank-transfer totals are the matching key: enforce uniqueness for
  // pending bank orders in the DB, not only by the clash-check loop.
  // Guarded: a DB with duplicate pending totals must not brick
  // payment boot — the loop still protects new creates there. An old
  // index whose predicate still names pre-GW0 method ids is replaced.
  const idx = await db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_payment_orders_pending_bank_total'",
  ).first().catch(() => null);
  if (idx && !String(idx.sql ?? "").includes("method = 'bank-transfer'"))
    await db.prepare("DROP INDEX IF EXISTS idx_payment_orders_pending_bank_total").run().catch(() => {});
  await db.prepare(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_pending_bank_total
       ON payment_orders (total)
       WHERE status = 'pending' AND method = 'bank-transfer'`,
  ).run().catch(() => {});
  })().catch((e) => { paymentReady = null; throw e; });
  await paymentReady;
  return db;
};

/** Append one money-audit row. Best-effort: an audit write failure
 *  must never block or roll back the money transition itself. */
async function logPaymentAudit(
  db: any, order: { id: string; amount_idr?: number; total?: number; method?: string },
  actor: string, action: string, detail = "", reason = "",
): Promise<void> {
  await db.prepare(
    `INSERT INTO payment_audit_log
       (id, order_id, actor, action, detail, reason, amount_idr, total, method, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), order.id, actor || "system", action,
    detail.slice(0, 500), reason.slice(0, 500), order.amount_idr ?? null,
    order.total ?? null, order.method ?? null,
    new Date().toISOString()).run().catch(() => {});
}


/** Fact insert guarded by the order's post-transition status, so a
 *  race loser never births a fact for a transition that did not
 *  happen. Batch it WITH the transition update (transactional). */
function factIfStatus(db: any, fact: PaymentFact, status: string) {
  return db.prepare(
    `INSERT OR IGNORE INTO payment_fact_outbox
       (fact_id, order_id, kind, payload, created_at)
     SELECT ?, ?, ?, ?, ? WHERE EXISTS
       (SELECT 1 FROM payment_orders WHERE id = ? AND status = ?)`,
  ).bind(fact.factId, fact.orderId, fact.kind, JSON.stringify(fact),
    fact.occurredAt, fact.orderId, status);
}
export { drainPaymentFacts };
export async function drainFactOutbox(): Promise<unknown> {
  return drainPaymentFacts(await getDb());
}

/** Audit trail, newest first, honestly paged (pagination phase 1):
 *  the old ASC LIMIT 100 hid the newest entries — the worst direction
 *  for a dispute. Returns one page plus the exact total. */
export async function listPaymentAudit(orderId: string, page = 1, perPage = 50) {
  const db = await getDb();
  const size = clampLimit(perPage, { default: 50, max: 200 });
  const countRow = await db.prepare(
    "SELECT COUNT(*) AS n FROM payment_audit_log WHERE order_id = ?",
  ).bind(orderId).first() as { n: number } | null;
  const meta = pageMeta(countRow?.n ?? 0, page, size);
  const rows = await db.prepare(
    `SELECT * FROM payment_audit_log WHERE order_id = ?
      ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  ).bind(orderId, meta.perPage, meta.offset).all();
  return { audit: rows.results ?? [], total: meta.total,
    page: meta.page, pages: meta.pages, hasMore: meta.hasNext };
}

/** Live cashier settings ONLY (bank + Moota + prefs + alerts + origin).
 *  Kontrak H isolation: dormant gateway secrets are never loaded on a
 *  live path — desk, checkout, /pay, Moota webhook and email read this
 *  (or buyerPaymentSettings below); gateway credentials load only in
 *  dormantGatewaySettings(), called only from the dormant registry. */
export async function paymentSettings() {
  const [apiToken, webhookSecret, apiBase, bankName, bankAccountNumber, bankAccountName, disabledMethods, methodOrder, alertEmails] =
    coreDeps.settings && coreDeps.db
      ? Object.values(LIVE_SETTINGS_KEYS).map(() => undefined)
      : await Promise.all(Object.values(LIVE_SETTINGS_KEYS).map((k) => getPluginSetting(PLUGIN_ID, k)));
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const base = {
    configured: !!s(apiToken),
    apiToken: s(apiToken), webhookSecret: s(webhookSecret),
    apiBase: s(apiBase) || MOOTA_DEFAULT_BASE,
    bankName: s(bankName), bankAccountNumber: s(bankAccountNumber), bankAccountName: s(bankAccountName),
    bankConfigured: !!(s(bankName) && s(bankAccountNumber)),
    disabledMethods: s(disabledMethods), methodOrder: s(methodOrder),
    alertEmails: s(alertEmails),
  };
  // Injected override (tests/host): merge live fields only, then
  // re-derive configured flags. Gateway overrides never enter here.
  if (coreDeps.settings) {
    for (const k of Object.keys(base) as (keyof typeof base)[])
      if (coreDeps.settings[k] !== undefined)
        (base as Record<string, unknown>)[k] = coreDeps.settings[k];
    if (coreDeps.settings.bankName !== undefined || coreDeps.settings.bankAccountNumber !== undefined)
      base.bankConfigured = !!(base.bankName && base.bankAccountNumber);
    if (coreDeps.settings.apiToken !== undefined) base.configured = !!base.apiToken;
  }
  return base;
}

export interface DormantGatewaySettings {
  xenditSecretKey: string; xenditWebhookToken: string; xenditConfigured: boolean;
  mayarApiKey: string; mayarWebhookToken: string; mayarApiBase: string; mayarConfigured: boolean;
  stripeSecretKey: string; stripeWebhookSecret: string; stripeConfigured: boolean;
  singapay: SingaPayConfig; singapayConfigured: boolean;
}
/** Dormant gateway credentials, loaded ONLY behind the dormant
 *  registry boundary at the bottom of this file (pre-GW0 hosted-order
 *  webhooks + each gateway's future GW stage). No live path calls it. */
export async function dormantGatewaySettings(): Promise<DormantGatewaySettings> {
  const [xenditSecretKey, xenditWebhookToken, mayarApiKey, mayarWebhookToken, mayarApiBase, stripeSecretKey, stripeWebhookSecret, singapayClientId, singapayApiKey, singapayClientSecret, singapayAccountId, singapayApiBase] =
    coreDeps.settings && coreDeps.db
      ? Object.values(DORMANT_GATEWAY_SETTINGS_KEYS).map(() => undefined)
      : await Promise.all(Object.values(DORMANT_GATEWAY_SETTINGS_KEYS).map((k) => getPluginSetting(PLUGIN_ID, k)));
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const base: DormantGatewaySettings = {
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
  if (coreDeps.settings) {
    Object.assign(base, coreDeps.settings);
    if (coreDeps.settings.xenditSecretKey !== undefined || coreDeps.settings.xenditWebhookToken !== undefined)
      base.xenditConfigured = !!(base.xenditSecretKey && base.xenditWebhookToken);
    if (coreDeps.settings.mayarApiKey !== undefined || coreDeps.settings.mayarWebhookToken !== undefined)
      base.mayarConfigured = !!(base.mayarApiKey && base.mayarWebhookToken);
    if (coreDeps.settings.stripeSecretKey !== undefined || coreDeps.settings.stripeWebhookSecret !== undefined)
      base.stripeConfigured = !!(base.stripeSecretKey && base.stripeWebhookSecret);
    if (coreDeps.settings.singapay !== undefined)
      base.singapayConfigured = !!(base.singapay.clientId && base.singapay.apiKey
        && base.singapay.clientSecret && base.singapay.accountId);
  }
  return base;
}

/** Kontrak B buyer settings: the 5 settings the buyer path actually
 *  reads (bank display x3, Moota configured flag, disabled methods)
 *  instead of all 22 incl. dormant gateway secrets on every /pay
 *  render, order create and method select. methodOrder is not read:
 *  GW0 has one buyer method, so order cannot change the answer.
 *  Desk/Moota paths keep paymentSettings() above (live keys only). */
export const BUYER_SETTING_KEYS = [
  "apiToken", "bankName", "bankAccountNumber", "bankAccountName",
  "disabledMethods",
] as const;
export async function buyerPaymentSettings() {
  const values = coreDeps.settings && coreDeps.db
    ? BUYER_SETTING_KEYS.map(() => undefined)
    : await Promise.all(BUYER_SETTING_KEYS.map(
        (k) => getPluginSetting(PLUGIN_ID, SETTINGS_KEYS[k])));
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const [apiToken, bankName, bankAccountNumber, bankAccountName, disabledMethods] = values;
  const base = {
    configured: !!s(apiToken),
    bankName: s(bankName), bankAccountNumber: s(bankAccountNumber),
    bankAccountName: s(bankAccountName),
    bankConfigured: !!(s(bankName) && s(bankAccountNumber)),
    disabledMethods: s(disabledMethods), methodOrder: "",
  };
  if (coreDeps.settings) {
    for (const k of ["bankName", "bankAccountNumber", "bankAccountName", "disabledMethods"] as const)
      if (coreDeps.settings[k] !== undefined)
        base[k] = s(coreDeps.settings[k]);
    if (coreDeps.settings.apiToken !== undefined)
      base.configured = !!s(coreDeps.settings.apiToken);
    base.bankConfigured = !!(base.bankName && base.bankAccountNumber);
  }
  return base;
}

/** THE payment origin (Batch K): the one environment origin door
 *  (community resolveOrigin — canonical hosts, BETTER_AUTH_URL
 *  pin), never a hand-typed setting. A host-injected candidate
 *  (coreDeps.origin / request origin / tests) is honored only
 *  when it is absolute https AND not one of this copy's canonical
 *  hosts in the wrong environment; empty/invalid/wrong-env falls
 *  through to the door, so a /pay link is never relative and
 *  never points at the other environment. */
export async function paymentSiteOrigin(candidate?: string): Promise<string> {
  const door = await import("../../community/src/email")
    .then((m) => m.resolveOrigin())
    .catch(() => `https://${siteConfig.domain.replace(/^www\./, "")}`);
  const raw = (candidate ?? coreDeps.origin ?? "").trim().replace(/\/$/, "");
  if (!raw) return door;
  let url: URL;
  try { url = new URL(raw); } catch { return door; }
  if (url.protocol !== "https:") return door;
  const domain = siteConfig.domain.replace(/^www\./, "");
  const canonical = [domain, `www.${domain}`, `dev.${domain}`];
  if (canonical.includes(url.hostname)
      && url.hostname.replace(/^www\./, "") !== new URL(door).hostname.replace(/^www\./, ""))
    return door;
  return url.origin;
}

/** Persist cashier settings (Tahap 4 §3.3, Manage payment desk).
 *  The ONE cashier-settings write path (Kontrak H: Manage Payment tab
 *  only; the EmDash admin settings form is revoked). Store is the
 *  options table under `plugin:payment:settings:<key>`, JSON value +
 *  revision (the documented getPluginSetting layout). Secret fields
 *  are stored as
 *  the EmDash encrypted envelope via encryptPluginSetting; a missing
 *  encryption key fails closed, never plaintext. Callers (public.ts
 *  desk door) authorize + whitelist before calling this. */
export async function writeCashierSettings(
  values: Record<string, string>,
): Promise<void> {
  const entries = Object.entries(values);
  if (entries.length === 0) return;
  if (coreDeps.settingsWriter) {
    await coreDeps.settingsWriter(values);
    if (coreDeps.settings) Object.assign(coreDeps.settings, values);
    return;
  }
  const db = await getDb();
  let env: Record<string, unknown> | undefined;
  try {
    env = ((await import("virtual:emdash/env")) as { env: Record<string, unknown> }).env;
  } catch { /* tests / non-EmDash host: key resolution falls back to process env */ }
  const keys = await resolvePluginEncryptionKeys(env as never);
  for (const [key, value] of entries) {
    const field = (SETTINGS_SCHEMA as Record<string, { type: string }>)[key];
    const encoded = field?.type === "secret"
      ? await encryptPluginSetting(PLUGIN_ID, key, value, keys)
      : value;
    await db.prepare(
      `INSERT INTO options (name, value, revision) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, revision = excluded.revision`,
    ).bind(`plugin:${PLUGIN_ID}:settings:${key}`,
      JSON.stringify(encoded), crypto.randomUUID()).run();
    // No legacy-KV cleanup here: payment reads settings only via
    // getPluginSetting (options table), and the A0 seam forbids
    // touching EmDash core storage tables from plugin code.
  }
  if (coreDeps.settings) Object.assign(coreDeps.settings, values);
}

// --- Guest token ----------------------------------------------------------
// Email-token guest checkout: plain token only in the buyer's email link
// (/pay/<id>?t=<token>) and the createOrder return; DB stores its hash.
export async function hashGuestToken(token: string): Promise<string> {
  return sha256(token);
}
function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
/** Issue (or rotate) the guest token for an order. Returns plain token. */
export async function issueGuestToken(
  db: any, order: { id: string; expires_at: string },
): Promise<string> {
  const token = randomToken();
  const expires = new Date(Date.parse(order.expires_at)
    + LATE_PAYMENT_GRACE_HOURS * 3600_000).toISOString();
  await db.prepare(
    "UPDATE payment_orders SET guest_token_hash = ?, guest_token_expires_at = ? WHERE id = ?",
  ).bind(await hashGuestToken(token), expires, order.id).run();
  return token;
}
export async function verifyGuestToken(
  order: { guest_token_hash?: string | null; guest_token_expires_at?: string | null },
  token: string | null | undefined, now = new Date(),
): Promise<boolean> {
  if (!token || !order.guest_token_hash) return false;
  if (order.guest_token_expires_at && Date.parse(order.guest_token_expires_at) < now.getTime())
    return false;
  const given = await hashGuestToken(token);
  if (given.length !== order.guest_token_hash.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++)
    diff |= given.charCodeAt(i) ^ order.guest_token_hash.charCodeAt(i);
  return diff === 0;
}
// --- Cashier email hooks ----------------------------------------------------
// Enqueue only on money paths (never blocks); cron drains via ctx.email.
async function cashierPayUrl(order: Order, guestToken?: string): Promise<string> {
  const origin = await paymentSiteOrigin();
  const path = payPath(order.id) + (guestToken ? `?t=${encodeURIComponent(guestToken)}` : "");
  return `${origin}${path}`;
}
async function alertRecipients(seller = "", excludeEmail = ""): Promise<string[]> {
  const raw = coreDeps.alertEmails
    ?? (await paymentSettings().catch(() => null))?.alertEmails ?? "";
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  const buyer = excludeEmail.trim().toLowerCase();
  const configured = [...new Set(list.map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@") && e !== buyer))];
  if (configured.length) return configured;
  // Stage 3 fallback (LT-11): empty setting must never mean silence —
  // ask the seller who can mark paid (owner/staff).
  const fallback = seller ? await resolveSellerAlertEmails(seller) : [];
  return [...new Set(fallback.map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@") && e !== buyer))];
}
/** Stopped-address list (community schema v45, Batch 3): honored
 *  for buyer mail on a non-active order; an active (pending/paid)
 *  order the buyer just asked about always passes. Table absent
 *  (pre-migration / non-community seller) = nobody stopped. */
async function buyerAddressStopped(db: any, email: string): Promise<boolean> {
  try {
    const row = await db.prepare(
      "SELECT email FROM community_email_stopped WHERE email = ?",
    ).bind(email.trim().toLowerCase()).first();
    return !!row;
  } catch { return false; }
}
async function enqueueCashier(
  db: any, kind: CashierEmailKind, order: Order,
  opts: { guestToken?: string; dedupeSuffix?: string; toAlerts?: boolean; outcomeLine?: string } = {},
): Promise<void> {
  try {
    if (!opts.toAlerts && order.email
      && order.status !== "pending" && order.status !== "paid"
      && await buyerAddressStopped(db, order.email)) return;
    // Dedupe pre-check BEFORE any token rotation (Batch K): a
    // replay (expiry sweep every cron minute, method re-select)
    // must not rotate the guest token and kill the link already
    // emailed, only to have the enqueue dedupe into a no-op.
    if (!opts.toAlerts && order.email) {
      const existing = await db.prepare(
        "SELECT status FROM payment_email_outbox WHERE dedupe_key = ?",
      ).bind(cashierDedupeKey(kind, order.id, order.email, opts.dedupeSuffix))
        .first().catch(() => null) as { status: string } | null;
      if (existing && existing.status !== "failed"
          && existing.status !== "stale") return;
    }
    // Guest action CTA always carries a token (Batch K): the
    // plain token is never stored, so action mail (order-created,
    // expiry, expired, proof-rejected) without a supplied token
    // rotates a fresh one. Informational mail rotates only when
    // no live token exists — rotating there would kill the link
    // the buyer is actively using in the browser.
    let guestToken = opts.guestToken;
    const actionKind = kind === "order-created" || kind === "expiry-warning"
      || kind === "expired" || kind === "proof-rejected";
    if (!opts.toAlerts && !guestToken && !order.user_id && order.email
      && (actionKind || !order.guest_token_hash))
      guestToken = await issueGuestToken(db, order).catch(() => undefined);
    let payUrl = await cashierPayUrl(order, guestToken);
    // One brand door (media contract 2026-12-22): the community
    // brand reader, dynamically imported like member-auth /
    // mailketing-settings do (no static plugin-to-plugin cycle),
    // fed this door's db handle. Logo only — the cover never
    // doubles as the logo; empty logo renders the monogram.
    // Absolutizing is the shared absoluteBrandUrl, never a copy.
    const origin = await paymentSiteOrigin();
    const brandInfo = await import("../../community/src/email")
      .then((m) => m.communityBrand(db))
      .catch(() => ({ name: siteConfig.community.name, logo: "", accent: "" }));
    const brand = {
      brand: brandInfo.name?.trim() || siteConfig.community.name,
      brandLogo: absoluteBrandUrl(brandInfo.logo, origin) || undefined,
      accentColor: brandInfo.accent?.trim() || undefined,
    };
    if (opts.toAlerts) {
      // Alert CTA goes to the seller desk (payment admin), never the
      // buyer /pay page — fulfillment-failed included (acceptance 14).
      const deskPath = resolveSellerAlertPath(order.source_plugin);
      if (deskPath) payUrl = `${origin}${deskPath}`;
      for (const recipient of await alertRecipients(order.source_plugin, order.email ?? ""))
        await enqueueCashierEmail(db, { kind, order, recipient, payUrl, dedupeSuffix: opts.dedupeSuffix, ...brand });
    } else if (order.email) {
      // Order-created / expiry-warning carry the bank destination so
      // the buyer can transfer without clicking first (acceptance
      // 14); settings read here is the buyer settings door, the one
      // bank source. Cancelled/refund help copy gets the site
      // contact address from site.config.
      const needsBank = (kind === "order-created" || kind === "expiry-warning")
        && order.method === "bank-transfer";
      const bankSettings = needsBank
        ? await buyerPaymentSettings().catch(() => null)
        : null;
      await enqueueCashierEmail(db, {
        kind, order, recipient: order.email, payUrl, dedupeSuffix: opts.dedupeSuffix,
        outcomeLine: opts.outcomeLine, ...brand,
        bank: bankSettings?.bankConfigured
          ? { bankName: bankSettings.bankName,
              accountNumber: bankSettings.bankAccountNumber,
              accountName: bankSettings.bankAccountName }
          : null,
        contactEmail: siteConfig.contactEmail,
      });
    }
  } catch (e) {
    // Email must never block a money transition — but the failure
    // is recorded, never silent (Batch K). No recipient/token in
    // the log line.
    console.error(JSON.stringify({ event: "cashier_email_enqueue_failed",
      kind, order_id: order.id,
      error: (e instanceof Error ? e.message : String(e)).slice(0, 500) }));
  }
}
export async function drainCashierEmailQueue(
  transport?: EmailTransport, opts: { limit?: number } = {},
): Promise<{ sent: number; failed: number; retried: number; queued: boolean }> {
  const send = transport ?? coreDeps.emailTransport;
  const db = await getDb();
  if (!send) return { sent: 0, failed: 0, retried: 0, queued: true };
  return { ...(await drainCashierEmails(db, send, opts)), queued: false };
}
// Slice B host door: status outbox + requeue owner untuk permukaan
// Manage. Payment tetap pemilik tabelnya; seller tidak membaca tabel.
export async function cashierEmailOutboxStatus(opts: { heldPage?: number } = {}) {
  return cashierOutboxStatus(await getDb(), opts);
}
export async function requeueCashierEmailOutbox(id?: string): Promise<number> {
  return requeueCashierOutbox(await getDb(), id);
}
export async function listOrderCashierEmails(orderId: string, limit = 100) {
  return listCashierEmails(await getDb(), orderId, limit);
}

async function expireStale(db: any): Promise<number> {
  const now = new Date().toISOString();
  const rows = await db.prepare(
    "SELECT * FROM payment_orders WHERE status = 'pending' AND expires_at < ? ORDER BY expires_at ASC LIMIT 200",
  ).bind(now).all();
  let expired = 0;
  for (const row of rows.results ?? []) {
    const order0 = rowToOrder(row);
    const [res] = await runBatch(db, [
      db.prepare(
        "UPDATE payment_orders SET status = 'expired' WHERE id = ? AND status = 'pending'",
      ).bind(row.id),
      factIfStatus(db, buildFact("payment_failed", order0, {
        factId: `payment_failed:${row.id}:expired`,
        detail: { reason: "expired" },
      }), "expired"),
    ]);
    if ((res.meta?.changes ?? 0) === 0) continue;
    expired++;
    const order = rowToOrder({ ...row, status: "expired" });
    await logPaymentAudit(db, order, "system", "order.expired");
    await enqueueCashier(db, "expired", order);
  }
  return expired;
}

/** Cron sweep: expire stale orders + expiry-warning email for orders
 *  expiring within EXPIRY_WARNING_HOURS (deduped in the outbox). */
/** A0 retention entry for the cashier cron (hourly gate lives there). */
export async function sweepPaymentRetention(): Promise<number> {
  const db = await getDb();
  return sweepCashierEmailRetention(db);
}

export async function expireOrdersSweep(): Promise<{ expired: number; warned: number }> {
  const db = await getDb();
  const expired = await expireStale(db);
  const soon = new Date(Date.now() + EXPIRY_WARNING_HOURS * 3600_000).toISOString();
  const rows = await db.prepare(
    `SELECT * FROM payment_orders WHERE status = 'pending'
       AND expires_at >= ? AND expires_at <= ? LIMIT 200`,
  ).bind(new Date().toISOString(), soon).all();
  let warned = 0;
  for (const row of rows.results ?? []) {
    const before = (await listCashierEmails(db, row.id, 50))
      .some((e: any) => e.kind === "expiry-warning");
    await enqueueCashier(db, "expiry-warning", rowToOrder(row));
    if (!before) warned++;
  }
  return { expired, warned };
}

/**
 * Create (or dedupe-reuse) a pending order for any product snapshot.
 * The selling plugin has already decided the buyer may buy this at this
 * price; payment validates the snapshot, that the method is configured,
 * and allocates a clash-free total for bank-transfer methods.
 */
export async function createOrderForProduct(input: CreateOrderInput): Promise<Order> {
  const normalized = normalizeCreateOrderInput(input);
  const { buyer, snapshot, method, returnUrl, metadata, attribution } = normalized;
  // Dedupe is namespaced per seller inside the cashier, always.
  const dedupeKey = namespacedDedupeKey(snapshot.sourcePlugin, normalized.dedupeKey);
  const settings = await buyerPaymentSettings();
  // P1-7: never create an order the buyer cannot pay — no bank account
  // configured means no order, not an order plus an error afterwards.
  if (method !== "unselected" && !isHostedMethod(method) && !settings.bankConfigured)
    throw new Error("Bank account is not configured yet. Contact the admin before paying.");
  const methods = availableMethods({ bankConfigured: settings.bankConfigured, mootaConfigured: settings.configured }, parseMethodPrefs(settings.disabledMethods, settings.methodOrder));
  // Tahap 4 §3.3: an "unselected" order must still have a payable
  // method waiting on /pay — bank unconfigured (or bank-transfer
  // disabled) means checkout refuses honestly, never a dead order.
  if (methods.length === 0)
    throw new Error(settings.bankConfigured
      ? "Bank transfer is currently disabled. Contact the admin before paying."
      : "Bank account is not configured yet. Contact the admin before paying.");
  if (method !== "unselected" && !methods.some((m) => m.id === method))
    throw new Error("That payment method is not available yet. Pick another method.");
  const db = await getDb();
  await expireStale(db);
  if (dedupeKey) {
    const existingRow = await db.prepare(
      "SELECT * FROM payment_orders WHERE dedupe_key = ? AND status = 'pending' ORDER BY created_at DESC",
    ).bind(dedupeKey).first();
    // Stage 2 §3.3 dedupe waras: an invoice already carrying proof is
    // NEVER handed back as the buyer's next invoice and never retired
    // (the transfer behind that proof is waiting for the desk) — the
    // buyer gets a fresh invoice below, the proof order stays for
    // mark-paid/reject. A proof-less invoice with <1h of expiry left
    // is retired instead of reused, so the buyer never lands on a
    // nearly-dead invoice.
    const existingHasProof = !!existingRow?.proof_url;
    const existingNearExpiry = !!existingRow && !existingHasProof
      && Date.parse(existingRow.expires_at) - Date.now() < 3600_000;
    const decision = existingHasProof ? "create" as const
      : existingNearExpiry ? "retire" as const
      : dedupeDecision(existingRow, {
          method, amountIdr: snapshot.amountIdr,
          sourcePlugin: snapshot.sourcePlugin, productRef: snapshot.productRef,
        });
    if (decision === "reuse") {
      // Same charge: refresh the caller-owned fields and hand it back.
      await db.prepare(
        `UPDATE payment_orders SET email = ?, buyer_name = ?, return_url = ?,
           metadata = ?, product_title = ?, product_snapshot = ?, attribution = ?
         WHERE id = ? AND status = 'pending'`,
      ).bind(buyer.email, buyer.name, returnUrl, JSON.stringify(metadata),
        snapshot.title, JSON.stringify(snapshot),
        attribution ? JSON.stringify(attribution) : existingRow.attribution ?? null,
        existingRow.id).run();
      // Confirmation provider follows current config (Moota connected
      // since creation -> auto-verify + check-now; removed -> proof).
      if (existingRow.method === "bank-transfer")
        await db.prepare("UPDATE payment_orders SET provider = ? WHERE id = ? AND status = 'pending'")
          .bind(bankProviderFor(settings.configured), existingRow.id).run().catch(() => {});
      const reused = rowToOrder(await db.prepare("SELECT * FROM payment_orders WHERE id = ?")
        .bind(existingRow.id).first());
      // Plain token cannot be recovered from its hash: rotate so the
      // caller/buyer always get a working pay link, and re-email it.
      reused.guest_token = await issueGuestToken(db, reused);
      if (reused.method !== "unselected") await enqueueCashier(db, "order-created", reused, {
        guestToken: reused.guest_token,
        dedupeSuffix: (await hashGuestToken(reused.guest_token)).slice(0, 12),
      });
      return reused;
    }
    if (decision === "retire") { // method/product/price switch: retire first, with fact
      const retired = rowToOrder(existingRow);
      await runBatch(db, [
        db.prepare("UPDATE payment_orders SET status='expired' WHERE id=? AND status='pending'")
          .bind(existingRow.id),
        factIfStatus(db, buildFact("payment_failed", retired, {
          factId: `payment_failed:${existingRow.id}:retired`,
          detail: { reason: "retired" },
        }), "expired"),
      ]);
    }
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
      id: crypto.randomUUID(), user_id: buyer.userId,
      email: buyer.email, buyer_name: buyer.name,
      amount_idr: snapshot.amountIdr,
      unique_code: code, total, currency: snapshot.currency ?? "IDR",
      status: "pending",
      // Provider is who confirms, not what the buyer picked: Moota
      // when configured, manual otherwise; unselected until chosen.
      provider: method === "unselected" ? "unselected" : bankProviderFor(settings.configured),
      source_plugin: snapshot.sourcePlugin, product_ref: snapshot.productRef,
      product_title: snapshot.title, product_snapshot: JSON.stringify(snapshot), method,
      metadata: JSON.stringify(metadata), return_url: returnUrl, dedupe_key: dedupeKey,
      fulfillment_status: "pending", fulfillment_error: null,
      mutation_id: null, created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + ORDER_EXPIRY_HOURS * 3600_000).toISOString(),
      paid_at: null, refunded_amount: 0, dispute_status: null,
      dispute_id: null, attribution: attribution ? JSON.stringify(attribution) : null,
    };
    // user_id '' placeholder only for pre-A1 DBs whose user_id is NOT
    // NULL; rowToOrder reads it back as null (guest). No seller columns.
    try {
    const insertStmt = db.prepare(
      `INSERT INTO payment_orders (id, user_id, email, buyer_name,
         amount_idr, unique_code, total, currency, status, provider, mutation_id,
         created_at, expires_at, paid_at, source_plugin, product_ref, product_title,
         product_snapshot, method, metadata, return_url,
         dedupe_key, fulfillment_status, fulfillment_error, fulfillment_attempts,
         attribution)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?, NULL,
         ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, 0, ?)`,
    ).bind(order.id, order.user_id ?? "", order.email, order.buyer_name,
      order.amount_idr, order.unique_code, order.total, order.currency,
      order.provider, order.created_at, order.expires_at, order.source_plugin,
      order.product_ref, order.product_title, order.product_snapshot,
      order.method, order.metadata,
      order.return_url, order.dedupe_key, order.attribution);
    await runBatch(db, [insertStmt, factStatement(db, buildFact("order_created", order, {
      factId: `order_created:${order.id}`, occurredAt: order.created_at,
    }))]);
    } catch (e) {
      // Lost the unique-total race: allocate another code and retry.
      if (String(e).includes("UNIQUE") && attempt < 49) continue;
      throw e;
    }
    await logPaymentAudit(db, order, buyer.userId ?? "guest", "order.created",
      `${snapshot.sourcePlugin}:${snapshot.productRef}`);
    order.guest_token = await issueGuestToken(db, order);
    if (method !== "unselected") await enqueueCashier(db, "order-created", order, { guestToken: order.guest_token });
    return order;
  }
  throw new Error("Could not allocate a unique payment amount. Try again shortly.");
}

export interface BuyerAuth { userId?: string | null; guestToken?: string | null }
/** Buyer owns an order via session user id OR this order's guest token. */
export async function buyerOwnsOrder(order: Order, auth: BuyerAuth): Promise<boolean> {
  if (auth.userId && order.user_id && order.user_id === auth.userId) return true;
  return verifyGuestToken(order, auth.guestToken);
}
export async function getOrderForBuyer(
  id: string, auth: BuyerAuth & { isTeam?: boolean },
): Promise<Order | null> {
  const order = await getOrder(id);
  if (!order) return null;
  if (auth.isTeam) return order;
  return (await buyerOwnsOrder(order, auth)) ? order : null;
}

/** Buyer picks the payment method on /pay/<id> (GW0: the one
 *  bank-transfer door). Allocates the unique
 *  code now. Switching after a proof was submitted is refused — the
 *  admin is already checking that transfer. */
export async function selectOrderMethod(
  id: string, userId: string | null, methodInput: PaymentMethodInput, origin: string, buyerName = "",
  auth: BuyerAuth = {},
): Promise<{ order: Order; redirect: string | null }> {
  // Dormant gateway ids are not available in GW0, configured or not.
  const method = normalizeMethodInput(methodInput);
  if (!method) throw new Error("That payment method is not available yet. Pick another method.");
  const db = await getDb();
  await expireStale(db);
  const order = await getOrder(id);
  if (!order || !(await buyerOwnsOrder(order, { userId, guestToken: auth.guestToken })))
    throw new Error("Order not found");
  if (order.status !== "pending")
    throw new Error("This order is not awaiting payment.");
  if (order.proof_url)
    throw new Error("Proof already submitted — the admin is checking it. Do not pay again.");
  const settings = await buyerPaymentSettings();
  const methods = availableMethods({ bankConfigured: settings.bankConfigured, mootaConfigured: settings.configured }, parseMethodPrefs(settings.disabledMethods, settings.methodOrder));
  if (!methods.some((m) => m.id === method))
    throw new Error("That payment method is not available yet. Pick another method.");
  const provider = bankProviderFor(settings.configured);
  if (order.method !== method) {
    // Allocate a clash-free total (unique code 1..999) for the
    // bank-transfer door; totals of pending + grace-window orders
    // stay reserved so a mutation matches exactly one order.
    let code = 0, total = order.amount_idr, done = false;
    for (let attempt = 0; attempt < 50 && !done; attempt++) {
      code = uniqueCodeFor(method); total = order.amount_idr + code;
      const graceCutoff = new Date(Date.now() - LATE_PAYMENT_GRACE_HOURS * 3600_000).toISOString();
      const clash = await db.prepare(
        `SELECT 1 AS x FROM payment_orders WHERE total = ? AND id != ?
           AND (status = 'pending'
                OR (status IN ('expired', 'cancelled') AND expires_at > ?))`,
      ).bind(total, id, graceCutoff).first();
      done = !clash;
    }
    if (!done) throw new Error("Could not allocate a unique payment amount. Try again shortly.");
    const updated = await db.prepare(
      `UPDATE payment_orders SET method = ?, provider = ?, unique_code = ?, total = ?,
         provider_invoice_id = NULL, provider_invoice_url = NULL
       WHERE id = ? AND status = 'pending' AND proof_url IS NULL`,
    ).bind(method, provider, code, total, id).run();
    if ((updated.meta?.changes ?? 0) === 0)
      throw new Error("Proof already submitted — the admin is checking it. Do not pay again.");
    await emitFact(db, buildFact("payment_attempt",
      { ...order, method, provider, unique_code: code, total },
      { factId: `payment_attempt:${id}:${method}` }));
    await logPaymentAudit(db, { ...order, method, total }, userId ?? "guest",
      "order.method-selected", `${order.method} -> ${method} (${provider})`);
  } else if (order.provider !== provider) {
    // Same door, confirmation provider follows current config; the
    // total/code the buyer may already have copied never changes.
    await db.prepare(
      "UPDATE payment_orders SET provider = ? WHERE id = ? AND status = 'pending' AND proof_url IS NULL",
    ).bind(provider, id).run();
    await logPaymentAudit(db, order, userId ?? "guest",
      "order.method-selected", `${method} provider ${order.provider} -> ${provider}`);
  }
  void origin; void buyerName; // hosted redirect params: dormant in GW0
  const finalOrder = (await getOrder(id))!;
  // Order email only once the total is final: an unselected order
  // has code 0, so emailing at creation quoted the wrong total.
  // Dedupe (kind:order:recipient) makes re-selection a no-op.
  if (order.method === "unselected")
    await enqueueCashier(db, "order-created", finalOrder, { guestToken: auth.guestToken ?? undefined });
  return { order: finalOrder, redirect: null };
}

export async function getOrder(id: string): Promise<Order | null> {
  const db = await getDb();
  await expireStale(db);
  const row = await db.prepare("SELECT * FROM payment_orders WHERE id = ?").bind(id).first();
  return row ? rowToOrder(row) : null;
}

export interface ListOrdersOpts {
  limit?: number; page?: number; sourcePlugin?: string;
  status?: OrderStatus; search?: string;
}
function orderWhere(opts: ListOrdersOpts) {
  const where: string[] = [], binds: unknown[] = [];
  if (opts.sourcePlugin) { where.push("source_plugin = ?"); binds.push(opts.sourcePlugin); }
  if (opts.status) { where.push("status = ?"); binds.push(opts.status); }
  if (opts.search?.trim()) {
    // buyer_name included: the desk placeholder promises buyer search.
    where.push("(id LIKE ? OR email LIKE ? OR buyer_name LIKE ? OR product_title LIKE ?)");
    const q = `%${opts.search.trim()}%`; binds.push(q, q, q, q);
  }
  return { where, binds };
}

/** Desk order list, honestly paged (pagination phase 1): exact COUNT,
 *  clamped page, stable (created_at, id) order. No silent 100 cap —
 *  order 101+ stays reachable on its page. */
export async function listOrdersPage(opts: ListOrdersOpts = {}): Promise<{
  orders: Order[]; total: number; page: number; pages: number; perPage: number;
}> {
  const perPage = clampLimit(opts.limit ?? 25, { default: 25, max: 200 });
  const db = await getDb();
  await expireStale(db);
  const { where, binds } = orderWhere(opts);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const countRow = await db.prepare(
    `SELECT COUNT(*) AS n FROM payment_orders ${whereSql}`,
  ).bind(...binds).first() as { n: number } | null;
  const meta = pageMeta(countRow?.n ?? 0, opts.page ?? 1, perPage);
  const rows = await db.prepare(
    `SELECT * FROM payment_orders ${whereSql}
      ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  ).bind(...binds, meta.perPage, meta.offset).all();
  return { orders: (rows.results ?? []).map(rowToOrder),
    total: meta.total, page: meta.page, pages: meta.pages, perPage: meta.perPage };
}

export async function listOrders(
  limitOrOpts: number | ListOrdersOpts = 100,
): Promise<Order[]> {
  const opts = typeof limitOrOpts === "number" ? { limit: limitOrOpts } : limitOrOpts;
  return (await listOrdersPage({ ...opts, page: 1 })).orders;
}

/** Desk queue counts + seller list from exact COUNT/GROUP BY over ALL
 *  orders (pagination phase 1) — never derived from a capped slice,
 *  so "proof waiting" cannot undercount past any page size. */
export async function paymentDeskQueues(): Promise<{
  sellers: string[];
  queues: { stalePending: number; fulfillmentFailed: number; proofWaiting: number };
}> {
  const db = await getDb();
  await expireStale(db);
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
  const [counts, sellerRows] = await Promise.all([
    db.prepare(
      `SELECT
         SUM(CASE WHEN (status = 'pending' AND created_at < ?)
                   OR (status = 'expired' AND proof_url IS NOT NULL)
                  THEN 1 ELSE 0 END) AS stale_pending,
         SUM(CASE WHEN status = 'paid' AND fulfillment_status = 'failed'
                  THEN 1 ELSE 0 END) AS fulfillment_failed,
         SUM(CASE WHEN proof_url IS NOT NULL
                   AND status IN ('pending', 'expired')
                  THEN 1 ELSE 0 END) AS proof_waiting
       FROM payment_orders`,
    ).bind(dayAgo).first() as Promise<{ stale_pending: number | null; fulfillment_failed: number | null; proof_waiting: number | null } | null>,
    db.prepare(
      `SELECT DISTINCT source_plugin FROM payment_orders
        WHERE source_plugin <> '' ORDER BY source_plugin ASC`,
    ).all() as Promise<{ results?: { source_plugin: string }[] }>,
  ]);
  return {
    sellers: (sellerRows.results ?? []).map((r) => r.source_plugin),
    queues: {
      stalePending: counts?.stale_pending ?? 0,
      fulfillmentFailed: counts?.fulfillment_failed ?? 0,
      proofWaiting: counts?.proof_waiting ?? 0,
    },
  };
}

/** Seller-scoped read: a seller only ever sees its own orders. */
export async function getSellerOrderRow(seller: string, orderId: string): Promise<Order | null> {
  const db = await getDb();
  await expireStale(db);
  const row = await db.prepare(
    "SELECT * FROM payment_orders WHERE id = ? AND source_plugin = ?",
  ).bind(orderId, seller).first();
  return row ? rowToOrder(row) : null;
}
export async function listSellerOrderRows(
  seller: string,
  opts: { buyerUserId?: string; buyerEmail?: string; status?: OrderStatus; limit?: number } = {},
): Promise<Order[]> {
  const db = await getDb();
  await expireStale(db);
  const where = ["source_plugin = ?"], binds: unknown[] = [seller];
  if (opts.buyerUserId) { where.push("user_id = ?"); binds.push(opts.buyerUserId); }
  if (opts.buyerEmail) { where.push("email = ?"); binds.push(opts.buyerEmail); }
  if (opts.status) { where.push("status = ?"); binds.push(opts.status); }
  const rows = await db.prepare(
    `SELECT * FROM payment_orders WHERE ${where.join(" AND ")}
      ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).bind(...binds, clampLimit(opts.limit ?? 100, { default: 100, max: 200 })).all();
  return (rows.results ?? []).map(rowToOrder);
}

/** Dispatch fulfillment for a paid order and record the outcome. The
 *  payment stands either way. Atomic claim so admin retry / cron retry
 *  can never race the original dispatch; failure schedules the next
 *  attempt with backoff and alerts when parked. Returns outcome. */
async function runFulfillment(
  db: any, order: Order, actor: string,
): Promise<{ outcome: "done" | "failed" | "skipped"; outcomeLine?: string }> {
  const now = new Date();
  const stale = new Date(now.getTime() - FULFILLMENT_CLAIM_STALE_MINUTES * 60_000).toISOString();
  const claim = await db.prepare(
    `UPDATE payment_orders SET fulfillment_claimed_at = ?
      WHERE id = ? AND status = 'paid'
        AND fulfillment_status IN ('pending', 'failed')
        AND (fulfillment_claimed_at IS NULL OR fulfillment_claimed_at < ?)`,
  ).bind(now.toISOString(), order.id, stale).run();
  if ((claim.meta?.changes ?? 0) === 0) return { outcome: "skipped" };
  const fresh = rowToOrder(await db.prepare(
    "SELECT * FROM payment_orders WHERE id = ?").bind(order.id).first()) ?? order;
  const result = await dispatchConfirmation(confirmedOrderFromRow(fresh), actor);
  if (result.ok) {
    await db.prepare(
      `UPDATE payment_orders SET fulfillment_status = 'done', fulfillment_error = NULL,
         fulfillment_claimed_at = NULL, fulfillment_next_at = NULL WHERE id = ?`,
    ).bind(order.id).run();
    await logPaymentAudit(db, fresh, actor, "order.fulfilled");
    return { outcome: "done", outcomeLine: result.outcomeLine };
  }
  const attempts = (fresh.fulfillment_attempts ?? 0) + 1;
  const parked = attempts >= FULFILLMENT_MAX_ATTEMPTS;
  const backoffMin = Math.min(360, 2 ** attempts);
  const nextAt = parked ? null
    : new Date(now.getTime() + backoffMin * 60_000).toISOString();
  await db.prepare(
    `UPDATE payment_orders SET fulfillment_status = 'failed', fulfillment_error = ?,
       fulfillment_attempts = ?, fulfillment_next_at = ?, fulfillment_claimed_at = NULL
     WHERE id = ?`,
  ).bind(result.error.slice(0, 500), attempts, nextAt, order.id).run();
  await logPaymentAudit(db, fresh, actor, "order.fulfillment-failed",
    `attempt ${attempts}${parked ? " (parked)" : ""}: ${result.error.slice(0, 300)}`);
  if (parked) {
    await enqueueCashier(db, "fulfillment-failed", fresh, { toAlerts: true });
    await Promise.resolve(coreDeps.onFulfillmentAlert?.(fresh, result.error)).catch(() => {});
  }
  return { outcome: "failed" };
}

/** Cron fulfillment queue: paid orders whose fulfillment is pending
 *  (crash between paid and dispatch) or failed and due for retry.
 *  Parked orders (attempts exhausted) alert once and wait for admin. */
export async function retryFulfillmentQueue(
  opts: { limit?: number; actor?: string } = {},
): Promise<{ checked: number; done: number; failed: number; parked: number }> {
  const db = await getDb();
  const now = new Date().toISOString();
  const rows = await db.prepare(
    `SELECT * FROM payment_orders
      WHERE status = 'paid' AND fulfillment_status IN ('pending', 'failed')
        AND (fulfillment_next_at IS NULL OR fulfillment_next_at <= ?)
      ORDER BY created_at ASC LIMIT ?`,
  ).bind(now, Math.min(100, Math.max(1, opts.limit ?? 25))).all();
  let done = 0, failed = 0, parked = 0, checked = 0;
  for (const row of rows.results ?? []) {
    const order = rowToOrder(row);
    if ((order.fulfillment_attempts ?? 0) >= FULFILLMENT_MAX_ATTEMPTS) {
      parked++;
      await enqueueCashier(db, "fulfillment-failed", order, { toAlerts: true });
      continue;
    }
    checked++;
    const { outcome } = await runFulfillment(db, order, opts.actor ?? "fulfillment-cron");
    if (outcome === "done") done++;
    else if (outcome === "failed") failed++;
  }
  return { checked, done, failed, parked };
}

async function markPaid(db: any, order: Order, mutationId: string | null, actor: string) {
  // Method required to move money: an "unselected" order has no
  // payment channel and no unique code — a bank mutation matching its
  // bare amount, or an admin click, must never mark it paid.
  if (order.method === "unselected") return false;
  // Terminal orders never burn a mutation claim: check fresh status
  // BEFORE claiming, so the mutation stays available to pay the order
  // it actually belongs to.
  const freshRow = await db.prepare(
    "SELECT * FROM payment_orders WHERE id = ?").bind(order.id).first();
  if (!freshRow) return false;
  const fresh = rowToOrder(freshRow);
  if (fresh.status !== "pending" && fresh.status !== "expired") return false;
  // Claim the mutation atomically; a replayed mutation_id (already
  // consumed by another order) can never pay again.
  if (mutationId) {
    const claim = await db.prepare(
      "INSERT OR IGNORE INTO payment_mutations (mutation_id, order_id, consumed_at) VALUES (?, ?, ?)",
    ).bind(mutationId, order.id, new Date().toISOString()).run();
    if ((claim.meta?.changes ?? 0) === 0) return false;
  }
  const paidAt = new Date().toISOString();
  const [res] = await runBatch(db, [
    db.prepare(
      `UPDATE payment_orders SET status = 'paid', paid_at = ?, mutation_id = ?,
         fulfillment_status = 'pending', fulfillment_error = NULL,
         fulfillment_attempts = 0, fulfillment_next_at = NULL,
         fulfillment_claimed_at = NULL
       WHERE id = ? AND status IN ('pending', 'expired')`,
    ).bind(paidAt, mutationId, order.id),
    factIfStatus(db, buildFact("payment_succeeded", fresh, {
      factId: `payment_succeeded:${order.id}`, occurredAt: paidAt,
      detail: mutationId ? { providerEventId: mutationId } : undefined,
    }), "paid"),
  ]);
  if ((res.meta?.changes ?? 0) === 0) {
    // Lost a race to a terminal transition: un-burn the mutation claim.
    if (mutationId)
      await db.prepare(
        "DELETE FROM payment_mutations WHERE mutation_id = ? AND order_id = ?",
      ).bind(mutationId, order.id).run().catch(() => {});
    return false;
  }
  const paidOrder = { ...fresh, status: "paid" as OrderStatus, paid_at: paidAt };
  await logPaymentAudit(db, paidOrder, actor, "order.paid",
    mutationId ? `mutation ${mutationId}` : "no mutation (admin/provider)");
  // Fulfillment first so the receipt can carry the seller outcome
  // line; receipt still sends in this same request when fulfillment
  // fails or is skipped — money is acknowledged either way.
  const { outcomeLine } = await runFulfillment(db, paidOrder, actor);
  await enqueueCashier(db, "paid", paidOrder, { outcomeLine });
  await enqueueCashier(db, "paid-alert", paidOrder, { toAlerts: true });
  return true;
}

/** Buyer claims manual payment with a proof key/URL. Payment verifies:
 *  buyer owns the order (session or guest token), order awaits bank
 *  payment, key is a payment proof key (legacy community prefix read
 *  during transition), and the object exists when media is available.
 *  Re-submit replaces proof and deletes the replaced file. */
export async function submitPaymentProof(
  id: string, userId: string | null, proofUrl: string, auth: BuyerAuth = {},
): Promise<Order> {
  const key = proofKeyFromUrl(proofUrl);
  if (!key) throw new Error("Upload a proof image first.");
  const db = await getDb();
  const order = rowToOrder(await db.prepare("SELECT * FROM payment_orders WHERE id = ?").bind(id).first());
  if (!order || !(await buyerOwnsOrder(order, { userId, guestToken: auth.guestToken })))
    throw new Error("Order not found");
  if (!["pending", "expired"].includes(order.status)) throw new Error("This order is not awaiting payment.");
  if (order.method !== "bank-transfer") throw new Error("Proof upload is for bank transfer orders.");
  const media = await getProofMedia();
  if (media && !(await proofExists(media, key)))
    throw new Error("Proof image not found. Upload it again.");
  const claimedAt = new Date().toISOString();
  const canonical = proofUrlForKey(key);
  await runBatch(db, [
    db.prepare("UPDATE payment_orders SET proof_url = ?, claimed_at = ?, proof_reject_reason = NULL WHERE id = ?")
      .bind(canonical, claimedAt, id),
    factStatement(db, buildFact("payment_proof_submitted", order, {
      factId: `proof:${id}:${claimedAt}`, occurredAt: claimedAt,
    })),
  ]);
  if (order.proof_url && proofKeyFromUrl(order.proof_url) !== key)
    await deleteProof(media, order.proof_url);
  await logPaymentAudit(db, order, userId ?? "guest", "order.proof-submitted");
  const fresh = rowToOrder(await db.prepare("SELECT * FROM payment_orders WHERE id = ?").bind(id).first());
  await enqueueCashier(db, "proof-received", fresh, { dedupeSuffix: claimedAt });
  // One door per domain: the proof-alert EMAIL is payment's and is
  // always sent by payment; the seller handler only builds its bell.
  try {
    await dispatchProofSubmitted(confirmedOrderFromRow(fresh), userId ?? "guest");
  } catch (e) {
    console.error(JSON.stringify({ event: "proof_submitted_handler_failed",
      order_id: id, seller: fresh.source_plugin,
      error: e instanceof Error ? e.message : String(e) }));
    await logPaymentAudit(db, fresh, "system", "order.proof-alert-failed",
      e instanceof Error ? e.message.slice(0, 200) : "handler failed").catch(() => {});
  }
  await enqueueCashier(db, "proof-alert", fresh, { toAlerts: true, dedupeSuffix: claimedAt });
  return fresh;
}

/** Full proof upload door: validate magic bytes/size, store privately
 *  under payment/private/proof/<uuid>, then submit. This is what the
 *  pay page calls (via handlePaymentRequest) — no seller upload route. */
export async function uploadProofForOrder(
  id: string, auth: BuyerAuth, bytes: Uint8Array, declaredType?: string | null,
): Promise<Order> {
  const db = await getDb();
  const order = await getOrder(id);
  if (!order || !(await buyerOwnsOrder(order, auth))) throw new Error("Order not found");
  if (!["pending", "expired"].includes(order.status)) throw new Error("This order is not awaiting payment.");
  if (order.method !== "bank-transfer") throw new Error("Proof upload is for bank transfer orders.");
  const media = await getProofMedia();
  if (!media) throw new Error("Proof storage is unavailable. Contact the admin.");
  const stored = await storeProof(media, bytes, declaredType);
  try {
    return await submitPaymentProof(id, auth.userId ?? null, stored.url, auth);
  } catch (e) {
    await deleteProof(media, stored.key);
    throw e;
  }
}

function assertTeam(actorCtx: PaymentActor | undefined, action: string): void {
  // No actor context = trusted internal call (legacy); plugin route and
  // host adapters MUST pass it. With context, team rule is enforced.
  if (actorCtx && !canMarkPaid(actorCtx))
    throw new Error(`Only payment team can ${action}.`);
}

export async function adminMarkPaid(
  id: string, actor: string, actorCtx?: PaymentActor,
): Promise<Order | null> {
  assertTeam(actorCtx, "mark orders paid");
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  // Seller registration is verified BEFORE money state moves (Stage 2
  // §3.3): the desk host re-registers via ensureSeller, and a seller
  // still missing here blocks explicitly — never paid-but-unfulfilled
  // because this isolate never activated the seller. (Moota webhook
  // confirmation keeps the paid+retry-queue path; this guard is the
  // human desk door only.)
  if ((order.status === "pending" || order.status === "expired"
        || canRetryFulfillment(order))
      && !hasSellerHandler(order.source_plugin, "onPaid"))
    throw new Error(
      `No fulfillment handler registered for seller "${order.source_plugin}" — mark-paid blocked before any state changed. Register onPaid via registerSeller first.`);
  // Admin recovery path: expired orders can be marked paid too (buyer
  // transferred late / Moota missed it) — fulfills, no new order.
  // Unselected recovery (Stage 2 §3.3): buyer transferred without
  // picking a method (bare amount, no unique code); a team member who
  // verified that transfer in the bank account can still confirm it.
  // The order becomes a manual bank-transfer order first, so every
  // downstream rule (mutation matching excluded, audit, email) sees
  // the one bank-transfer door — never a paid "unselected" row.
  let payable = order;
  if ((order.status === "pending" || order.status === "expired")
      && order.method === "unselected") {
    await db.prepare(
      `UPDATE payment_orders SET method = 'bank-transfer', provider = 'manual'
       WHERE id = ? AND status IN ('pending', 'expired') AND method = 'unselected'`,
    ).bind(id).run();
    payable = (await getOrder(id)) ?? order;
    await logPaymentAudit(db, payable, actor, "order.unselected-recovery",
      "team verified a transfer for an order with no method chosen");
  }
  if (payable.status === "pending" || payable.status === "expired")
    await markPaid(db, payable, null, actor);
  else if (canRetryFulfillment(payable))
    // Already paid but fulfillment failed/never ran: Mark paid doubles
    // as the retry so a paid-without-grant order is never stuck.
    await runFulfillment(db, payable, actor);
  else if (payable.status === "cancelled" || payable.status === "refunded")
    throw new Error(`A ${payable.status} order cannot be marked paid.`);
  return getOrder(id);
}

/** Re-dispatch fulfillment for a paid order whose handler failed or
 *  never ran (e.g. no handler was registered when payment landed). */
export async function adminRetryFulfillment(
  id: string, actor: string, actorCtx?: PaymentActor,
): Promise<Order | null> {
  assertTeam(actorCtx, "retry fulfillment");
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  if (!canRetryFulfillment(order))
    throw new Error(order.status !== "paid"
      ? "Only a paid order can be fulfilled."
      : "This order is already fulfilled.");
  if (!hasSellerHandler(order.source_plugin, "onPaid"))
    throw new Error(
      `No fulfillment handler registered for seller "${order.source_plugin}" — retry blocked. Register onPaid via registerSeller first.`);
  // Admin retry overrides backoff/parked: reset attempts, clear claim.
  await db.prepare(
    `UPDATE payment_orders SET fulfillment_attempts = 0, fulfillment_next_at = NULL,
       fulfillment_claimed_at = NULL WHERE id = ?`,
  ).bind(id).run();
  await runFulfillment(db, order, actor);
  return getOrder(id);
}

/** Cancel a still-pending order. Its total stays reserved through the
 *  late-payment grace window (see createOrderForProduct clash check). */
export async function adminCancelOrder(
  id: string, actor: string, actorCtx?: PaymentActor,
): Promise<Order | null> {
  assertTeam(actorCtx, "cancel orders");
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  if (!canCancelOrder(order.status))
    throw new Error(`Only a pending order can be cancelled (this one is ${order.status}).`);
  const [cancelled] = await runBatch(db, [
    db.prepare(
      "UPDATE payment_orders SET status = 'cancelled' WHERE id = ? AND status = 'pending'",
    ).bind(id),
    factIfStatus(db, buildFact("payment_failed", order, {
      factId: `payment_failed:${id}:cancelled`,
      detail: { reason: "cancelled" },
    }), "cancelled"),
  ]);
  if (cancelled.meta?.changes) {
    await logPaymentAudit(db, order, actor, "order.cancelled");
    await enqueueCashier(db, "cancelled", { ...order, status: "cancelled" });
  }
  return getOrder(id);
}

/** Refund a paid order, full or partial (Fase A). Manual desk refund
 *  sends no provider call (money returns manually, email says so);
 *  provider refunds arrive via webhook and share recordRefund.
 *  Partial: status stays paid, seller partial policy runs (community:
 *  access stays). Full (cumulative reaches value): status refunded,
 *  seller onRefund revokes first. Cumulative never exceeds value. */
export async function adminRefundOrder(
  id: string, actor: string, actorCtx?: PaymentActor,
  opts: { amount?: number; reason?: string } = {},
): Promise<Order | null> {
  if (actorCtx && !canRefundPaymentOrder(actorCtx))
    throw new Error("Only the owner can refund orders.");
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  if (!canRefundOrder(order.status))
    throw new Error(`Only a paid order can be refunded (this one is ${order.status}).`);
  const already = order.refunded_amount ?? 0;
  const remaining = order.amount_idr - already;
  const amount = opts.amount ?? remaining;
  if (!Number.isInteger(amount) || amount <= 0 || amount > remaining)
    throw new Error(`Refund amount must be between 1 and ${remaining}.`);
  return recordRefund(db, order, amount, actor, "manual",
    `manual:${id}:${already + amount}`, opts.reason);
}

async function recordRefund(
  db: any, order: Order, amount: number, actor: string,
  source: "manual" | "provider", refundId: string, reason?: string,
): Promise<Order> {
  const already = order.refunded_amount ?? 0;
  const cumulative = already + amount;
  const full = cumulative >= order.amount_idr;
  if (full && !hasSellerHandler(order.source_plugin, "onRefund"))
    throw new Error(
      `No refund handler registered for seller "${order.source_plugin}" — refund blocked. Register onRefund via registerSeller first.`);
  // Seller policy first: failure leaves money state untouched.
  const projected = { ...order, refunded_amount: cumulative,
    status: (full ? "refunded" : "paid") as OrderStatus };
  if (full) await dispatchRefund(confirmedOrderFromRow(projected), actor);
  else await dispatchPartialRefund(confirmedOrderFromRow(projected), actor);
  // Atomic money+audit: order transition, refund fact and audit
  // row (reason in its own column) land in one batch or none.
  // Audit id is deterministic per refund and guarded on the
  // post-transition row, so a race loser / retry never duplicates
  // or births an audit row for a refund that did not happen.
  const [res] = await runBatch(db, [
    db.prepare(
      `UPDATE payment_orders SET refunded_amount = ?, status = ?
        WHERE id = ? AND status = 'paid' AND refunded_amount = ?`,
    ).bind(cumulative, full ? "refunded" : "paid", order.id, already),
    factStatement(db, buildFact("refund_succeeded", order, {
      factId: `refund:${refundId}`,
      detail: { refundAmount: amount, refundedTotal: cumulative,
        refundRemaining: order.amount_idr - cumulative,
        refundId, refundSource: source },
    })),
    db.prepare(
      `INSERT OR IGNORE INTO payment_audit_log
         (id, order_id, actor, action, detail, reason, amount_idr, total, method, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM payment_orders
                       WHERE id = ? AND refunded_amount = ? AND status = ?)`,
    ).bind(`refund-audit:${refundId}`, order.id, actor || "system",
      full ? "order.refunded" : "order.refund-partial",
      `${source} refund ${amount} (cumulative ${cumulative}/${order.amount_idr}). `
        + (source === "manual" ? MANUAL_REFUND_COPY : "Sent through the provider."),
      (reason ?? "").slice(0, 500), order.amount_idr ?? null,
      order.total ?? null, order.method ?? null, new Date().toISOString(),
      order.id, cumulative, full ? "refunded" : "paid"),
  ]);
  if (!res.meta?.changes) {
    const now = await getOrder(order.id);
    throw new Error(
      `Refund did not change this order (it is ${now?.status ?? "missing"}). Nothing was marked refunded.`);
  }
  await enqueueCashier(db, "refund",
    { ...projected, refund_amount: amount, refund_source: source } as Order,
    { dedupeSuffix: refundId });
  const done = await getOrder(order.id);
  if (!done || done.refunded_amount !== cumulative)
    throw new Error("Refund did not stick. Check the order before retrying.");
  return done;
}

/** Apply a classified provider event (Fase A): non-paid events are
 *  facts, never silently dropped. Returns true when handled (paid
 *  or recorded); false = verified but not ours / not applicable. */
export async function applyProviderEvent(
  provider: string, ev: ProviderEvent, order: Order,
): Promise<boolean> {
  const db = await getDb();
  const eventRef = ev.providerEventId ?? ev.invoiceRef ?? order.id;
  if (ev.kind === "ignored" || ev.kind === "pending") return false;
  if (ev.kind === "paid") {
    if (ev.amount !== order.total) return false;
    // SingaPay currency absent never passes silently (contract);
    // Mayar recheck carries no currency field at all.
    if (provider === "singapay" && !ev.currency) return false;
    if (ev.currency && ev.currency.toUpperCase() !== "IDR") return false;
    return markPaid(db, order, `${provider}:${eventRef}`, provider);
  }
  if (ev.kind === "failed" || ev.kind === "expired") {
    if (order.status !== "pending") return false;
    const reason = ev.kind === "expired" ? "provider_expired" : "provider_failed";
    if (ev.kind === "expired") {
      await runBatch(db, [
        db.prepare("UPDATE payment_orders SET status='expired' WHERE id=? AND status='pending'")
          .bind(order.id),
        factIfStatus(db, buildFact("payment_failed", order, {
          factId: `payment_failed:${order.id}:${provider}:${eventRef}`,
          detail: { reason, providerEventId: eventRef },
        }), "expired"),
      ]);
    } else {
      await emitFact(db, buildFact("payment_failed", order, {
        factId: `payment_failed:${order.id}:${provider}:${eventRef}`,
        detail: { reason, providerEventId: eventRef },
      }));
    }
    await logPaymentAudit(db, order, provider, `order.provider-${ev.kind}`,
      `event ${eventRef}`);
    return true;
  }
  if (ev.kind === "refund") {
    if (order.status !== "paid") return false;
    if (ev.currency && ev.currency.toUpperCase() !== "IDR") return false;
    const amount = ev.amount ?? (order.amount_idr - (order.refunded_amount ?? 0));
    if (!Number.isInteger(amount) || amount <= 0
        || amount > order.amount_idr - (order.refunded_amount ?? 0)) return false;
    await recordRefund(db, order, amount, provider, "provider",
      `${provider}:${eventRef}`);
    return true;
  }
  if (ev.kind === "dispute") {
    const status = ev.disputeStatus ?? "opened";
    const disputeId = eventRef;
    const projected = { ...order, dispute_status: status, dispute_id: disputeId };
    await dispatchDispute(confirmedOrderFromRow(projected), provider);
    await runBatch(db, [
      db.prepare("UPDATE payment_orders SET dispute_status = ?, dispute_id = ? WHERE id = ?")
        .bind(status, disputeId, order.id),
      factStatement(db, buildFact(
        status === "opened" ? "dispute_opened" : "dispute_closed", order, {
          factId: `dispute:${disputeId}:${status}`,
          detail: { disputeId, disputeStatus: status, providerEventId: eventRef },
        })),
    ]);
    await logPaymentAudit(db, order, provider, `order.dispute-${status}`,
      `dispute ${disputeId}`);
    return true;
  }
  return false;
}

/** Reject a submitted proof: seller handler first (missing handler =
 *  explicit block, proof untouched), then clear claim + delete file so
 *  buyer can re-upload; cashier email tells the buyer. */
export async function adminRejectProof(
  id: string, actor: string, actorCtx?: PaymentActor,
): Promise<Order | null> {
  if (actorCtx && !canRejectProof(actorCtx))
    throw new Error("Only payment team can reject proof.");
  const db = await getDb();
  const order = await getOrder(id);
  if (!order) return null;
  if (!order.proof_url || !["pending", "expired"].includes(order.status))
    throw new Error("No submitted proof to reject on this order.");
  if (!hasSellerHandler(order.source_plugin, "onProofRejected"))
    throw new Error(
      `No proof-rejected handler registered for seller "${order.source_plugin}" — proof rejection blocked. Register onProofRejected via registerSeller first.`);
  // Dispatch with the pre-clear order so handlers can dedupe per proof.
  await dispatchProofReject(confirmedOrderFromRow(order), actor);
  const rejectReason =
    "Upload a clearer proof showing the exact total, date and destination account.";
  await runBatch(db, [
    db.prepare("UPDATE payment_orders SET proof_url = NULL, claimed_at = NULL, proof_reject_reason = ? WHERE id = ?")
      .bind(`Proof was not accepted — ${rejectReason.charAt(0).toLowerCase()}${rejectReason.slice(1)}`, id),
    factStatement(db, buildFact("payment_proof_rejected", order, {
      factId: `proof-rejected:${id}:${order.claimed_at ?? order.proof_url}`,
      detail: { reason: "proof_rejected" },
    })),
  ]);
  await deleteProof(await getProofMedia(), order.proof_url);
  await logPaymentAudit(db, order, actor, "order.proof-rejected");
  // AC-14: the reason goes in the email too, not only on /pay.
  await enqueueCashier(db, "proof-rejected",
    { ...order, proof_reject_reason: rejectReason }, {
    dedupeSuffix: order.claimed_at ?? order.proof_url,
  });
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
      WHERE method = 'bank-transfer'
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
    if (await markPaid(db, order, mutation.mutation_id ? `moota:${mutation.mutation_id}` : null, actor)) paid++;
  }
  return paid;
}

/** Poll Moota now (admin "Check payments" + buyer "I have paid"). */
export async function checkPayments(): Promise<{ checked: boolean; paid: number; message: string }> {
  const settings = await paymentSettings();
  if (!settings.configured)
    return { checked: false, paid: 0, message: "Automatic confirmation is not connected yet. Upload your transfer proof, or contact the admin." };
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


// --- Dormant gateway registry (the ONE dormant boundary) --------------
// Henry 2026-12-18: dormant gateway code is KEPT for each gateway's
// own GW stage, not deleted — providers/{xendit,mayar,stripe,singapay}.ts
// stay intact. Isolation (Kontrak H §3c): every dormant branch lives
// behind this registry and nowhere else. Nothing here is reachable
// from availableMethods/selectOrderMethod/createOrder/the desk: buyers
// are never offered a gateway, the desk has no gateway settings/test
// actions, and live settings loaders never read gateway secrets. The
// only live entry is handlePaymentRequest webhook dispatch, so a
// pre-GW0 hosted order can still be confirmed if its provider calls
// back; createLink/testConnection have no live caller until a GW
// stage wires one gateway in deliberately.
export interface DormantGateway {
  id: DormantGatewayId;
  label: string;
  configured: (s: DormantGatewaySettings) => boolean;
  createLink: (order: Order, origin: string, name?: string) => Promise<string>;
  verifyWebhook: (req: { raw: string; headers: Headers; url: URL }) => Promise<boolean>;
  applyWebhook: (payload: any) => Promise<boolean>;
  testConnection: () => Promise<{ ok: boolean; message: string }>;
}

/** Hosted invoice reuse guard: reuse only a same-method invoice on a
 *  still-pending, unexpired order. Anything else is refused/renewed
 *  explicitly — never silently hand back a stale hosted link. */
function reusableInvoiceUrl(order: Order, method: DormantGatewayId): string | null {
  if (!order.provider_invoice_url) return null;
  if (order.method !== method) return null; // method switch: create fresh
  if (order.status !== "pending")
    throw new Error("This order is not awaiting payment.");
  if (Date.parse(order.expires_at) <= Date.now())
    throw new Error("This order has expired. Place a new order to pay.");
  return order.provider_invoice_url;
}
function assertInvoiceCreatable(order: Order, method: DormantGatewayId): void {
  if (order.status !== "pending")
    throw new Error("This order is not awaiting payment.");
  if (order.method !== method && order.method !== "unselected")
    throw new Error("This order uses a different payment method.");
  if (Date.parse(order.expires_at) <= Date.now())
    throw new Error("This order has expired. Place a new order to pay.");
}
async function storeInvoice(order: Order, id: string, url: string): Promise<string> {
  const db = await getDb();
  await runBatch(db, [
    db.prepare("UPDATE payment_orders SET provider_invoice_id=?, provider_invoice_url=? WHERE id=?")
      .bind(id, url, order.id),
    factStatement(db, buildFact("payment_attempt", order, {
      factId: `payment_attempt:${order.id}:${order.method}:${id}`,
      detail: { providerEventId: id },
    })),
  ]);
  return url;
}
const payReturn = (order: Order, origin: string) =>
  `${origin.replace(/\/$/, "")}${payPath(order.id)}`;

export const DORMANT_GATEWAYS: Record<DormantGatewayId, DormantGateway> = {
  xendit: {
    id: "xendit", label: "Xendit",
    configured: (s) => s.xenditConfigured,
    createLink: async (order, origin) => {
      const reuse = reusableInvoiceUrl(order, "xendit");
      if (reuse) return reuse;
      assertInvoiceCreatable(order, "xendit");
      const settings = await dormantGatewaySettings();
      if (!settings.xenditConfigured) throw new Error("Xendit is not configured yet. Contact the admin.");
      const back = payReturn(order, origin);
      const invoice = await createXenditInvoice(settings.xenditSecretKey, {
        externalId: order.id, amount: order.total, payerEmail: order.email,
        description: orderDescription(order),
        successUrl: back, failureUrl: back,
      });
      return storeInvoice(order, invoice.id, invoice.invoice_url);
    },
    verifyWebhook: async ({ headers }) => {
      const settings = await dormantGatewaySettings();
      return verifyCallbackToken(settings.xenditWebhookToken, headers.get("x-callback-token"));
    },
    applyWebhook: async (cb: XenditCallback) => {
      if (!cb.external_id) return false;
      const order = await getOrder(cb.external_id);
      if (!order || order.method !== "xendit") return false;
      const ev = classifyXenditCallback(cb);
      if (order.provider_invoice_id && ev.invoiceRef
          && order.provider_invoice_id !== ev.invoiceRef) return false;
      return applyProviderEvent("xendit", ev, order);
    },
    testConnection: async () => {
      const settings = await dormantGatewaySettings();
      if (!settings.xenditSecretKey) return { ok: false, message: "Xendit secret key is not set." };
      try {
        const ok = await testXendit(settings.xenditSecretKey);
        return ok
          ? { ok: true, message: `Connected to Xendit (${settings.xenditSecretKey.startsWith("xnd_development") ? "test" : "live"} mode).` }
          : { ok: false, message: "Xendit rejected the secret key." };
      } catch { return { ok: false, message: "Could not reach Xendit." }; }
    },
  },
  mayar: {
    id: "mayar", label: "Mayar",
    configured: (s) => s.mayarConfigured,
    createLink: async (order, origin, name = "") => {
      const reuse = reusableInvoiceUrl(order, "mayar");
      if (reuse) return reuse;
      assertInvoiceCreatable(order, "mayar");
      const settings = await dormantGatewaySettings();
      if (!settings.mayarConfigured) throw new Error("Mayar is not configured yet. Contact the admin.");
      const payment = await createMayarPayment(settings.mayarApiKey, settings.mayarApiBase, {
        orderId: order.id, amount: order.total, email: order.email,
        name: name || order.buyer_name || order.email || "Customer",
        description: orderDescription(order),
        redirectUrl: payReturn(order, origin),
        expiresAt: order.expires_at,
      });
      return storeInvoice(order, payment.id, payment.link);
    },
    verifyWebhook: async ({ url }) => {
      const settings = await dormantGatewaySettings();
      return verifyCallbackToken(settings.mayarWebhookToken, url.searchParams.get("token"));
    },
    // Token checked in verifyWebhook; paid is re-checked via API
    // before fulfilling (Mayar does not sign payloads). Non-paid
    // events are classified facts, never dropped.
    applyWebhook: async (wh: MayarWebhook) => {
      const db = await getDb();
      let order: Order | null = null;
      const orderId = mayarWebhookOrderId(wh);
      if (orderId) order = await getOrder(orderId);
      if (!order) {
        const pid = wh.data?.productId ?? wh.data?.id;
        if (pid) {
          const row = await db.prepare(
            "SELECT * FROM payment_orders WHERE provider_invoice_id = ? AND method = 'mayar'",
          ).bind(pid).first();
          order = row ? rowToOrder(row) : null;
        }
      }
      if (!order || order.method !== "mayar") return false;
      const ev = classifyMayarWebhook(wh);
      if (ev.kind !== "paid") return applyProviderEvent("mayar", ev, order);
      if (!order.provider_invoice_id) return false;
      const settings = await dormantGatewaySettings();
      if (!settings.mayarApiKey) return false;
      const payment = await getMayarPayment(settings.mayarApiKey, settings.mayarApiBase, order.provider_invoice_id);
      const checked = classifyMayarPayment(payment);
      if (checked.kind !== "paid") return false;
      return applyProviderEvent("mayar", checked, order);
    },
    testConnection: async () => {
      const settings = await dormantGatewaySettings();
      if (!settings.mayarApiKey) return { ok: false, message: "Mayar API key is not set." };
      try {
        const ok = await testMayar(settings.mayarApiKey, settings.mayarApiBase);
        return ok
          ? { ok: true, message: `Connected to Mayar (${settings.mayarApiBase.includes("mayar.io") ? "sandbox" : "production"}).` }
          : { ok: false, message: "Mayar rejected the API key (check key matches the API base environment)." };
      } catch { return { ok: false, message: "Could not reach Mayar." }; }
    },
  },
  stripe: {
    id: "stripe", label: "Stripe",
    configured: (s) => s.stripeConfigured,
    createLink: async (order, origin) => {
      const reuse = reusableInvoiceUrl(order, "stripe");
      if (reuse) return reuse;
      assertInvoiceCreatable(order, "stripe");
      const settings = await dormantGatewaySettings();
      if (!settings.stripeConfigured) throw new Error("Stripe is not configured yet. Contact the admin.");
      const back = payReturn(order, origin);
      const session = await createStripeCheckoutSession(settings.stripeSecretKey, {
        orderId: order.id, amountIdr: order.total, email: order.email,
        productName: orderDescription(order),
        successUrl: back, cancelUrl: back, expiresAt: order.expires_at,
      });
      return storeInvoice(order, session.id, session.url);
    },
    verifyWebhook: async ({ raw, headers }) => {
      const settings = await dormantGatewaySettings();
      return verifyStripeSignature(settings.stripeWebhookSecret, raw, headers.get("stripe-signature"));
    },
    // Signature verified in verifyWebhook; classification carries
    // amount/currency/metadata, orders validate + record facts.
    applyWebhook: async (ev: StripeEvent) => {
      const orderId = stripeEventOrderId(ev);
      if (!orderId) return false;
      const order = await getOrder(orderId);
      if (!order || order.method !== "stripe") return false;
      const classified = classifyStripeEvent(ev);
      if (order.provider_invoice_id && classified.invoiceRef
          && classified.kind === "paid"
          && order.provider_invoice_id !== classified.invoiceRef) return false;
      return applyProviderEvent("stripe", classified, order);
    },
    testConnection: async () => {
      const settings = await dormantGatewaySettings();
      if (!settings.stripeSecretKey) return { ok: false, message: "Stripe secret key is not set." };
      try {
        const ok = await testStripe(settings.stripeSecretKey);
        return ok
          ? { ok: true, message: `Connected to Stripe (${settings.stripeSecretKey.startsWith("sk_test") ? "test" : "live"} mode).` }
          : { ok: false, message: "Stripe rejected the secret key." };
      } catch { return { ok: false, message: "Could not reach Stripe." }; }
    },
  },
  singapay: {
    id: "singapay", label: "SingaPay",
    configured: (s) => s.singapayConfigured,
    createLink: async (order, origin, name = "") => {
      const reuse = reusableInvoiceUrl(order, "singapay");
      if (reuse) return reuse;
      assertInvoiceCreatable(order, "singapay");
      const settings = await dormantGatewaySettings();
      if (!settings.singapayConfigured) throw new Error("SingaPay is not configured yet. Contact the admin.");
      const back = payReturn(order, origin);
      const link = await createSingaPayPaymentLink(settings.singapay, {
        orderId: order.id, amount: order.total,
        description: orderDescription(order),
        successUrl: back, expiredUrl: back, expiresAt: order.expires_at,
        customerName: name || order.buyer_name, customerEmail: order.email,
      });
      return storeInvoice(order, link.id, link.payment_url);
    },
    verifyWebhook: async ({ raw, headers }) => {
      const settings = await dormantGatewaySettings();
      return verifySingaPayWebhook(settings.singapay, raw, {
        signature: headers.get("x-signature"),
        timestamp: headers.get("x-timestamp"),
        authorization: headers.get("authorization"),
        partnerId: headers.get("x-partner-id"),
      });
    },
    // HMAC verified in verifyWebhook; classification + facts here.
    applyWebhook: async (wh: SingaPayWebhook) => {
      const refs = singapayWebhookRefs(wh);
      let order: Order | null = null;
      if (refs.orderId) order = await getOrder(refs.orderId);
      const db = await getDb();
      if (!order && refs.paymentLinkId) {
        const row = await db.prepare(
          "SELECT * FROM payment_orders WHERE provider_invoice_id = ? AND method = 'singapay'",
        ).bind(refs.paymentLinkId).first();
        order = row ? rowToOrder(row) : null;
      }
      if (!order || order.method !== "singapay") return false;
      const ev = classifySingaPayWebhook(wh);
      if (order.provider_invoice_id && ev.invoiceRef
          && order.provider_invoice_id !== ev.invoiceRef) return false;
      return applyProviderEvent("singapay", ev, order);
    },
    testConnection: async () => {
      const settings = await dormantGatewaySettings();
      if (!settings.singapayConfigured)
        return { ok: false, message: "SingaPay needs Client ID, API key, Client Secret and account ID." };
      try {
        await testSingaPay(settings.singapay);
        return { ok: true, message: `Connected to SingaPay (${settings.singapay.apiBase.includes("sandbox") ? "sandbox" : "production"}).` };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : "Could not reach SingaPay." };
      }
    },
  },
};
