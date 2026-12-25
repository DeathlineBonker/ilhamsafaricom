// THE public door of the payment cashier service.
//
// A selling plugin (community today, any plugin tomorrow) only:
//   1. registerSeller("my-plugin", { onPaid, onRefund, onProofRejected })
//      once at activation;
//   2. createOrder({ seller, product, buyer, returnUrl, metadata, dedupeKey })
//      when the buyer agrees to buy;
//   3. fulfills/revokes in its idempotent handlers.
// Everything money-shaped — order, methods, /pay, proof, cashier email,
// expiry, webhook signature verification, admin, audit — is payment's.
// Sellers never deep-import orders.ts/api.ts and never read payment
// tables. Provider secrets are never exported from this door.
import {
  canRefundPaymentOrder, isPaymentTeam, normalizeMethodInput,
  parseMetadata, parseSnapshot,
  payPath as basePayPath, publicOrderView, registerSeller, safePaymentError,
  type ConfirmedOrder, type OrderMethod, type OrderStatus, type PaymentActor,
  type PaymentMethodInput, type ProductSnapshot, type SellerHandlers,
} from "./api";
import {
  adminCancelOrder, adminMarkPaid, adminRefundOrder, adminRejectProof,
  adminRetryFulfillment, applyMutations,
  checkPayments, configurePaymentCore, createOrderForProduct,
  DORMANT_GATEWAYS,
  cashierEmailOutboxStatus, drainCashierEmailQueue, getOrder, getOrderForBuyer, getSellerOrderRow,
  requeueCashierEmailOutbox,
  listOrdersPage, listSellerOrderRows, paymentDeskQueues, paymentSettings, paymentSiteOrigin,
  selectOrderMethod,
  setCashierEmailTransport, submitPaymentProof, testConnection,
  uploadProofForOrder, verifyGuestToken, writeCashierSettings,
  type BuyerAuth, type Order, type PaymentCoreDeps,
} from "./orders";
import { parseMutations, verifyWebhookSignature } from "./moota";
import {
  canServeProof, getProofMedia, proofKeyFromUrl, proofUrlForOrder,
  serveProof, PROOF_MAX_BYTES, type ProofMedia,
} from "./proof";
import type { EmailTransport } from "./email";

export { registerSeller };
export { registerPaymentFactSink } from "./facts";
export type {
  AttributionContext, PaymentFact, PaymentFactKind, ProviderEvent,
} from "./facts";
export type {
  BankProviderId, ConfirmedOrder, DormantGatewayId,
  OrderMethod, OrderStatus, PaymentActor, PaymentMethodId, PaymentMethodInput,
  ProductSnapshot, SellerHandlers,
} from "./api";
export type { BuyerAuth, Order, PaymentCoreDeps, ProofMedia, EmailTransport };
// Host/desk door only (not seller API): error sanitizer for hosts
// mounting the desk. Seller kitchen helpers are not exported.
export { safePaymentError } from "./api";
// Host wiring only: core injection + cron sweeps. Sellers never call
// these; they register + createOrder + read their own orders.
export {
  cashierEmailOutboxStatus, configurePaymentCore, drainCashierEmailQueue,
  expireOrdersSweep, requeueCashierEmailOutbox, retryFulfillmentQueue,
  setCashierEmailTransport,
} from "./orders";

/** Pay page path; appends the guest token when given. */
export function payPath(orderId: string, guestToken?: string | null): string {
  const base = basePayPath(orderId);
  return guestToken ? `${base}?t=${encodeURIComponent(guestToken)}` : base;
}

// --- Seller order view ------------------------------------------------------
export interface SellerOrderView {
  orderId: string;
  seller: string;
  productRef: string;
  product: ProductSnapshot | null;
  title: string;
  buyer: { userId: string | null; email: string; name: string };
  amount: number;
  total: number;
  currency: string;
  method: OrderMethod;
  status: OrderStatus;
  fulfillmentStatus: string;
  fulfillmentError: string | null;
  metadata: Record<string, unknown>;
  proof: { url: string; submittedAt: string | null } | null;
  returnUrl: string | null;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
}
export function sellerOrderView(order: Order): SellerOrderView {
  return {
    orderId: order.id,
    seller: order.source_plugin,
    productRef: order.product_ref,
    product: parseSnapshot(order.product_snapshot),
    title: order.product_title,
    buyer: { userId: order.user_id, email: order.email, name: order.buyer_name },
    amount: order.amount_idr,
    total: order.total,
    currency: order.currency,
    method: order.method,
    status: order.status,
    fulfillmentStatus: order.fulfillment_status,
    fulfillmentError: order.fulfillment_error,
    metadata: parseMetadata(order.metadata),
    // Served link, not the bare stored URL: proof serving requires
    // order_id (Stage 2 §3.1) — one builder, proofUrlForOrder.
    proof: order.proof_url
      ? { url: proofUrlForOrder(order.proof_url, order.id) ?? order.proof_url,
          submittedAt: order.claimed_at ?? null } : null,
    returnUrl: order.return_url,
    createdAt: order.created_at,
    expiresAt: order.expires_at,
    paidAt: order.paid_at,
  };
}

// --- createOrder --------------------------------------------------------------
export interface CreateOrderPublicInput {
  seller: string;
  product: {
    ref: string;
    title: string;
    description?: string;
    /** Neutral lines shown on /pay + email (benefits/period/details). */
    displayLines?: string[];
    amount: number;
    /** Only "IDR" today — explicit contract boundary. */
    currency?: "IDR";
    compareAt?: number;
    discountLabel?: string;
  };
  /** Email is REQUIRED: cashier receipt + guest pay link go there. */
  buyer: { userId?: string | null; email: string; name?: string | null };
  returnUrl?: string | null;
  metadata?: Record<string, unknown>;
  /** Declarative attribution context; stored by payment and
   *  forwarded on payment facts. Never smuggled via metadata. */
  attribution?: import("./facts").AttributionContext | null;
  /** Namespaced per seller automatically inside the cashier. */
  dedupeKey?: string | null;
  /** "bank-transfer" (dormant gateway ids are rejected as not
   *  available). Omit to let the buyer choose on /pay. */
  preselectMethod?: PaymentMethodInput;
}
export interface CreateOrderResult {
  orderId: string;
  /** Absolute when origin is known/configured, else path. Includes ?t=. */
  payUrl: string;
  payPath: string;
  status: OrderStatus;
  expiresAt: string;
  amount: number;
  total: number;
  method: OrderMethod;
  /** Plain guest token (also embedded in payUrl). DB stores only hash. */
  guestToken: string;
  order: SellerOrderView;
}
export async function createOrder(
  input: CreateOrderPublicInput,
  deps: { origin?: string } = {},
): Promise<CreateOrderResult> {
  const seller = input.seller?.trim();
  if (!seller) throw new Error("createOrder needs a seller id.");
  const email = (input.buyer?.email ?? "").trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error("Buyer email is required — the receipt and payment link are sent there.");
  const displayLines = input.product.displayLines ?? [];
  const order = await createOrderForProduct({
    buyer: { userId: input.buyer.userId ?? null, email, name: input.buyer.name ?? null },
    snapshot: {
      sourcePlugin: seller,
      productRef: input.product.ref,
      title: input.product.title,
      description: input.product.description,
      benefits: displayLines,
      displayLines,
      amountIdr: input.product.amount,
      currency: input.product.currency ?? "IDR",
      compareAtIdr: input.product.compareAt,
      discountLabel: input.product.discountLabel,
    },
    method: input.preselectMethod,
    returnUrl: input.returnUrl ?? null,
    metadata: input.metadata,
    attribution: input.attribution ?? null,
    dedupeKey: input.dedupeKey ?? null,
  });
  const path = payPath(order.id, order.guest_token);
  const origin = await paymentSiteOrigin(deps.origin);
  return {
    orderId: order.id,
    payUrl: `${origin}${path}`,
    payPath: path,
    status: order.status,
    expiresAt: order.expires_at,
    amount: order.amount_idr,
    total: order.total,
    method: order.method,
    guestToken: order.guest_token ?? "",
    order: sellerOrderView(order),
  };
}

/** Read one of the seller's OWN orders (other sellers' = null). */
export async function getSellerOrder(
  seller: string, orderId: string,
): Promise<SellerOrderView | null> {
  const row = await getSellerOrderRow(seller, orderId);
  return row ? sellerOrderView(row) : null;
}
export async function listSellerOrders(
  seller: string,
  opts: { buyerUserId?: string; buyerEmail?: string; status?: OrderStatus; limit?: number } = {},
): Promise<SellerOrderView[]> {
  return (await listSellerOrderRows(seller, opts)).map(sellerOrderView);
}

// --- Payment desk (Tahap 4 §3.3, Kontrak H §3c) ------------------------------
// The ONE cashier desk: community Manage Payment tab only (the EmDash
// plugin admin desk is revoked). Explicit actor on every call. Team
// (staff, admin, or owner identity) runs daily work —
// list, proof view, mark-paid, reject-proof, cancel, retry, check,
// test connection. Refund and cashier-settings edit are owner
// identity only (isOwner === true; admin role alone is not owner).
// Settings credentials are write-only: reads return secretsSet flags,
// never values.
export interface PaymentDeskActor extends PaymentActor { id: string }
export interface PaymentDeskOrderView {
  id: string; email: string; buyer_name: string; user_id: string | null;
  total: number; amount_idr: number; currency: string;
  status: OrderStatus; method: OrderMethod; provider: string;
  source_plugin: string; product_ref: string; product_title: string;
  fulfillment_status: string; fulfillment_error: string | null;
  proof_url: string | null; claimed_at: string | null;
  created_at: string; expires_at: string; paid_at: string | null;
  refunded_amount: number; dispute_status: string | null;
}
export function paymentDeskOrderView(order: Order): PaymentDeskOrderView {
  return {
    id: order.id, email: order.email, buyer_name: order.buyer_name,
    user_id: order.user_id, total: order.total,
    amount_idr: order.amount_idr, currency: order.currency,
    status: order.status, method: order.method, provider: order.provider,
    source_plugin: order.source_plugin, product_ref: order.product_ref,
    product_title: order.product_title,
    fulfillment_status: order.fulfillment_status,
    fulfillment_error: order.fulfillment_error,
    // Proof bytes stay behind handlePaymentRequest GET (team/buyer/
    // guest-token authorized there); the desk only links to it, via
    // the one canonical builder (path route + order_id).
    proof_url: proofUrlForOrder(order.proof_url, order.id),
    claimed_at: order.claimed_at ?? null,
    created_at: order.created_at, expires_at: order.expires_at,
    paid_at: order.paid_at, refunded_amount: order.refunded_amount ?? 0,
    dispute_status: order.dispute_status ?? null,
  };
}
export interface PaymentDeskPermissions {
  canMarkPaid: boolean; canRefund: boolean; isOwner: boolean;
  canEditSettings: boolean;
}
export function paymentDeskPermissions(
  actor: PaymentDeskActor,
): PaymentDeskPermissions {
  return {
    canMarkPaid: isPaymentTeam(actor),
    canRefund: canRefundPaymentOrder(actor),
    isOwner: actor.isOwner === true,
    canEditSettings: canRefundPaymentOrder(actor),
  };
}
function assertDeskTeam(actor: PaymentDeskActor): void {
  if (!isPaymentTeam(actor))
    throw new Error("Only payment team (staff or above) can manage payments/orders.");
}
function assertDeskOwner(actor: PaymentDeskActor, what: string): void {
  if (!canRefundPaymentOrder(actor))
    throw new Error(`Only the owner can ${what}.`);
}

export interface PaymentDeskQueues {
  /** Pending >24h or expired with proof: needs a human. */
  stalePending: number;
  fulfillmentFailed: number;
  proofWaiting: number;
}
export async function deskListOrders(
  actor: PaymentDeskActor,
  opts: { sourcePlugin?: string; status?: OrderStatus; search?: string;
    limit?: number; page?: number } = {},
): Promise<{ orders: PaymentDeskOrderView[]; permissions: PaymentDeskPermissions;
  sellers: string[]; queues: PaymentDeskQueues;
  total: number; page: number; pages: number; perPage: number }> {
  assertDeskTeam(actor);
  // Pagination phase 1: one honest page (25 default) + exact queue
  // counts over all orders. The old 100-order cap and counts derived
  // from the newest 200 are gone.
  const [paged, desk] = await Promise.all([
    listOrdersPage({ ...opts, limit: opts.limit ?? 25 }),
    paymentDeskQueues(),
  ]);
  return {
    orders: paged.orders.map(paymentDeskOrderView),
    permissions: paymentDeskPermissions(actor),
    sellers: desk.sellers,
    queues: desk.queues,
    total: paged.total, page: paged.page, pages: paged.pages, perPage: paged.perPage,
  };
}
/** Audit trail per order, desk team only (restored in payment's home). */
export async function deskOrderAudit(
  actor: PaymentDeskActor, orderId: string, page = 1,
) {
  assertDeskTeam(actor);
  if (!orderId) throw new Error("An order id is required.");
  const { listPaymentAudit } = await import("./orders");
  return listPaymentAudit(orderId, page);
}

export type PaymentDeskAction =
  | "mark-paid" | "reject-proof" | "cancel" | "retry-fulfillment" | "refund";
export async function deskOrderAction(
  actor: PaymentDeskActor,
  action: PaymentDeskAction,
  orderId: string,
  deps: {
    emailTransport?: EmailTransport | null;
    /** Host re-registers its seller(s) here (idempotent) so dispatch
     *  never depends on which isolate happened to activate the
     *  seller plugin first (Stage 2 §3.3). Central desk: the host
     *  ensures every seller it hosts; a seller still missing after
     *  this blocks explicitly in orders.ts before state moves. */
    ensureSeller?: () => void | Promise<void>;
    /** Partial refund input (Fase A): omit amount = full remaining. */
    refundAmount?: number;
    refundReason?: string;
  } = {},
): Promise<{ order: PaymentDeskOrderView | null; message: string }> {
  if (action === "refund") assertDeskOwner(actor, "refund orders");
  else assertDeskTeam(actor);
  if (!orderId) throw new Error("An order id is required.");
  await deps.ensureSeller?.();
  if (deps.emailTransport) setCashierEmailTransport(deps.emailTransport);
  const run = {
    "mark-paid": adminMarkPaid, "reject-proof": adminRejectProof,
    "cancel": adminCancelOrder, "retry-fulfillment": adminRetryFulfillment,
    "refund": adminRefundOrder,
  }[action];
  if (!run) throw new Error("Unknown payment desk action.");
  const order = action === "refund"
    ? await adminRefundOrder(orderId, actor.id, actor,
        { amount: deps.refundAmount, reason: deps.refundReason })
    : await run(orderId, actor.id, actor);
  // Success copy follows the final state, never the assumption:
  // a refund/cancel that did not change the order is an error.
  if (action === "refund" && !order)
    throw new Error("Refund did not change this order (it is missing).");
  if (action === "cancel" && order?.status !== "cancelled")
    throw new Error(
      `Cancel did not change this order (it is ${order?.status ?? "missing"}).`);
  // Cashier email queued by the transition drains now when the host
  // gave a transport; otherwise the payment cron drains it.
  if (deps.emailTransport)
    await drainCashierEmailQueue(deps.emailTransport).catch(() => null);
  const message = action === "mark-paid"
    ? order?.fulfillment_status === "failed"
      ? `Marked paid, but fulfillment failed: ${order.fulfillment_error ?? "unknown error"}`
      : "Marked paid and fulfilled."
    : action === "retry-fulfillment"
      ? order?.fulfillment_status === "done"
        ? "Fulfillment completed."
        : `Fulfillment still failing: ${order?.fulfillment_error ?? "unknown error"}`
      : action === "cancel" ? "Order cancelled. Buyer emailed."
      : action === "reject-proof"
        ? "Proof rejected. Buyer emailed and can upload a new proof."
        : order?.status === "refunded"
          ? "Refunded and access revoked. Manual refund: no provider refund was sent — send the money back to the buyer manually. Buyer emailed."
          : "Partial refund recorded; access stays. Manual refund: send the money back to the buyer manually. Buyer emailed.";
  return { order: order ? paymentDeskOrderView(order) : null, message };
}

export async function deskCheckPayments(actor: PaymentDeskActor) {
  assertDeskTeam(actor);
  return checkPayments();
}
export async function deskTestConnection(actor: PaymentDeskActor) {
  assertDeskTeam(actor);
  return testConnection();
}

/** Fase 9: read one order's transfer proof as an image for the
 *  desk team (human proof link and agent tool share this door;
 *  canServeProof still requires the key to be that order's own
 *  stored proof). Base64 with the same 5 MB cap as upload; the
 *  stored key/URL never leaves payment. */
export async function deskGetOrderProof(
  actor: PaymentDeskActor, orderId: string,
): Promise<{ order_id: string; content_type: string;
  byte_length: number; submitted_at: string | null;
  data_base64: string }> {
  assertDeskTeam(actor);
  if (!orderId) throw new Error("An order id is required.");
  const order = await getOrder(orderId);
  if (!order) throw new Error("Order not found.");
  const key = proofKeyFromUrl(order.proof_url);
  if (!key) throw new Error("This order has no payment proof.");
  const media = await getProofMedia();
  if (!media) throw new Error("Proof storage unavailable.");
  const served = await serveProof(media,
    { order, key, isTeam: true });
  if (!served) throw new Error("This order has no payment proof.");
  const bytes = new Uint8Array(served.body);
  if (bytes.length > PROOF_MAX_BYTES)
    throw new Error("Proof image is too large to return.");
  if (!served.contentType.startsWith("image/"))
    throw new Error("Proof is not an image.");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {
    order_id: order.id, content_type: served.contentType,
    byte_length: bytes.length,
    submitted_at: order.claimed_at ?? null,
    data_base64: btoa(binary),
  };
}

// Cashier settings: bank account + Moota + alertEmails. No site
// origin field (Batch K): email links take the environment origin door.
// Edit is owner-only (contract §6 recommendation, adopted Tahap 4:
// business decision; mark-paid stays team). Reads are owner-only too,
// so the settings section never renders for staff.
export interface CashierSettingsView {
  bankName: string; bankAccountNumber: string; bankAccountName: string;
  apiBase: string; alertEmails: string;
  bankTransferEnabled: boolean; bankConfigured: boolean;
  mootaConfigured: boolean;
  secretsSet: { apiToken: boolean; webhookSecret: boolean };
}
export interface CashierSettingsPatch {
  bankName?: string; bankAccountNumber?: string; bankAccountName?: string;
  apiBase?: string; alertEmails?: string;
  bankTransferEnabled?: boolean;
  /** Write-only: blank/omitted keeps the saved credential,
   *  null revokes it, a value replaces it (Fase 9 parity with
   *  analytics secrets; never through a confirm payload). */
  apiToken?: string | null; webhookSecret?: string | null;
}
async function cashierSettingsView(): Promise<CashierSettingsView> {
  const s = await paymentSettings();
  const disabled = s.disabledMethods.split(",").map((x) => x.trim())
    .includes("bank-transfer");
  return {
    bankName: s.bankName, bankAccountNumber: s.bankAccountNumber,
    bankAccountName: s.bankAccountName, apiBase: s.apiBase,
    alertEmails: s.alertEmails,
    bankTransferEnabled: !disabled, bankConfigured: s.bankConfigured,
    mootaConfigured: s.configured && !!s.webhookSecret,
    secretsSet: { apiToken: !!s.apiToken, webhookSecret: !!s.webhookSecret },
  };
}
export async function getCashierSettings(
  actor: PaymentDeskActor,
): Promise<CashierSettingsView> {
  assertDeskOwner(actor, "view cashier settings");
  return cashierSettingsView();
}
const SETTINGS_TEXT_LIMITS: Record<string, number> = {
  bankName: 80, bankAccountNumber: 40, bankAccountName: 120,
  apiBase: 300, alertEmails: 1000,
  apiToken: 500, webhookSecret: 500,
};
export async function updateCashierSettings(
  actor: PaymentDeskActor,
  patch: CashierSettingsPatch,
): Promise<CashierSettingsView> {
  assertDeskOwner(actor, "edit cashier settings");
  // Unknown keys are refused at the owner door, never silently
  // dropped (a typo'd secret key must not look saved).
  const known = new Set(["bankName", "bankAccountNumber",
    "bankAccountName", "apiBase", "alertEmails",
    "bankTransferEnabled", "apiToken", "webhookSecret"]);
  for (const key of Object.keys(patch ?? {}))
    if (!known.has(key))
      throw new Error(`Unknown cashier setting: ${key}.`);
  const values: Record<string, string> = {};
  for (const key of ["bankName", "bankAccountNumber", "bankAccountName",
    "apiBase", "alertEmails"] as const) {
    if (patch[key] === undefined) continue;
    const value = String(patch[key]).trim();
    if (value.length > SETTINGS_TEXT_LIMITS[key])
      throw new Error(`${key} is too long.`);
    values[key] = value;
  }
  if (values.alertEmails) {
    const emails = values.alertEmails.split(",").map((x) => x.trim()).filter(Boolean);
    if (emails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))
      throw new Error("Alert emails must be valid email addresses, comma separated.");
    values.alertEmails = emails.join(", ");
  }
  for (const key of ["apiBase"] as const) {
    if (!values[key]) continue;
    let url: URL;
    try { url = new URL(values[key]); } catch {
      throw new Error(`${key} must be a valid URL (e.g. https://example.com).`);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new Error(`${key} must start with https:// or http://.`);
    // The Moota access token is sent to apiBase as a Bearer header:
    // plain http would leak it (localhost dev excepted).
    if (key === "apiBase" && url.protocol !== "https:"
        && url.hostname !== "localhost" && url.hostname !== "127.0.0.1")
      throw new Error("apiBase must start with https:// (the Moota token is sent there).");
    values[key] = values[key].replace(/\/$/, "");
  }
  if (patch.bankTransferEnabled !== undefined)
    values.disabledMethods = patch.bankTransferEnabled ? "" : "bank-transfer";
  // Secrets are write-only: null revokes (stored empty), a
  // non-blank value replaces, blank/omitted keeps the saved one.
  for (const key of ["apiToken", "webhookSecret"] as const) {
    if (patch[key] === null) { values[key] = ""; continue; }
    const value = String(patch[key] ?? "").trim();
    if (!value) continue;
    if (value.length > SETTINGS_TEXT_LIMITS[key])
      throw new Error(`${key} is too long.`);
    values[key] = value;
  }
  await writeCashierSettings(values);
  return cashierSettingsView();
}

// --- handlePaymentRequest -----------------------------------------------------
export interface PaymentRequestDeps {
  /** Session user from the host route, if signed in. */
  user?: { id: string; role?: number | null; name?: string | null; email?: string | null; isOwner?: boolean; isAdmin?: boolean; canMarkPaid?: boolean; canRefund?: boolean } | null;
  origin?: string;
  /** Host rate limiter: return false / {success:false} to 429. */
  rateLimit?: (kind: "webhook" | "buyer", request: Request) =>
    Promise<boolean | { success: boolean; retryAfter?: number }>;
  // Core injection passthrough (tests / host wiring):
  db?: any;
  settings?: Record<string, unknown>;
  emailTransport?: EmailTransport | null;
  media?: ProofMedia | null;
  alertEmails?: string[] | string;
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
// Kontrak G: buyer-facing answers use the one envelope
// {success, data?, error?:{message}} — same shape as src/lib/api.ts,
// implemented locally because payment is a generic service and must
// not import the host site. Provider webhooks keep their shape.
const ok = (data: unknown) => json({ success: true, data });
const fail = (message: string, status: number) =>
  json({ success: false, error: { message } }, status);
// Stage 2 §3.3 error jujur: a known human cause reaches the buyer;
// an unknown error stays generic on screen but is NEVER swallowed —
// it is logged server-side with order context (no tokens/secrets).
const buyerFail = (e: unknown, context: Record<string, unknown>): Response => {
  const message = safePaymentError(e);
  if (message.startsWith("Payment failed"))
    console.error("[payment] buyer action failed", JSON.stringify({
      ...context,
      error: e instanceof Error ? e.message : String(e),
    }));
  return fail(message, message.startsWith("Payment failed") ? 500 : 400);
};
const csrfDenied = (request: Request): Response | null => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin)
    return fail("Cross-origin request refused.", 403);
  if (request.headers.get("X-EmDash-Request") !== "1")
    return fail("Missing required header", 403);
  return null;
};
const MAX_BODY_BYTES = 256 * 1024;
const MAX_PROOF_BODY_BYTES = 8 * 1024 * 1024;

/**
 * Complete payment request handler: provider webhooks (Moota live;
 * dormant gateways behind one registry, pre-GW0 orders only) +
 * buyer actions (select-method, submit-proof, upload-proof,
 * check-order) + proof serving (GET). The host route is a thin adapter:
 *   export const POST = ({locals, request}) =>
 *     handlePaymentRequest(request, { user: locals.user, rateLimit });
 * Buyer auth: session user OR guest token (body guest_token, header
 * x-guest-token, or ?t=). Buyer actions require X-EmDash-Request: 1.
 */
export async function handlePaymentRequest(
  request: Request, deps: PaymentRequestDeps = {},
): Promise<Response> {
  if (deps.db || deps.settings || deps.media !== undefined
    || deps.emailTransport !== undefined || deps.alertEmails !== undefined
    || deps.origin)
    configurePaymentCore({
      ...(deps.db ? { db: deps.db } : {}),
      ...(deps.settings ? { settings: deps.settings } : {}),
      ...(deps.media !== undefined ? { media: deps.media } : {}),
      ...(deps.emailTransport !== undefined ? { emailTransport: deps.emailTransport } : {}),
      ...(deps.alertEmails !== undefined ? { alertEmails: deps.alertEmails } : {}),
      ...(deps.origin ? { origin: deps.origin } : {}),
    });
  const url = new URL(request.url);
  const origin = deps.origin ?? url.origin;
  const limited = async (kind: "webhook" | "buyer"): Promise<Response | null> => {
    if (!deps.rateLimit) return null;
    const r = await deps.rateLimit(kind, request);
    const ok = typeof r === "boolean" ? r : r.success;
    if (ok) return null;
    const retry = typeof r === "object" ? r.retryAfter : undefined;
    return new Response(
      JSON.stringify({ success: false, error: { message: "Too many requests" } }), {
        status: 429,
        headers: { "Content-Type": "application/json", ...(retry ? { "Retry-After": String(retry) } : {}) },
      });
  };

  // Proof serving (GET): buyer owner / team (incl. owner) / guest-token
  // only, and the key must be that order's own stored proof. Canonical
  // address is the path form /api/payment/proof/<key>?order_id=<id>
  // (proofUrlForOrder, routed by src/pages/api/payment/[...path].ts);
  // the legacy ?proof=<key> query form is still accepted for old
  // links but is generated nowhere.
  if (request.method === "GET") {
    const key = proofKeyFromUrl(url.searchParams.get("proof") ?? url.pathname);
    const orderId = url.searchParams.get("order_id") ?? "";
    if (!key || !orderId) return fail("Not found", 404);
    const order = await getOrder(orderId);
    if (!order) return fail("Not found", 404);
    const guestTokenValid = await verifyGuestToken(
      order, url.searchParams.get("t") ?? request.headers.get("x-guest-token"));
    const actor: PaymentActor = {
      id: deps.user?.id ?? null, role: deps.user?.role ?? null,
      isOwner: deps.user?.isOwner, isAdmin: deps.user?.isAdmin,
      canMarkPaid: deps.user?.canMarkPaid, canRefund: deps.user?.canRefund,
    };
    if (!canServeProof({
      order, key, userId: deps.user?.id ?? null,
      isTeam: isPaymentTeam(actor), guestTokenValid,
    })) return fail("Not found", 404);
    const media = await getProofMedia();
    if (!media) return fail("Proof storage unavailable", 503);
    const served = await serveProof(media, {
      order, key, userId: deps.user?.id ?? null,
      isTeam: isPaymentTeam(actor), guestTokenValid,
    });
    if (!served) return fail("Not found", 404);
    return new Response(served.body, {
      headers: {
        "Content-Type": served.contentType,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  if (request.method !== "POST") return fail("Method not allowed", 405);

  const declared = Number(request.headers.get("content-length") ?? 0);
  const contentType = request.headers.get("content-type") ?? "";
  const isMultipart = contentType.includes("multipart/form-data");
  if (declared > (isMultipart ? MAX_PROOF_BODY_BYTES : MAX_BODY_BYTES))
    return fail("Payload too large", 413);

  // Multipart proof upload (buyer action, guest token in form field).
  if (isMultipart) {
    const rl = await limited("buyer"); if (rl) return rl;
    const denied = csrfDenied(request); if (denied) return denied;
    try {
      const form = await request.formData();
      const orderId = String(form.get("order_id") ?? "");
      const guestToken = String(form.get("guest_token") ?? "")
        || request.headers.get("x-guest-token") || url.searchParams.get("t");
      const file = form.get("proof") ?? form.get("file");
      if (!orderId || !(file instanceof File))
        return fail("Upload a proof image first.", 400);
      if (!deps.user && !guestToken) return fail("Sign in first", 401);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const order = await uploadProofForOrder(
        orderId, { userId: deps.user?.id ?? null, guestToken }, bytes, file.type);
      return ok({ order: publicOrderView(order), proof_url: order.proof_url });
    } catch (e) {
      return buyerFail(e, { action: "upload-proof" });
    }
  }

  const raw = await request.text();
  if (raw.length > MAX_PROOF_BODY_BYTES) return fail("Payload too large", 413);
  const provider = url.searchParams.get("provider");

  // --- Provider webhooks: no session/CSRF, verified here. ---
  const webhook = async (verify: () => Promise<boolean>, apply: (payload: any) => Promise<unknown>) => {
    const rl = await limited("webhook"); if (rl) return rl;
    if (!(await verify())) return json({ error: "Invalid signature" }, 401);
    let payload: any;
    try { payload = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
    try {
      // Verified-but-ignored (not ours / already handled) = 200 so
      // the provider stops retrying; transient failure throws = 500
      // so it retries. Never 200 a failure, never 500 an ignore.
      const paid = await apply(payload);
      return json({ ok: true, paid });
    } catch (e) {
      console.error("[payment] webhook processing failed",
        e instanceof Error ? e.message : String(e));
      return json({ error: "Payment processing failed" }, 500);
    }
  };
  // Dormant gateways (kept for GW stages, Henry 2026-12-18): one
  // registry dispatch, pre-GW0 hosted orders only. Buyers are never
  // offered these methods and the desk never configures/tests them.
  const dormantId = provider === "mayar" || provider === "singapay"
    ? provider
    : request.headers.get("stripe-signature") ? "stripe"
    : request.headers.get("x-callback-token") ? "xendit"
    : null;
  if (dormantId) {
    const gateway = DORMANT_GATEWAYS[dormantId];
    return webhook(
      () => gateway.verifyWebhook({ raw, headers: request.headers, url }),
      (payload) => gateway.applyWebhook(payload));
  }
  if (request.headers.get("signature")) {
    const settings = await paymentSettings();
    return webhook(
      () => verifyWebhookSignature(settings.webhookSecret, raw, request.headers.get("signature")),
      (payload) => applyMutations(parseMutations(payload)));
  }

  // --- Buyer actions: session user OR guest token + CSRF header. ---
  const denied = csrfDenied(request); if (denied) return denied;
  let body: {
    action?: string; order_id?: string; method?: string; proof_url?: string;
    guest_token?: string; proof_base64?: string; content_type?: string;
  };
  try { body = JSON.parse(raw); } catch { return fail("Invalid JSON", 400); }
  const guestToken = body.guest_token
    ?? request.headers.get("x-guest-token") ?? url.searchParams.get("t");
  if (!deps.user && !guestToken) return fail("Sign in first", 401);
  const auth: BuyerAuth = { userId: deps.user?.id ?? null, guestToken };
  try {
    const rl = await limited("buyer"); if (rl) return rl;
    if (body.action === "select-method" && body.order_id) {
      // Dormant gateway ids are not available in GW0.
      if (!normalizeMethodInput(body.method ?? ""))
        return fail("That payment method is not available yet. Pick another method.", 400);
      const { order, redirect } = await selectOrderMethod(
        body.order_id, auth.userId ?? null, body.method as PaymentMethodInput,
        origin, deps.user?.name ?? "", auth);
      return ok({ order: publicOrderView(order), redirect });
    }
    if (body.action === "submit-proof" && body.order_id) {
      const order = await submitPaymentProof(
        body.order_id, auth.userId ?? null, body.proof_url ?? "", auth);
      return ok({ order: publicOrderView(order) });
    }
    if (body.action === "upload-proof" && body.order_id) {
      if (!body.proof_base64) return fail("Upload a proof image first.", 400);
      const binary = atob(body.proof_base64);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      const order = await uploadProofForOrder(body.order_id, auth, bytes, body.content_type);
      return ok({ order: publicOrderView(order), proof_url: order.proof_url });
    }
    if (body.action === "check-order" && body.order_id) {
      const actor: PaymentActor = {
        id: deps.user?.id ?? null, role: deps.user?.role ?? null,
        isOwner: deps.user?.isOwner, isAdmin: deps.user?.isAdmin,
        canMarkPaid: deps.user?.canMarkPaid, canRefund: deps.user?.canRefund,
      };
      const order = await getOrderForBuyer(body.order_id, {
        ...auth, isTeam: isPaymentTeam(actor),
      });
      if (!order) return fail("Order not found", 404);
      let checkError = "";
      if ((order.status === "pending" || order.status === "expired")
          && order.method === "bank-transfer" && order.provider === "moota") {
        try {
          const result = await checkPayments();
          if (!result.checked) checkError = result.message;
        } catch (e) {
          console.error("[payment] check-payments failed", JSON.stringify({
            order_id: body.order_id,
            error: e instanceof Error ? e.message : String(e),
          }));
          checkError = "Payment check is temporarily unavailable. Your transfer is not lost — try again shortly, or contact the admin.";
        }
      }
      const fresh = await getOrder(body.order_id);
      return ok({
        order: fresh ? publicOrderView(fresh) : fresh,
        ...(checkError ? { check_error: checkError } : {}),
      });
    }
    return fail("Unknown action", 400);
  } catch (e) {
    return buyerFail(e, { action: body.action ?? null, order_id: body.order_id ?? null });
  }
}
