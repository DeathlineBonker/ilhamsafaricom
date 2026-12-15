// Member checkout door + Moota webhook. Member actions: session + CSRF header.
// Webhook: no session, verified by HMAC-SHA256 Signature header (Moota docs).
import type { APIRoute } from "astro";
import { COMMUNITY_ID } from "../../../plugins/community/src/constants";
import { ensureMember } from "../../../plugins/community/src/store";
import { TIER_SLOTS, safeErrorMessage, type TierSlot } from "../../../plugins/community/src/rules";
import {
  applyMayarWebhook, applyMutations, applySingaPayWebhook, applyStripeEvent, applyXenditCallback, checkPayments, getOrder, mayarPaymentForOrder, paymentSettings, singapayLinkForOrder, stripeCheckoutForOrder, submitPaymentProof, xenditInvoiceForOrder,
} from "../../../plugins/payment/src/orders";
// Community adapter: importing it registers the fulfillment handler in
// this isolate (webhooks confirm here), and order creation goes through
// it so payment stays product-agnostic (A1/A2).
import {
  communityOrderView, createCommunityOrder, registerCommunityPaymentHandler,
} from "../../../plugins/community/src/payment-adapter";
registerCommunityPaymentHandler();
import { verifyCallbackToken } from "../../../plugins/payment/src/providers/xendit";
import { verifyStripeSignature } from "../../../plugins/payment/src/providers/stripe";
import { verifySingaPayWebhook } from "../../../plugins/payment/src/providers/singapay";
import { parseMutations, verifyWebhookSignature } from "../../../plugins/payment/src/moota";
import { isPaymentMethodId } from "../../../plugins/payment/src/api";
import { checkRateLimit, checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../../plugins/community/src/ratelimit";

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
  let body: { action?: string; tier?: string; order_id?: string; method?: string; offer_id?: string; downgrade_mode?: string; proof_url?: string };
  try { body = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
  await ensureMember(COMMUNITY_ID, user);
  try {
    if (body.action === "create-order") {
      // P1-7/12: order creation is POST-only (checkout page no longer
      // creates on GET) and rate-limited in its own bucket.
      const rl = await checkRateLimits(await getEnv(), "createOrder", { userId: user.id, ip: clientIp(request) });
      if (!rl.success) return tooManyRequests(rl.retryAfter);
      if (!(TIER_SLOTS as readonly string[]).includes(body.tier ?? ""))
        return json({ error: "Unknown plan" }, 400);
      if (!isPaymentMethodId(body.method ?? "manual-bank"))
        return json({ error: "Unknown payment method" }, 400);
      const order = await createCommunityOrder(user, body.tier as TierSlot, (body.method ?? "manual-bank") as any, body.offer_id,
        { downgrade_mode: body.downgrade_mode === "immediate" ? "immediate" : "scheduled" });
      if (order.method === "xendit") {
        const redirect = await xenditInvoiceForOrder(order, new URL(request.url).origin);
        return json({ order: communityOrderView(order), redirect });
      }
      if (order.method === "stripe") {
        const redirect = await stripeCheckoutForOrder(order, new URL(request.url).origin);
        return json({ order: communityOrderView(order), redirect });
      }
      if (order.method === "singapay") {
        const redirect = await singapayLinkForOrder(order, new URL(request.url).origin, user.name ?? "");
        return json({ order: communityOrderView(order), redirect });
      }
      if (order.method === "mayar") {
        const redirect = await mayarPaymentForOrder(order, new URL(request.url).origin, user.name ?? "");
        return json({ order: communityOrderView(order), redirect });
      }
      return json({ order: communityOrderView(order) });
    }
    if (body.action === "schedule-downgrade") {
      // Free downgrade to Standard: scheduled at expiry by default,
      // immediate only when the member confirmed forfeiting paid time.
      const { scheduleDowngrade } = await import("../../../plugins/community/src/tiers");
      const plan = await scheduleDowngrade(user.id, "standard", user.id,
        body.downgrade_mode === "immediate" ? "immediate" : "scheduled");
      return json({ ok: true, plan });
    }
    if (body.action === "cancel-pending") {
      const { cancelPendingPlan } = await import("../../../plugins/community/src/tiers");
      const plan = await cancelPendingPlan(user.id, user.id);
      return json({ ok: true, plan });
    }
    if (body.action === "start-trial") {
      const { claimTrial, trialSettings } = await import("../../../plugins/community/src/tiers");
      const cfg = await trialSettings();
      const expiry = await claimTrial(user.id);
      return json({ ok: true, tier: cfg.tier, tier_expires_at: expiry });
    }
    if (body.action === "submit-proof" && body.order_id) {
      const rl = await checkRateLimits(await getEnv(), "checkOrder", { userId: user.id, ip: clientIp(request) });
      if (!rl.success) return tooManyRequests(rl.retryAfter);
      const order = await submitPaymentProof(body.order_id, user.id, body.proof_url ?? "");
      const { notifyPaymentProof } = await import("../../../plugins/community/src/email");
      const { formatIdr } = await import("../../../plugins/payment/src/moota");
      await notifyPaymentProof({ orderId: order.id, buyerName: user.name || order.buyer_name || order.email,
        totalLabel: formatIdr(order.total), origin: new URL(request.url).origin }).catch(() => 0);
      return json({ ok: true, order: communityOrderView(order) });
    }
    if (body.action === "check-order" && body.order_id) {
      // Each check polls Moota: throttle so spam-clicks cannot amplify.
      const rl = await checkRateLimits(await getEnv(), "checkOrder", { userId: user.id, ip: clientIp(request) });
      if (!rl.success) return tooManyRequests(rl.retryAfter);
      const order = await getOrder(body.order_id);
      if (!order || (order.user_id !== user.id && (user.role ?? 0) < 20))
        return json({ error: "Order not found" }, 404);
      // P1-7: pending AND expired (late transfer) orders can be checked;
      // a Moota outage is surfaced, never swallowed as "not confirmed".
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
      return json({ order: fresh ? communityOrderView(fresh) : fresh, ...(checkError ? { check_error: checkError } : {}) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    // P1-13: DB/driver internals never reach the client.
    const message = safeErrorMessage(e, "Payment failed. Try again shortly.");
    return json({ error: message }, message.startsWith("Payment failed") ? 500 : 400);
  }
};
