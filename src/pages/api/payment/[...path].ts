// Canonical proof door (Stage 2 §3.1, LT-10): proofUrlForKey emits
// /api/payment/proof/<key>?order_id=<id>, so that path must exist as
// a real Astro route. It forwards to the SAME site adapter as the
// exact /api/payment door (webhooks + buyer actions) — one adapter,
// one handlePaymentRequest, one authorization (buyer owner / payment
// team incl. owner / guest token; key must be that order's own proof).
// The legacy query form (/api/payment?proof=&order_id=) keeps working
// for old links; nothing generates it any more.
export const prerender = false;
export { GET, POST } from "../payment";
