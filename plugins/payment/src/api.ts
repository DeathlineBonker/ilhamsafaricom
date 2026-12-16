// Payment plugin public contract.
// Selling plugins (community tiers today; shop/courses later) own product,
// price, benefits, period and discount. They hand payment a snapshot via
// createOrderForProduct (orders.ts); payment owns providers, verification,
// order state, and dispatching fulfillment back through the confirmation
// handler the selling plugin registered. Payment knows nothing about
// tiers, offers or members. EmDash has no inter-plugin RPC, and these are
// native plugins in one codebase, so the contract is a typed import —
// not a monkey patch.
export interface ProductSnapshot {
  sourcePlugin: string;
  productRef: string;
  title: string;
  description?: string;
  benefits: string[];
  /** Neutral display lines for /pay + email (benefits, period, details).
   *  Preferred over benefits/periodLabel for new sellers; validateSnapshot
   *  derives it from benefits+periodLabel when absent. Max 20. */
  displayLines?: string[];
  /** e.g. "1 year — 2 months free"; owned by the selling plugin. */
  periodLabel?: string;
  durationDays?: number | null;
  offerId?: string;
  amountIdr: number;
  /** ISO 4217. Only "IDR" is supported by the current providers. */
  currency?: string;
  compareAtIdr?: number;
  discountLabel?: string;
}

export type PaymentMethodId = "manual-bank" | "moota" | "xendit" | "mayar" | "stripe" | "singapay";
/** An order is created before the buyer picks a method on payment's own
 *  page (/pay/<id>); until then its method is "unselected" and no unique
 *  code / hosted invoice exists yet. */
export type OrderMethod = PaymentMethodId | "unselected";
export const payPath = (orderId: string) => `/pay/${encodeURIComponent(orderId)}`;

export type OrderStatus = "pending" | "paid" | "expired" | "cancelled" | "refunded";
export type FulfillmentStatus = "pending" | "done" | "failed";

export interface PaymentMethod {
  id: PaymentMethodId;
  label: string;
  detail: string;
  automatic: boolean;
}

export interface MethodPrefs { disabled?: PaymentMethodId[]; order?: PaymentMethodId[] }
export function parseMethodPrefs(disabledCsv?: string|null, orderCsv?: string|null): MethodPrefs {
  const parse=(v?:string|null):PaymentMethodId[]=>((v??"").split(",").map(x=>x.trim()).filter(isPaymentMethodId) as PaymentMethodId[]);
  return { disabled: parse(disabledCsv), order: parse(orderCsv) };
}
export interface ProviderSettings {
  bankConfigured: boolean;
  mootaConfigured: boolean;
  xenditConfigured?: boolean;
  mayarConfigured?: boolean;
  stripeConfigured?: boolean;
  singapayConfigured?: boolean;
}

export const PAYMENT_METHODS: Record<PaymentMethodId, PaymentMethod> = {
  "manual-bank": {
    id: "manual-bank",
    label: "Bank transfer (manual confirmation)",
    detail: "Transfer the exact total. The admin confirms your payment and activates your purchase.",
    automatic: false,
  },
  xendit: {
    id: "xendit",
    label: "Xendit (VA, QRIS, e-wallet, card)",
    detail: "Pay on Xendit's secure page. Payment activates your purchase automatically.",
    automatic: true,
  },
  mayar: {
    id: "mayar",
    label: "Mayar (QRIS, VA, e-wallet)",
    detail: "Pay on Mayar's secure page. Payment activates your purchase automatically.",
    automatic: true,
  },
  stripe: {
    id: "stripe",
    label: "Stripe (international card)",
    detail: "Pay by card on Stripe's secure page. Payment activates your purchase automatically.",
    automatic: true,
  },
  singapay: {
    id: "singapay",
    label: "SingaPay (QRIS, VA, e-wallet, card)",
    detail: "Pay on SingaPay's secure page. Payment activates your purchase automatically.",
    automatic: true,
  },
  moota: {
    id: "moota",
    label: "Bank transfer (automatic confirmation)",
    detail: "Transfer the exact total. Your payment is detected automatically within minutes and activates your purchase.",
    automatic: true,
  },
};

/** Only methods the admin has actually set up are offered at checkout. */
export function availableMethods(s: ProviderSettings, prefs: MethodPrefs = {}): PaymentMethod[] {
  const configured: PaymentMethodId[] = [];
  if (s.xenditConfigured) configured.push("xendit");
  if (s.mayarConfigured) configured.push("mayar");
  if (s.stripeConfigured) configured.push("stripe");
  if (s.singapayConfigured) configured.push("singapay");
  if (s.bankConfigured && s.mootaConfigured) configured.push("moota");
  if (s.bankConfigured) configured.push("manual-bank");
  const disabled = new Set(prefs.disabled ?? []);
  const ordered = [...(prefs.order ?? []).filter(id=>configured.includes(id)),
    ...configured.filter(id=>!(prefs.order ?? []).includes(id))];
  return ordered.filter(id=>!disabled.has(id)).map(id=>PAYMENT_METHODS[id]);
}

export function isPaymentMethodId(v: unknown): v is PaymentMethodId {
  return v === "manual-bank" || v === "moota" || v === "xendit" || v === "mayar" || v === "stripe" || v === "singapay";
}

/** Hosted-page providers charge the exact amount; bank transfer methods
 *  need a unique code appended so a mutation can be matched to one order. */
export function isHostedMethod(method: PaymentMethodId): boolean {
  return method === "xendit" || method === "mayar" || method === "stripe" || method === "singapay";
}

export function uniqueCodeFor(method: PaymentMethodId, rand: () => number = Math.random): number {
  return isHostedMethod(method) ? 0 : 1 + Math.floor(rand() * 999);
}

export function validateSnapshot(s: ProductSnapshot): ProductSnapshot {
  if (!s.sourcePlugin?.trim() || !s.productRef?.trim() || !s.title?.trim())
    throw new Error("Product snapshot is incomplete.");
  if (!Number.isInteger(s.amountIdr) || s.amountIdr <= 0)
    throw new Error("Product price is not set yet. Contact the admin.");
  const currency = (s.currency ?? "IDR").trim().toUpperCase();
  // Every provider integration here charges IDR; accepting another
  // currency would silently charge the IDR amount under a foreign label.
  if (currency !== "IDR")
    throw new Error(`Currency ${currency || "(empty)"} is not supported yet — orders are charged in IDR.`);
  const benefits = (s.benefits ?? []).map((b) => b.trim()).filter(Boolean).slice(0, 20);
  const displayLines = ((s.displayLines ?? []).map((b) => b.trim()).filter(Boolean).length
    ? (s.displayLines ?? []).map((b) => b.trim()).filter(Boolean)
    : [...benefits, ...(s.periodLabel?.trim() ? [s.periodLabel.trim()] : [])]
  ).slice(0, 20);
  return {
    ...s,
    sourcePlugin: s.sourcePlugin.trim(),
    productRef: s.productRef.trim(),
    title: s.title.trim(),
    currency,
    benefits: benefits.length ? benefits : displayLines,
    displayLines,
  };
}

// --- Generic order creation input -------------------------------------------

export interface OrderBuyer {
  /** Selling plugin's user id; omit/null for a guest checkout. */
  userId?: string | null;
  email?: string | null;
  name?: string | null;
}

export interface CreateOrderInput {
  buyer: OrderBuyer;
  snapshot: ProductSnapshot;
  /** Optional: omit to let the buyer choose on /pay/<id>. */
  method?: PaymentMethodId;
  /** Where hosted providers send the buyer back. Absolute http(s) URL or
   *  site-relative path ("/checkout?order={order_id}"). The literal
   *  "{order_id}" placeholder is substituted at redirect time, since the
   *  caller cannot know the id before creation. Stored on the order. */
  returnUrl?: string | null;
  /** Opaque selling-plugin data, handed back to the confirmation handler. */
  metadata?: Record<string, unknown>;
  /** Reuse the still-pending order with this key instead of creating a
   *  duplicate (retired and recreated if method/product/price changed).
   *  Callers should pass a stable key per buyer+product. */
  dedupeKey?: string | null;
}

export interface NormalizedCreateOrderInput {
  buyer: { userId: string | null; email: string; name: string };
  snapshot: ProductSnapshot;
  method: OrderMethod;
  returnUrl: string | null;
  metadata: Record<string, unknown>;
  dedupeKey: string | null;
}

const MAX_METADATA_BYTES = 8192;

export function validateReturnUrl(v: string | null | undefined): string | null {
  const url = (v ?? "").trim();
  if (!url) return null;
  if (url.length > 2048) throw new Error("Return URL is too long.");
  if (url.startsWith("/")) {
    // Site-relative only; "//host" would be a protocol-relative open redirect.
    if (url.startsWith("//") || url.startsWith("/\\"))
      throw new Error("Return URL must be an http(s) URL or a site-relative path.");
    return url;
  }
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("Return URL is not a valid URL."); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error("Return URL must be an http(s) URL or a site-relative path.");
  return url;
}

export function normalizeCreateOrderInput(input: CreateOrderInput): NormalizedCreateOrderInput {
  const snapshot = validateSnapshot(input.snapshot);
  const method: OrderMethod = input.method ?? "unselected";
  if (method !== "unselected" && !isPaymentMethodId(method)) throw new Error("That payment method is not available yet. Pick another method.");
  const userId = input.buyer?.userId?.trim() || null;
  const email = (input.buyer?.email ?? "").trim();
  const name = (input.buyer?.name ?? "").trim().slice(0, 200);
  // Fulfillment needs someone to fulfill for: a known user or an email.
  if (!userId && !email) throw new Error("Buyer needs a user id or an email address.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error("Buyer email address looks invalid.");
  const metadata = input.metadata ?? {};
  if (typeof metadata !== "object" || Array.isArray(metadata))
    throw new Error("Order metadata must be a plain object.");
  let metadataJson: string;
  try { metadataJson = JSON.stringify(metadata); }
  catch { throw new Error("Order metadata is not JSON-serializable."); }
  if (metadataJson.length > MAX_METADATA_BYTES)
    throw new Error("Order metadata is too large.");
  const dedupeKey = input.dedupeKey?.trim() || null;
  if (dedupeKey && dedupeKey.length > 200) throw new Error("Dedupe key is too long.");
  return {
    buyer: { userId, email, name },
    snapshot, method,
    returnUrl: validateReturnUrl(input.returnUrl),
    metadata, dedupeKey,
  };
}

/** What to do with a still-pending order found by dedupe key. Reuse only
 *  when it would charge exactly what the caller now asks; a method switch
 *  (or product/price change) retires it so the buyer never pays a stale
 *  total or through a method they no longer picked. */
export function dedupeDecision(
  existing: { method: string; amount_idr: number; source_plugin: string; product_ref: string } | null,
  want: { method: OrderMethod; amountIdr: number; sourcePlugin: string; productRef: string },
): "create" | "reuse" | "retire" {
  if (!existing) return "create";
  const same = (existing.method === want.method || want.method === "unselected")
    && existing.amount_idr === want.amountIdr
    && existing.source_plugin === want.sourcePlugin
    && existing.product_ref === want.productRef;
  return same ? "reuse" : "retire";
}

/** Dedupe keys are namespaced per seller so two sellers can never
 *  collide/reuse each other's pending order. Already-namespaced keys
 *  (e.g. community's "community:<user>:<slot>:<offer>") pass through. */
export function namespacedDedupeKey(seller: string, key: string | null | undefined): string | null {
  const k = (key ?? "").trim();
  if (!k) return null;
  const ns = seller.trim();
  return k === ns || k.startsWith(`${ns}:`) ? k : `${ns}:${k}`;
}

// --- Order state transitions (pure; orders.ts enforces them in SQL) ---------

export function canCancelOrder(status: OrderStatus): boolean {
  return status === "pending";
}
export function canRefundOrder(status: OrderStatus): boolean {
  return status === "paid";
}
export function canRetryFulfillment(order: { status: OrderStatus; fulfillment_status?: string | null }): boolean {
  return order.status === "paid"
    && (order.fulfillment_status === "failed" || order.fulfillment_status === "pending");
}

/** Payment admin is an EmDash-admin surface, not a selling-plugin one. */
export const PAYMENT_ADMIN_MIN_ROLE = 50;
export function isPaymentAdmin(user: { id?: unknown; role?: unknown } | null | undefined): boolean {
  return !!user?.id && typeof user.role === "number" && user.role >= PAYMENT_ADMIN_MIN_ROLE;
}

/** Who is acting on the cashier. Callers (plugin route / host) MUST pass
 *  isOwner explicitly — payment cannot know a seller's owner. Decisions
 *  (Henry, 2026-12-16): mark-paid / reject-proof / cancel / retry are
 *  team work (role >= 20 or admin); refund is owner-only (role >= 50
 *  AND isOwner === true). Missing owner flag = refund refused. */
export interface PaymentActor {
  id?: string | null;
  role?: number | null;
  isOwner?: boolean;
  isAdmin?: boolean;
}
export const PAYMENT_TEAM_MIN_ROLE = 20;
export function isPaymentTeam(actor: PaymentActor | null | undefined): boolean {
  return !!actor?.id && (actor.isAdmin === true
    || (typeof actor.role === "number" && actor.role >= PAYMENT_TEAM_MIN_ROLE));
}
export const canMarkPaid = isPaymentTeam;
export const canRejectProof = isPaymentTeam;
export const canCancelPaymentOrder = isPaymentTeam;
export function canRefundPaymentOrder(actor: PaymentActor | null | undefined): boolean {
  return !!actor?.id && actor.isOwner === true
    && typeof actor.role === "number" && actor.role >= PAYMENT_ADMIN_MIN_ROLE;
}

// --- Stored-row helpers ------------------------------------------------------

/** Legacy rows (and generic orders on a pre-A1 database, where the legacy
 *  NOT NULL columns force '' placeholders) read back with nulls. */
export function nullableId(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  return s ? s : null;
}

export function parseMetadata(json: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(json || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

export function parseSnapshot(json: string | null | undefined): ProductSnapshot | null {
  try {
    const v = JSON.parse(json || "{}");
    if (!v || typeof v !== "object" || !v.sourcePlugin || !v.productRef) return null;
    return v as ProductSnapshot;
  } catch { return null; }
}

/** Seller return target stored on the order (absolute as-is, site-relative
 *  resolved against origin), else payment's own page for the order.
 *  Hosted providers return to /pay/<id> (see orders.ts), not here: this is
 *  where the pay page sends the buyer back to the selling plugin. */
export function resolveReturnUrl(
  order: { id: string; return_url?: string | null }, origin: string,
): string {
  const stored = (order.return_url ?? "").trim()
    .replaceAll("{order_id}", encodeURIComponent(order.id));
  if (stored.startsWith("/")) return `${origin.replace(/\/$/, "")}${stored}`;
  if (stored) return stored;
  return `${origin.replace(/\/$/, "")}${payPath(order.id)}`;
}

export function orderDescription(order: { product_title?: string | null }): string {
  return order.product_title?.trim() || "Purchase";
}

// --- Fulfillment -------------------------------------------------------------

export interface ConfirmedOrder {
  /** Same as orderId (legacy field name). */
  id: string;
  orderId: string;
  /** Same as seller (legacy field name). */
  sourcePlugin: string;
  seller: string;
  productRef: string;
  /** Null for guest orders. */
  userId: string | null;
  buyerEmail: string;
  /** Same as buyerEmail. */
  email: string;
  buyerName: string;
  buyer: { userId: string | null; email: string; name: string };
  snapshot: ProductSnapshot | null;
  /** Same as snapshot. */
  product: ProductSnapshot | null;
  metadata: Record<string, unknown>;
  currency: string;
  amountIdr: number;
  /** Same as amountIdr (pre-unique-code amount). */
  amount: number;
  total: number;
  method: OrderMethod;
  status: OrderStatus;
  proof: { url: string; submittedAt: string | null } | null;
  paidAt: string | null;
  expiresAt: string | null;
  createdAt: string | null;
}

/** Build the handler payload from a stored order row, tolerating legacy
 *  rows that predate snapshot/metadata/currency columns. No seller is
 *  ever assumed: a row without source_plugin reads as seller "". */
export function confirmedOrderFromRow(row: {
  id: string; source_plugin?: string | null; product_ref?: string | null;
  tier?: string | null; user_id?: string | null; email?: string | null;
  buyer_name?: string | null; product_title?: string | null;
  product_snapshot?: string | null; metadata?: string | null;
  currency?: string | null; amount_idr: number; total: number;
  method: OrderMethod; offer_id?: string | null; duration_days?: number | null;
  status?: OrderStatus | null; proof_url?: string | null;
  claimed_at?: string | null; paid_at?: string | null;
  expires_at?: string | null; created_at?: string | null;
}): ConfirmedOrder {
  const sourcePlugin = row.source_plugin?.trim() || "";
  const productRef = row.product_ref?.trim() || row.tier?.trim() || "";
  const snapshot = parseSnapshot(row.product_snapshot) ?? (productRef ? {
    sourcePlugin, productRef,
    title: row.product_title?.trim() || "Purchase",
    benefits: [], displayLines: [], amountIdr: row.amount_idr,
    offerId: row.offer_id ?? undefined, durationDays: row.duration_days ?? null,
    currency: row.currency?.trim() || "IDR",
  } : null);
  const userId = nullableId(row.user_id);
  const email = row.email ?? "";
  const name = row.buyer_name ?? "";
  return {
    id: row.id, orderId: row.id, sourcePlugin, seller: sourcePlugin, productRef,
    userId, buyerEmail: email, email, buyerName: name,
    buyer: { userId, email, name },
    snapshot, product: snapshot,
    metadata: parseMetadata(row.metadata),
    currency: row.currency?.trim() || "IDR",
    amountIdr: row.amount_idr, amount: row.amount_idr,
    total: row.total, method: row.method,
    status: row.status ?? "pending",
    proof: row.proof_url ? { url: row.proof_url, submittedAt: row.claimed_at ?? null } : null,
    paidAt: row.paid_at ?? null,
    expiresAt: row.expires_at ?? null,
    createdAt: row.created_at ?? null,
  };
}

export type ConfirmationHandler = (order: ConfirmedOrder, actor: string) => Promise<void>;
const handlers = new Map<string, ConfirmationHandler>();
const refundHandlers = new Map<string, ConfirmationHandler>();
const rejectHandlers = new Map<string, ConfirmationHandler>();

export interface SellerHandlers {
  /** Required. Idempotent: may be retried / race the original dispatch. */
  onPaid: ConfirmationHandler;
  /** Required before any refund of this seller's orders can execute;
   *  refund without it throws explicitly (never a silent no-op). */
  onRefund?: ConfirmationHandler;
  /** Required before proof rejection of this seller's orders can
   *  execute; rejection without it throws explicitly. Cashier email is
   *  sent by payment either way once rejection proceeds. */
  onProofRejected?: ConfirmationHandler;
}

/** THE one registration point: a selling plugin declares its handlers
 *  once at activation. Idempotent — safe to call in every isolate. */
export function registerSeller(seller: string, sellerHandlers: SellerHandlers): void {
  const id = seller?.trim();
  if (!id) throw new Error("registerSeller needs a seller id.");
  if (typeof sellerHandlers?.onPaid !== "function")
    throw new Error(`registerSeller("${id}") needs an onPaid handler.`);
  handlers.set(id, sellerHandlers.onPaid);
  if (sellerHandlers.onRefund) refundHandlers.set(id, sellerHandlers.onRefund);
  if (sellerHandlers.onProofRejected) rejectHandlers.set(id, sellerHandlers.onProofRejected);
}
export function hasSellerHandler(
  seller: string, kind: "onPaid" | "onRefund" | "onProofRejected",
): boolean {
  const map = kind === "onPaid" ? handlers : kind === "onRefund" ? refundHandlers : rejectHandlers;
  return map.has(seller);
}
export function registeredSellers(): string[] { return [...handlers.keys()]; }

/** Selling plugins register once, keyed by snapshot.sourcePlugin.
 *  Handlers MUST be idempotent: fulfillment can be retried by an admin,
 *  and a retry may race the original dispatch. Prefer registerSeller. */
export function registerConfirmationHandler(sourcePlugin: string, handler: ConfirmationHandler) {
  handlers.set(sourcePlugin, handler);
}
export function registerRefundHandler(s: string, h: ConfirmationHandler) { refundHandlers.set(s, h); }
export function registerProofRejectHandler(s: string, h: ConfirmationHandler) { rejectHandlers.set(s, h); }

/** Refund/reject NEVER no-op silently: a missing handler blocks the
 *  admin action with an explicit error before money/access state moves. */
export async function dispatchRefund(order: ConfirmedOrder, actor: string): Promise<void> {
  const h = refundHandlers.get(order.sourcePlugin);
  if (!h) throw new Error(
    `No refund handler registered for seller "${order.sourcePlugin}" — refund blocked. Register onRefund via registerSeller first.`);
  await h(order, actor);
}
export async function dispatchProofReject(order: ConfirmedOrder, actor: string): Promise<void> {
  const h = rejectHandlers.get(order.sourcePlugin);
  if (!h) throw new Error(
    `No proof-rejected handler registered for seller "${order.sourcePlugin}" — proof rejection blocked. Register onProofRejected via registerSeller first.`);
  await h(order, actor);
}

export type DispatchResult = { ok: true } | { ok: false; error: string };

/** The single fulfillment path. Never throws: a missing handler or a
 *  handler error is reported so the order can be marked
 *  fulfillment_status='failed' (the payment itself still stands). */
export async function dispatchConfirmation(order: ConfirmedOrder, actor: string): Promise<DispatchResult> {
  const handler = handlers.get(order.sourcePlugin);
  if (!handler)
    return { ok: false, error: `No confirmation handler registered for source plugin "${order.sourcePlugin}".` };
  try {
    await handler(order, actor);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Member-facing error text: our own thrown messages pass, driver/SQL
 *  internals never reach the client. */
export function safePaymentError(e: unknown, fallback = "Payment failed. Try again shortly."): string {
  const m = e instanceof Error ? e.message : "";
  if (!m || m.length > 240 || /SQL|D1_|constraint|stack|undefined|null/i.test(m)) return fallback;
  return m;
}

/** Buyer-safe order view: no seller metadata, no mutation internals. */
export function publicOrderView<T extends object>(order: T) {
  const { metadata: _m, mutation_id: _mut, dedupe_key: _d,
    guest_token_hash: _g, guest_token: _gt, ...rest } = order as any;
  return rest;
}
