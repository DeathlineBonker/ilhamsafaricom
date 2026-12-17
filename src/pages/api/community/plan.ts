// Community product door: plan actions the community plugin owns —
// create an order for a tier (payment then owns method selection at
// /pay/<id>), trial, scheduled downgrade, cancel pending. Payment
// actions on an existing order live at /api/payment.
import type { APIRoute } from "astro";
import { viewerUser } from "../../../lib/identity";
import { COMMUNITY_ID } from "../../../../plugins/community/src/constants";
import { claimOwnerIfUnset, joinCommunity, membershipGate, syncMemberProfile } from "../../../../plugins/community/src/store";
import { TIER_SLOTS, safeErrorMessage, type TierSlot } from "../../../../plugins/community/src/rules";
import { createCommunityOrder } from "../../../../plugins/community/src/payment-adapter";
import { checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../../lib/ratelimit";

export const prerender = false;
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

export const POST: APIRoute = async ({ locals, request }) => {
  const user = viewerUser(locals);
  if (!user) return json({ error: "Sign in first" }, 401);
  if (request.headers.get("X-EmDash-Request") !== "1")
    return json({ error: "Missing required header" }, 403);
  let body: { action?: string; tier?: string; offer_id?: string; downgrade_mode?: string };
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const gate = await membershipGate(COMMUNITY_ID, user.id);
  await Promise.all([syncMemberProfile(COMMUNITY_ID, user, gate), claimOwnerIfUnset(COMMUNITY_ID, user, gate)]);
  await joinCommunity(COMMUNITY_ID, user, {}, gate);
  try {
    if (body.action === "create-order") {
      const rl = await checkRateLimits(await getEnv(), "createOrder", { userId: user.id, ip: clientIp(request) });
      if (!rl.success) return tooManyRequests(rl.retryAfter);
      if (!(TIER_SLOTS as readonly string[]).includes(body.tier ?? ""))
        return json({ error: "Unknown plan" }, 400);
      // No method here: community sells the product, payment's page
      // (/pay/<id>) is where the buyer chooses how to pay.
      const order = await createCommunityOrder(user, body.tier as TierSlot, undefined, body.offer_id,
        { downgrade_mode: body.downgrade_mode === "immediate" ? "immediate" : "scheduled" });
      return json({ order, pay_url: order.payUrl });
    }
    if (body.action === "schedule-downgrade") {
      const { scheduleDowngrade } = await import("../../../../plugins/community/src/tiers");
      const plan = await scheduleDowngrade(user.id, "standard", user.id,
        body.downgrade_mode === "immediate" ? "immediate" : "scheduled");
      return json({ ok: true, plan });
    }
    if (body.action === "cancel-pending") {
      const { cancelPendingPlan } = await import("../../../../plugins/community/src/tiers");
      const plan = await cancelPendingPlan(user.id, user.id);
      return json({ ok: true, plan });
    }
    if (body.action === "start-trial") {
      const { claimTrial, trialSettings } = await import("../../../../plugins/community/src/tiers");
      const cfg = await trialSettings();
      const expiry = await claimTrial(user.id);
      return json({ ok: true, tier: cfg.tier, tier_expires_at: expiry });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    const message = safeErrorMessage(e, "Could not complete that. Try again shortly.");
    return json({ error: message }, message.startsWith("Could not complete") ? 500 : 400);
  }
};
