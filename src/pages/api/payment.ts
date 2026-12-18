// Thin site adapter for the payment plugin's request handler. The URL
// is registered with providers and linked from buyer pages — never move
// it. Everything behind it lives in plugins/payment: provider webhooks
// (Moota, Xendit, Mayar, Stripe, SingaPay — signature verification and
// replay guards included), buyer actions on an existing order
// (select-method, upload-proof, submit-proof, check-order) authorized
// by session user or guest order token (?t= link from the order email),
// and proof serving. This file only hands payment the session user and
// the site's rate limiter; no handler registration, signature logic, or
// seller notification lives here. Sellers register once via
// registerSeller from the payment public API.
import type { APIRoute } from "astro";
import { handlePaymentRequest } from "../../../plugins/payment/src/public";
import { checkRateLimit, checkRateLimits, clientIp, getEnv } from "../../lib/ratelimit";
import { viewerUser } from "../../lib/identity";
import { canRoleNumber, isOwnerPerson } from "../../../plugins/community/src/capability";
import { registerDummyShopSeller } from "../../lib/dummy-shop-seller";

export const prerender = false;

/** The ONE way isOwner reaches the payment door (Stage 2 §3.2):
 *  explicit equality of the canonical person id with the stored
 *  community.owner_user_id — the same definition Manage uses
 *  (isOwnerPerson/currentOwnerId). Never email, never role number:
 *  a linked Better-Auth-only owner passes proof/mark-paid/reject and
 *  refund; staff can mark paid but canRefund stays false. */
export function paymentUserFor(
  user: { id: string; role: number; name: string; email: string },
  ownerId: string | null | undefined,
) {
  const isOwner = isOwnerPerson(user.id, ownerId);
  return {
    id: user.id, role: user.role, name: user.name, email: user.email,
    isOwner,
    isAdmin: canRoleNumber(user.role, "member.exportPii", { isOwner }),
    canMarkPaid: canRoleNumber(user.role, "payment.markPaid", { isOwner }),
    canRefund: canRoleNumber(user.role, "payment.refund", { isOwner }),
  };
}

const adapt: APIRoute = async ({ locals, request }) => {
  // AC-18: a Moota webhook / check for a dummy-shop order must find
  // its handler in this isolate, not only in the shop page's.
  registerDummyShopSeller();
  const user = viewerUser(locals as never);
  // Owner lookup only for a signed-in viewer (webhooks/guest links
  // skip it). A lookup failure fails closed to "not owner" — buyer,
  // guest-token and role-based team access still work — and is
  // logged, never silently swallowed.
  let ownerId: string | null = null;
  if (user) {
    try {
      const { currentOwnerId } = await import(
        "../../../plugins/community/src/store");
      ownerId = await currentOwnerId();
    } catch (e) {
      console.error("[payment] owner lookup failed; treating viewer as non-owner",
        e instanceof Error ? e.message : String(e));
    }
  }
  return handlePaymentRequest(request, {
    user: user ? paymentUserFor(user, ownerId) : null,
    rateLimit: async (kind, req) => {
      const env = await getEnv();
      return kind === "webhook"
        ? checkRateLimit(env, "webhook", clientIp(req))
        : checkRateLimits(env, "checkOrder", { userId: user?.id, ip: clientIp(req) });
    },
  });
};

export const POST = adapt;
// Proof viewing (buyer owner / team / guest token), served by payment.
export const GET = adapt;
