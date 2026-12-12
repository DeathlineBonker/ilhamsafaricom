// Member checkout door + Moota webhook. Member actions: session + CSRF header.
// Webhook: no session, verified by HMAC-SHA256 Signature header (Moota docs).
import type { APIRoute } from "astro";
import { COMMUNITY_ID } from "../../../plugins/community/src/constants";
import { ensureMember } from "../../../plugins/community/src/store";
import { TIER_SLOTS, type TierSlot } from "../../../plugins/community/src/rules";
import {
  applyMutations, checkPayments, createOrder, getOrder, paymentSettings,
} from "../../../plugins/payment/src/orders";
import { parseMutations, verifyWebhookSignature } from "../../../plugins/payment/src/moota";
import { checkRateLimit, clientIp, getEnv, tooManyRequests } from "../../../plugins/community/src/ratelimit";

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
  // Moota webhook: array of mutations + Signature header, no session/CSRF.
  if (request.headers.get("signature")) {
    const rl = await checkRateLimit(await getEnv(), "search", `webhook:${clientIp(request)}`);
    if (!rl.success) return tooManyRequests(rl.retryAfter);
    const settings = await paymentSettings();
    if (!(await verifyWebhookSignature(settings.webhookSecret, raw, request.headers.get("signature"))))
      return json({ error: "Invalid signature" }, 401);
    let payload: unknown;
    try { payload = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
    const paid = await applyMutations(parseMutations(payload));
    return json({ ok: true, paid });
  }
  const user = locals.user;
  if (!user) return json({ error: "Sign in first" }, 401);
  if (request.headers.get("X-EmDash-Request") !== "1")
    return json({ error: "Missing required header" }, 403);
  let body: { action?: string; tier?: string; order_id?: string };
  try { body = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
  await ensureMember(COMMUNITY_ID, user);
  try {
    if (body.action === "create-order") {
      if (!(TIER_SLOTS as readonly string[]).includes(body.tier ?? ""))
        return json({ error: "Unknown plan" }, 400);
      return json({ order: await createOrder(user, body.tier as TierSlot) });
    }
    if (body.action === "check-order" && body.order_id) {
      // Each check polls Moota: throttle so spam-clicks cannot amplify.
      const rl = await checkRateLimit(await getEnv(), "checkOrder", user.id);
      if (!rl.success) return tooManyRequests(rl.retryAfter);
      const order = await getOrder(body.order_id);
      if (!order || (order.user_id !== user.id && (user.role ?? 0) < 20))
        return json({ error: "Order not found" }, 404);
      if (order.status === "pending") await checkPayments().catch(() => null);
      return json({ order: await getOrder(body.order_id) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Payment failed" }, 400);
  }
};
