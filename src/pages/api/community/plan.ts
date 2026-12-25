// Community product door: plan actions the community plugin owns —
// create an order for a tier (payment then owns method selection at
// /pay/<id>), scheduled downgrade, cancel pending. Payment
// actions on an existing order live at /api/payment.
import type { APIRoute } from "astro";
import { viewerUser } from "../../../lib/identity";
import { COMMUNITY_ID } from "../../../../plugins/community/src/constants";
import { claimOwnerIfUnset, joinCommunity, membershipGate, syncMemberProfile } from "../../../../plugins/community/src/store";
import { TIER_SLOTS, safeErrorMessage, type TierSlot } from "../../../../plugins/community/src/rules";
import { createCommunityOrder } from "../../../../plugins/community/src/payment-adapter";
import { checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../../lib/ratelimit";
import { apiFail, apiOk, csrfGuard } from "../../../lib/api";
import { attributionFromCookies, recordRegistration } from "../../../../plugins/analytics/src/public";

export const prerender = false;
const json = (data: unknown, status = 200) => apiOk(data, status);
const fail = (message: string, status: number) => apiFail(message, status);

// Stage 2 §3.3 error jujur (LT-12): order failures the buyer can act
// on reach the screen with their human cause — bank not set up /
// disabled, price not set, plan not sold, email missing, method not
// available. This allowlist is the structured boundary: anything not
// on it (and not already allowlisted by safeErrorMessage) stays
// generic on screen but is logged server-side with order context,
// never swallowed.
const BUYER_ORDER_ERRORS = new Set([
  "Bank account is not configured yet. Contact the admin before paying.",
  "Bank transfer is currently disabled. Contact the admin before paying.",
  "That payment method is not available yet. Pick another method.",
  "Online payment price is not set for this plan yet. Contact the admin.",
  "Product price is not set yet. Contact the admin.",
  "That plan is not available.",
  "Standard is free — no payment needed.",
  "You already have lifetime access to this plan.",
  "Add an email address to your account before buying a plan — payment instructions are sent there.",
  "Buyer email is required — the receipt and payment link are sent there.",
  "Could not allocate a unique payment amount. Try again shortly.",
  "That downgrade is already scheduled. Cancel it on Plans first if you want to change it.",
  "Your membership is not active.",
]);
export function buyerOrderError(e: unknown): string | null {
  if (e instanceof Error && BUYER_ORDER_ERRORS.has(e.message)) return e.message;
  const safe = safeErrorMessage(e, "");
  return safe || null;
}

export const POST: APIRoute = async ({ locals, request }) => {
  const user = viewerUser(locals);
  if (!user) return fail("Sign in first", 401);
  const denied = csrfGuard(request);
  if (denied) return denied;
  let body: { action?: string; tier?: string; offer_id?: string; downgrade_mode?: string };
  try { body = await request.json(); } catch { return fail("Invalid JSON", 400); }
  const gate = await membershipGate(COMMUNITY_ID, user.id);
  await Promise.all([syncMemberProfile(COMMUNITY_ID, user, gate), claimOwnerIfUnset(COMMUNITY_ID, user, gate)]);
  const postStatus = await joinCommunity(COMMUNITY_ID, user, {}, gate);
  const attribution = attributionFromCookies(request.headers.get("cookie"));
  if (!gate.status && postStatus === "active")
    await recordRegistration({
      membershipId: `${COMMUNITY_ID}:${user.id}`, email: user.email ?? undefined,
      userId: user.id, attribution,
      consent: (attribution as any)?.consent ?? undefined,
      hostname: new URL(request.url).hostname,
    }).catch(() => {});
  // Stage 5: attribute BEFORE any order is created in this request,
  // so a friend who signs in (intent expired), lands on Plans and
  // pays is still the sharer's pending referral when fulfillment
  // rewards it. Only when this request created the membership;
  // joining/order creation alone pays no reward.
  if ((locals as { referralCode?: string }).referralCode) {
    const { recordReferralOnAutoJoin } = await import(
      "../../../../plugins/community/src/referral");
    await recordReferralOnAutoJoin({
      code: (locals as { referralCode?: string }).referralCode,
      userId: user.id, preStatus: gate.status, postStatus,
    }).catch(() => false);
  }
  try {
    if (body.action === "create-order") {
      const rl = await checkRateLimits(await getEnv(), "createOrder", { userId: user.id, ip: clientIp(request) });
      if (!rl.success) return tooManyRequests(rl.retryAfter);
      if (!(TIER_SLOTS as readonly string[]).includes(body.tier ?? ""))
        return fail("Unknown plan", 400);
      // No method here: community sells the product, payment's page
      // (/pay/<id>) is where the buyer chooses how to pay.
      const order = await createCommunityOrder(user, body.tier as TierSlot, undefined, body.offer_id,
        { downgrade_mode: body.downgrade_mode === "immediate" ? "immediate" : "scheduled",
          attribution: attribution as never });
      // Buyer redirect is the RELATIVE pay path (Stage 2 §3.3);
      // pay_url carries the same relative path for existing clients
      // (location.href) — the absolute, siteOrigin-derived URL is
      // for cashier email only and never reaches the buyer here.
      return json({ order, pay_path: order.payPath, pay_url: order.payPath });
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
    return fail("Unknown action", 400);
  } catch (e) {
    const known = buyerOrderError(e);
    if (known) return fail(known, 400);
    console.error("[plan] action failed", JSON.stringify({
      action: body.action ?? null, tier: body.tier ?? null,
      offer_id: body.offer_id ?? null, user_id: user.id,
      error: e instanceof Error ? e.message : String(e),
    }));
    return fail("Could not complete that. Try again shortly.", 500);
  }
};
