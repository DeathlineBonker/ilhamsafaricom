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
import { canRoleNumber } from "../../../plugins/community/src/capability";

export const prerender = false;

const adapt: APIRoute = async ({ locals, request }) => {
  // Stage 2: one canonical viewer; no synthetic isOwner object
  // (owner identity is answered by the seller seam, Tahap 2).
  const user = viewerUser(locals as never);
  return handlePaymentRequest(request, {
    user: user
      ? { id: user.id, role: user.role, name: user.name, email: user.email,
          isAdmin: canRoleNumber(user.role, "member.exportPii"),
          canMarkPaid: canRoleNumber(user.role, "payment.markPaid") }
      : null,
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
