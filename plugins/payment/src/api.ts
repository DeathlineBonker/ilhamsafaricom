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
  /** Seller summary lines for /pay (title + max 2 rendered; rebuild
   *  contract §4 — one line: duration + end date, no benefits).
   *  validateSnapshot derives it from benefits+periodLabel for legacy
   *  snapshots when absent. Stored cap 20 for old snapshots. */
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

/** GW0: the buyer chooses a payment METHOD, never a gateway. The only
 *  developed method is bank transfer; manual confirmation and Moota
 *  auto-verification are the same buyer action (transfer the exact
 *  total incl. unique code), so they are one door — the confirmation
 *  provider ("manual" | "moota") is a system detail stored on the
 *  order's provider column, never a buyer choice or label. */
export type PaymentMethodId = "bank-transfer";
/** Pre-GW0 method ids for the same bank-transfer door. Accepted as
 *  input aliases (seller compat) and normalized on read/migration;
 *  never stored on new orders, never shown to buyers.
 *  Removal criterion (data, not guesswork — Kontrak H §3c): delete
 *  these aliases only when, in BOTH staging and production,
 *  (1) SELECT COUNT(*) FROM payment_orders
 *      WHERE method IN ('manual-bank','moota') = 0, and
 *  (2) disabledMethods/methodOrder settings contain neither id, and
 *  (3) no seller passes them (grep preselectMethod/method inputs).
 *  Until that query is run and returns zero, the aliases stay. */
export type LegacyBankMethodId = "manual-bank" | "moota";
/** Gateways whose provider code exists but is NOT developed yet
 *  (GW1+): dormant — never offered to buyers, never enable-able in
 *  admin, even when credentials happen to be configured. The ids stay
 *  in OrderMethod only so pre-GW0 hosted orders/webhooks keep working. */
export type DormantGatewayId = "xendit" | "mayar" | "stripe" | "singapay";
/** What a seller/buyer may pass as a method: the real method, a legacy
 *  alias (mapped to bank-transfer), or a dormant gateway id (rejected
 *  as not available — a runtime error, not a silent fallback). */
export type PaymentMethodInput = PaymentMethodId | LegacyBankMethodId | DormantGatewayId;
/** Confirmation provider behind bank-transfer (admin/system only). */
export type BankProviderId = "manual" | "moota";
/** An order is created before the buyer picks a method on payment's own
 *  page (/pay/<id>); until then its method is "unselected" and no unique
 *  code exists yet. Dormant ids appear only on pre-GW0 stored orders. */
export type OrderMethod = PaymentMethodId | DormantGatewayId | "unselected";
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
/** Admin method prefs operate on bank-transfer. Legacy ids in stored
 *  prefs map onto it — so disabling "manual-bank" (or "moota") in an
 *  old pref disables the one bank-transfer door; there is no separate
 *  manual/moota door left to keep open. Dormant gateway ids are
 *  dropped: they cannot enable or order anything in GW0. */
export function parseMethodPrefs(disabledCsv?: string|null, orderCsv?: string|null): MethodPrefs {
  const parse=(v?:string|null):PaymentMethodId[]=>[...new Set(
    (v??"").split(",").map(x=>normalizeMethodInput(x.trim())).filter(Boolean) as PaymentMethodId[])];
  return { disabled: parse(disabledCsv), order: parse(orderCsv) };
}
// Live catalog inputs only. Dormant gateway credentials are not an
// input here at all (Kontrak H isolation): configured or not, they
// cannot surface a buyer method.
export interface ProviderSettings {
  bankConfigured: boolean;
  mootaConfigured: boolean;
}

/** Buyer-facing catalog: method labels in buyer language, no gateway
 *  names (no Xendit/Mayar/Stripe/SingaPay/Moota/manual). GW0 has one. */
export const PAYMENT_METHODS: Record<PaymentMethodId, PaymentMethod> = {
  "bank-transfer": {
    id: "bank-transfer",
    label: "Bank transfer",
    detail: "Transfer the exact total incl. code.",
    automatic: false,
  },
};

/** Only developed + configured methods are offered. GW0: bank-transfer
 *  appears iff a bank account is configured (Moota only changes how
 *  confirmation happens behind the scenes); dormant gateway
 *  credentials never surface a method. */
export function availableMethods(s: ProviderSettings, prefs: MethodPrefs = {}): PaymentMethod[] {
  if (!s.bankConfigured) return [];
  const disabled = new Set((prefs.disabled ?? [])
    .map((id) => normalizeMethodInput(id)).filter(Boolean));
  if (disabled.has("bank-transfer")) return [];
  return [{ ...PAYMENT_METHODS["bank-transfer"], automatic: !!s.mootaConfigured }];
}

export function isPaymentMethodId(v: unknown): v is PaymentMethodId {
  return v === "bank-transfer";
}
export function isLegacyBankMethodId(v: unknown): v is LegacyBankMethodId {
  return v === "manual-bank" || v === "moota";
}
export function isDormantGatewayId(v: unknown): v is DormantGatewayId {
  return v === "xendit" || v === "mayar" || v === "stripe" || v === "singapay";
}
/** The bank-transfer door under any of its ids (current + legacy). */
export function isBankTransferMethod(v: unknown): boolean {
  return isPaymentMethodId(v) || isLegacyBankMethodId(v);
}
/** Map a method input to the real method: bank-transfer and its legacy
 *  aliases -> "bank-transfer"; dormant/unknown -> null (not available). */
export function normalizeMethodInput(v: unknown): PaymentMethodId | null {
  return isBankTransferMethod(v) ? "bank-transfer" : null;
}
/** Which confirmation provider serves bank-transfer right now: Moota
 *  auto-verification when configured, manual proof + team mark-paid
 *  otherwise. Proof upload stays available either way (fallback). */
export function bankProviderFor(mootaConfigured: boolean): BankProviderId {
  return mootaConfigured ? "moota" : "manual";
}
/** Normalize a stored row's method/provider pair: legacy manual-bank ->
 *  bank-transfer/manual, legacy moota -> bank-transfer/moota. Dormant
 *  hosted and unselected rows pass through untouched. */
export function normalizeStoredMethodProvider(
  method: string | null | undefined, provider?: string | null,
): { method: OrderMethod; provider: string } {
  if (method === "manual-bank") return { method: "bank-transfer", provider: "manual" };
  if (method === "moota") return { method: "bank-transfer", provider: "moota" };
  if (method === "bank-transfer")
    return { method, provider: provider === "moota" ? "moota" : "manual" };
  const m = (method || "unselected") as OrderMethod;
  return { method: m, provider: provider?.trim() || m };
}

/** Dormant hosted gateways charge the exact amount; bank-transfer (the
 *  only developed method) needs a unique code appended so a bank
 *  mutation can be matched to one order. */
export function isHostedMethod(method: string): boolean {
  return isDormantGatewayId(method);
}

/** Unique code 1..999 for bank-transfer only (legacy aliases are the
 *  same door); every other method charges the exact amount. */
export function uniqueCodeFor(method: string, rand: () => number = Math.random): number {
  return isBankTransferMethod(method) ? 1 + Math.floor(rand() * 999) : 0;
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
  /** Optional: omit to let the buyer choose on /pay/<id>. Legacy
   *  manual-bank/moota are accepted aliases for bank-transfer;
   *  dormant gateway ids are rejected as not available. */
  method?: PaymentMethodInput;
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
  const method: OrderMethod = input.method == null
    ? "unselected" : (normalizeMethodInput(input.method) ?? "unselected");
  if (input.method != null && method === "unselected")
    throw new Error("That payment method is not available yet. Pick another method.");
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
  const same = (normalizeStoredMethodProvider(existing.method).method === want.method
      || want.method === "unselected")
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

/** Payment admin answer comes from the caller as an explicit flag —
 *  payment is generic and never derives authority from a host role
 *  number or a selling plugin's capability table (Kontrak D). */
export function isPaymentAdmin(
  user: { id?: unknown; isAdmin?: unknown } | null | undefined,
): boolean {
  return !!user?.id && user.isAdmin === true;
}

/** Who is acting on the cashier, with capability answers computed by
 *  the caller (community: payment.markPaid / payment.refund rows).
 *  Callers MUST pass flags explicitly — payment cannot know a
 *  seller's owner or team. Decisions: mark-paid / reject-proof /
 *  cancel / retry are team work (canMarkPaid, or owner/admin
 *  identity); refund is owner identity only, and an explicit
 *  canRefund === false from the caller still refuses. Missing flags
 *  fail closed. `role` is accepted for caller compatibility and is
 *  never read for a decision. */
export interface PaymentActor {
  id?: string | null;
  /** @deprecated Ignored: pass canMarkPaid/canRefund/isAdmin flags. */
  role?: number | null;
  isOwner?: boolean;
  isAdmin?: boolean;
  canMarkPaid?: boolean;
  canRefund?: boolean;
}
export function isPaymentTeam(actor: PaymentActor | null | undefined): boolean {
  // Owner/admin identity counts as team: a Better Auth-only owner may
  // carry no EmDash role number yet still runs the cashier desk.
  return !!actor?.id && (actor.canMarkPaid === true
    || actor.isOwner === true || actor.isAdmin === true);
}
export const canMarkPaid = isPaymentTeam;
export const canRejectProof = isPaymentTeam;
export function canRefundPaymentOrder(actor: PaymentActor | null | undefined): boolean {
  // One owner definition: explicit owner identity only. Admin is not
  // owner, and a caller-computed canRefund flag never widens this.
  return !!actor?.id && actor.isOwner === true && actor.canRefund !== false;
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
  /** Confirmation provider (manual/moota for bank-transfer; dormant
   *  gateway id on pre-GW0 hosted orders). System detail. */
  provider: string;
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
  method: string; provider?: string | null;
  offer_id?: string | null; duration_days?: number | null;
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
    total: row.total, ...normalizeStoredMethodProvider(row.method, row.provider),
    status: row.status ?? "pending",
    proof: row.proof_url ? { url: row.proof_url, submittedAt: row.claimed_at ?? null } : null,
    paidAt: row.paid_at ?? null,
    expiresAt: row.expires_at ?? null,
    createdAt: row.created_at ?? null,
  };
}

/** Seller handler result: onPaid may return ONE declarative outcome
 *  line (e.g. "VIP is active now") that payment loads into its own
 *  receipt email — seller supplies the sentence, payment sends. */
export type ConfirmationHandler = (order: ConfirmedOrder, actor: string) =>
  Promise<void | string | { outcomeLine?: string }>;
const handlers = new Map<string, ConfirmationHandler>();
const refundHandlers = new Map<string, ConfirmationHandler>();
const rejectHandlers = new Map<string, ConfirmationHandler>();
const proofSubmittedHandlers = new Map<string, ConfirmationHandler>();
const alertEmailResolvers = new Map<string, () => Promise<string[]>>();
const alertPathResolvers = new Map<string, () => string | null>();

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
  /** Proof landed — seller builds ONLY its bell/inbox notice.
   *  The proof-alert EMAIL is payment's, always sent by payment;
   *  this handler never sends money email. Best-effort: failure
   *  never undoes the stored proof or the alert email. */
  onProofSubmitted?: ConfirmationHandler;
  /** Fallback cashier-alert recipients when alertEmails setting is
   *  empty (owner/staff who can mark paid). Seller answers, payment
   *  stays product-agnostic. */
  resolveAlertEmails?: () => Promise<string[]>;
  /** Seller desk path for alert CTA (never the buyer /pay page). */
  resolveAlertPath?: () => string | null;
  /** Seller-declared true owner id (explicit, never role-derived).
   *  Payment stays product-agnostic: it asks, the seller answers. */
  resolveOwnerId?: () => Promise<string | null>;
}
const ownerResolvers = new Map<string, () => Promise<string | null>>();
export async function resolvePaymentOwnerId(): Promise<string | null> {
  for (const resolve of ownerResolvers.values()) {
    const id = await resolve().catch(() => null);
    if (id) return id;
  }
  return null;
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
  if (sellerHandlers.resolveOwnerId) ownerResolvers.set(id, sellerHandlers.resolveOwnerId);
  if (sellerHandlers.onProofSubmitted) proofSubmittedHandlers.set(id, sellerHandlers.onProofSubmitted);
  if (sellerHandlers.resolveAlertEmails) alertEmailResolvers.set(id, sellerHandlers.resolveAlertEmails);
  if (sellerHandlers.resolveAlertPath) alertPathResolvers.set(id, sellerHandlers.resolveAlertPath);
}
export function hasSellerHandler(
  seller: string, kind: "onPaid" | "onRefund" | "onProofRejected",
): boolean {
  const map = kind === "onPaid" ? handlers : kind === "onRefund" ? refundHandlers : rejectHandlers;
  return map.has(seller);
}
export async function dispatchProofSubmitted(order: ConfirmedOrder, actor: string): Promise<boolean> {
  const h = proofSubmittedHandlers.get(order.sourcePlugin);
  if (!h) return false;
  await h(order, actor);
  return true;
}
export async function resolveSellerAlertEmails(seller: string): Promise<string[]> {
  const r = alertEmailResolvers.get(seller);
  return r ? (await r().catch(() => [])) : [];
}
export function resolveSellerAlertPath(seller: string): string | null {
  try { return alertPathResolvers.get(seller)?.() ?? null; } catch { return null; }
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

export type DispatchResult = { ok: true; outcomeLine?: string } | { ok: false; error: string };

/** The single fulfillment path. Never throws: a missing handler or a
 *  handler error is reported so the order can be marked
 *  fulfillment_status='failed' (the payment itself still stands). */
export async function dispatchConfirmation(order: ConfirmedOrder, actor: string): Promise<DispatchResult> {
  const handler = handlers.get(order.sourcePlugin);
  if (!handler)
    return { ok: false, error: `No confirmation handler registered for source plugin "${order.sourcePlugin}".` };
  try {
    const out = await handler(order, actor);
    const outcomeLine = typeof out === "string" ? out
      : out && typeof out === "object" ? out.outcomeLine : undefined;
    return { ok: true, outcomeLine: outcomeLine?.trim().slice(0, 300) || undefined };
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

/** Buyer-safe order view: no seller metadata, no mutation internals,
 *  no confirmation-provider/gateway identity — the buyer sees the
 *  method (bank-transfer), never who confirms it behind the scenes.
 *  Legacy method ids read back normalized. */
export function publicOrderView<T extends object>(order: T) {
  const { metadata: _m, mutation_id: _mut, dedupe_key: _d,
    guest_token_hash: _g, guest_token: _gt, provider: _p, ...rest } = order as any;
  if (typeof rest.method === "string")
    rest.method = normalizeStoredMethodProvider(rest.method).method;
  return rest;
}
