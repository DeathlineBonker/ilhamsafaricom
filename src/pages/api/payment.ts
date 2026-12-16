// Payment plugin door ONLY: provider webhooks (URL registered with
// providers — never move) + buyer actions on an existing order
// (select-method, submit-proof, check-order). Selling-plugin actions
// (create order for a product, trial, downgrade) live at the seller's
// own door, e.g. /api/community/plan.
// Webhook: no session, verified by HMAC-SHA256 Signature header (Moota docs).
import { isAdminRole } from "../../../plugins/community/src/constants";
import type { APIRoute } from "astro";
import {
  applyMayarWebhook, applyMutations, applySingaPayWebhook, applyStripeEvent, applyXenditCallback, checkPayments, getOrder, paymentSettings, selectOrderMethod, submitPaymentProof,
} from "../../../plugins/payment/src/orders";
// Community adapter: importing it registers the fulfillment handler in
// this isolate (webhooks confirm here), and order creation goes through
// it so payment stays product-agnostic (A1/A2).
import { registerCommunityPaymentHandler } from "../../../plugins/community/src/payment-adapter";
registerCommunityPaymentHandler();
import { verifyCallbackToken } from "../../../plugins/payment/src/providers/xendit";
import { verifyStripeSignature } from "../../../plugins/payment/src/providers/stripe";
import { verifySingaPayWebhook } from "../../../plugins/payment/src/providers/singapay";
import { parseMutations, verifyWebhookSignature } from "../../../plugins/payment/src/moota";
import { isPaymentMethodId, publicOrderView, safePaymentError } from "../../../plugins/payment/src/api";
import { checkRateLimit, checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../lib/ratelimit";

export const prerender = false;
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

const MAX_BODY_BYTES = 256 * 1024;

export const POST: APIRoute = async ({ locals, request }) => {
  // P0: cap body before reading it fully into memory / verifying HMAC.
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
  // Mayar webhook: Mayar does not sign payloads — secret token in URL
  // (?provider=mayar&token=…), then API re-check before granting.
  const url = new URL(request.url);
  if (url.searchParams.get("provider") === "mayar") {
    const rl = await checkRateLimit(await getEnv(), "webhook", clientIp(request));
    if (!rl.success) return tooManyRequests(rl.retryAfter);
    const settings = await paymentSettings();
    if (!verifyCallbackToken(settings.mayarWebhookToken, url.searchParams.get("token")))
      return json({ error: "Invalid webhook token" }, 401);
    let payload: any;
    try { payload = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
    try {
      const paid = await applyMayarWebhook(payload);
      return json({ ok: true, paid });
    } catch { return json({ error: "Payment processing failed" }, 500); }
  }
  // SingaPay webhook: HMAC-SHA512 signature, no session/CSRF. The
  // registered transaction_notif_url is /api/payment?provider=singapay
  // (exact path+query is part of the StringToSign).
  if (url.searchParams.get("provider") === "singapay") {
    const rl = await checkRateLimit(await getEnv(), "webhook", clientIp(request));
    if (!rl.success) return tooManyRequests(rl.retryAfter);
    const settings = await paymentSettings();
    const ok = await verifySingaPayWebhook(settings.singapay, raw, {
      signature: request.headers.get("x-signature"),
      timestamp: request.headers.get("x-timestamp"),
      authorization: request.headers.get("authorization"),
      partnerId: request.headers.get("x-partner-id"),
    });
    if (!ok) return json({ error: "Invalid signature" }, 401);
    let payload: any;
    try { payload = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
    try {
      const paid = await applySingaPayWebhook(payload);
      return json({ ok: true, paid });
    } catch { return json({ error: "Payment processing failed" }, 500); }
  }
  // Stripe webhook: Stripe-Signature HMAC over raw body, no session/CSRF.
  if (request.headers.get("stripe-signature")) {
    const rl = await checkRateLimit(await getEnv(), "webhook", clientIp(request));
    if (!rl.success) return tooManyRequests(rl.retryAfter);
    const settings = await paymentSettings();
    if (!(await verifyStripeSignature(settings.stripeWebhookSecret, raw, request.headers.get("stripe-signature"))))
      return json({ error: "Invalid signature" }, 401);
    let payload: any;
    try { payload = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
    try {
      const paid = await applyStripeEvent(payload);
      return json({ ok: true, paid });
    } catch { return json({ error: "Payment processing failed" }, 500); }
  }
  // Xendit webhook: x-callback-token verification, no session/CSRF.
  if (request.headers.get("x-callback-token")) {
    const rl = await checkRateLimit(await getEnv(), "webhook", clientIp(request));
    if (!rl.success) return tooManyRequests(rl.retryAfter);
    const settings = await paymentSettings();
    if (!verifyCallbackToken(settings.xenditWebhookToken, request.headers.get("x-callback-token")))
      return json({ error: "Invalid callback token" }, 401);
    let payload: any;
    try { payload = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
    try {
      const paid = await applyXenditCallback(payload);
      return json({ ok: true, paid });
    } catch { return json({ error: "Payment processing failed" }, 500); }
  }
  // Moota webhook: array of mutations + Signature header, no session/CSRF.
  if (request.headers.get("signature")) {
    const rl = await checkRateLimit(await getEnv(), "webhook", clientIp(request));
    if (!rl.success) return tooManyRequests(rl.retryAfter);
    const settings = await paymentSettings();
    if (!(await verifyWebhookSignature(settings.webhookSecret, raw, request.headers.get("signature"))))
      return json({ error: "Invalid signature" }, 401);
    let payload: unknown;
    try { payload = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
    try {
      const paid = await applyMutations(parseMutations(payload));
      return json({ ok: true, paid });
    } catch {
      // Generic to Moota (it retries); internals stay server-side.
      return json({ error: "Payment processing failed" }, 500);
    }
  }
  const user = locals.user;
  if (!user) return json({ error: "Sign in first" }, 401);
  if (request.headers.get("X-EmDash-Request") !== "1")
    return json({ error: "Missing required header" }, 403);
  let body: { action?: string; order_id?: string; method?: string; proof_url?: string };
  try { body = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
  try {
    if (body.action === "select-method" && body.order_id) {
      const rl = await checkRateLimits(await getEnv(), "checkOrder", { userId: user.id, ip: clientIp(request) });
      if (!rl.success) return tooManyRequests(rl.retryAfter);
      if (!isPaymentMethodId(body.method ?? ""))
        return json({ error: "Unknown payment method" }, 400);
      const { order, redirect } = await selectOrderMethod(
        body.order_id, user.id, body.method as any, new URL(request.url).origin, user.name ?? "");
      return json({ ok: true, order: publicOrderView(order), redirect });
    }
    if (body.action === "submit-proof" && body.order_id) {
      const rl = await checkRateLimits(await getEnv(), "checkOrder", { userId: user.id, ip: clientIp(request) });
      if (!rl.success) return tooManyRequests(rl.retryAfter);
      const order = await submitPaymentProof(body.order_id, user.id, body.proof_url ?? "");
      // Stage 3 moves this alert into payment; until then the seller
      // (community) still notifies its admins.
      const { notifyPaymentProof } = await import("../../../plugins/community/src/email");
      const { formatIdr } = await import("../../../plugins/payment/src/moota");
      await notifyPaymentProof({ orderId: order.id, buyerName: user.name || order.buyer_name || order.email,
        totalLabel: formatIdr(order.total), origin: new URL(request.url).origin,
        eventKey: order.proof_url || order.claimed_at || undefined }).catch(() => 0);
      return json({ ok: true, order: publicOrderView(order) });
    }
    if (body.action === "check-order" && body.order_id) {
      const rl = await checkRateLimits(await getEnv(), "checkOrder", { userId: user.id, ip: clientIp(request) });
      if (!rl.success) return tooManyRequests(rl.retryAfter);
      const order = await getOrder(body.order_id);
      if (!order || (order.user_id !== user.id && !isAdminRole(user.role)))
        return json({ error: "Order not found" }, 404);
      let checkError = "";
      if ((order.status === "pending" || order.status === "expired") && order.method === "moota") {
        try {
          const result = await checkPayments();
          if (!result.checked) checkError = result.message;
        } catch {
          checkError = "Payment check is temporarily unavailable. Your transfer is not lost — try again shortly, or contact the admin.";
        }
      }
      const fresh = await getOrder(body.order_id);
      return json({ order: fresh ? publicOrderView(fresh) : fresh, ...(checkError ? { check_error: checkError } : {}) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    const message = safePaymentError(e);
    return json({ error: message }, message.startsWith("Payment failed") ? 500 : 400);
  }
};
