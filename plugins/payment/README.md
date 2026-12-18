# Payment plugin — cashier service contract

Payment is the site's cashier, the way Mailketing is its mail transport:
**a selling plugin declares a product and receives callbacks; payment
does everything that touches money.** Orders, payment methods, the
`/pay/<order>` buyer page, proof upload/storage, order emails, provider
webhooks, expiry, fulfillment retry, the admin desk and the audit log
all belong to payment. The seller owns the product, its price, who may
buy it, fulfillment (grant tier / issue ticket / activate license) and
product email (e.g. "plan active").

Import **only** the public door — `plugins/payment/src/public.ts`.
`src/index.ts` is the build-time EmDash descriptor (astro.config.mjs
only); runtime/seller code must never import it. Deep-importing `src/orders.ts`,
`src/api.ts` or `src/providers/*`, or reading the `payment_orders`
table from another plugin, is a boundary violation. Provider secrets
are never exported.

## Register once, declaratively

Call `registerSeller` once when your plugin activates — not per route,
not per request. Payment guarantees the handler is available in
whatever isolate confirms the payment, or fails loudly before money
moves. Refund/reject without a registered handler is an explicit
error, never a silent no-op.

```ts
import { registerSeller } from "../../payment/src/public";

registerSeller("my-plugin", {
  // Required. MUST be idempotent: payment retries until it succeeds
  // (including after an isolate crash), so being called twice for the
  // same order must not double-grant and must not throw.
  async onPaid(order) { /* grant the product */ },
  // Required if refunds are allowed for this seller. Revoke what
  // onPaid granted. Also idempotent.
  async onRefund(order) { /* revoke the product */ },
  // Optional. Payment still emails the buyer about the rejection.
  async onProofRejected(order) { /* product-side cleanup, if any */ },
});
```

`ConfirmedOrder` carries everything a handler needs — no casts, no
table reads: `orderId`, `seller`, the product `snapshot`, opaque
`metadata` (returned exactly as given at creation), `buyer`
(`userId?`, `email`, `name?`), `amount`, `total` (amount + unique
bank code), `method`, `paidAt`, `proof` (`{ url, submittedAt } | null`), `paidAt` and
`expiresAt`. A throwing `onPaid` never un-pays the order: fulfillment
is recorded `failed`, retried on a schedule, and alerted to the payment
admin until it succeeds or parks visibly.

## Create an order

```ts
import { createOrder } from "../../payment/src/public";

const { orderId, payUrl, status, expiresAt, guestToken } = await createOrder({
  seller: "my-plugin",              // your sourcePlugin id
  product: {
    ref: "ticket-42",               // product id in YOUR domain
    title: "Workshop ticket",
    description: "One seat, Saturday session",   // optional
    displayLines: ["1 seat", "Coffee included"], // optional, max 20
    amount: 150000,                 // integer, smallest unit of currency
    currency: "IDR",                // contract bound: IDR only today
    compareAt: 200000,              // optional strikethrough price
    discountLabel: "Early bird",    // optional
  },
  buyer: {
    userId: "user-123",             // optional; omit for guest checkout
    email: "buyer@example.com",     // REQUIRED: receipt + guest pay link
    name: "Buyer Name",             // optional
  },
  returnUrl: "/thanks?order={order_id}",  // {order_id} is substituted
  metadata: { seat: "A1" },         // optional, opaque, ≤ 8 KB JSON
  dedupeKey: "my-plugin:user-123:ticket-42", // optional; namespaced
                                    // per seller automatically. A still-
                                    // pending order with this key is
                                    // reused instead of duplicated.
  preselectMethod: "bank-transfer",   // optional; omit to let the buyer
                                    // choose on the pay page
});
// Send the buyer to payUrl (or build it with payPath(orderId)).
// Payment also emails the buyer the order + payment instructions,
// including the guest access link below.
```

Guarantees at creation: if no payment method is configured, creation
fails honestly **before** an order exists — there are no orphan orders
that cannot be paid. Validation (positive integer amount, IDR only,
valid buyer email, safe `returnUrl`, metadata size) is payment's job;
invalid input is an explicit error, never silently dropped.

The buyer-facing method is `bank-transfer` — one door, exact total
with a unique code. Behind it, confirmation is automatic via Moota
when the admin connected it, with proof upload + team mark-paid as the
always-available fallback; the buyer never chooses or sees the
confirmation provider. Legacy `manual-bank`/`moota` preselect ids are
accepted aliases for `bank-transfer`. Hosted gateways (Xendit, Mayar,
Stripe, SingaPay) are dormant until each is developed in its own
stage: not offered to buyers, not enable-able in admin.

## Read your orders

```ts
import { getSellerOrder, listSellerOrders } from "../../payment/src/public";

const one = await getSellerOrder("my-plugin", orderId);   // or null
const mine = await listSellerOrders("my-plugin", {
  buyerUserId: "user-123",   // optional (or buyerEmail)
  status: "paid",            // optional: pending|paid|expired|cancelled|refunded
  limit: 50,                 // optional
});
```

Reads are scoped to your seller id: another seller's orders are
invisible and unaffected (queries, dedupe keys and the admin filter
are all per-seller).

## Buyer page and guest checkout

Buyers pay at `/pay/<orderId>` (build links with `payPath(orderId)`,
never hand-assembled strings). Signed-in buyers authorize with their
session; **guests authorize with the order token** in the link payment
emails them: `/pay/<orderId>?t=<token>`. The token is bound to one
order, expires with the order plus its grace window, and is stored
hashed. With it, a guest can pick a method, upload proof and check
status without an account. Buyer actions go to payment's endpoint,
`POST /api/payment`, with JSON `{ action, order_id, guest_token }`
(actions: `select-method`, `submit-proof`, `check-order`); proof
upload is a multipart `POST /api/payment` with `action=upload-proof`,
`order_id`, `guest_token` (guests) and the image `file`. Sellers never
handle proof files, proof storage or proof URLs.

## Host wiring (site, once)

EmDash plugins cannot mount public pages, so the site keeps two thin
adapters and nothing else:

- `src/pages/pay/[order].astro` — passes order id, session user and
  `?t=` guest token to payment's `PayPage`.
- `src/pages/api/payment.ts` — forwards every request to
  `handlePaymentRequest(request, { user, rateLimit })`, handing payment
  the session user and the site rate limiter: provider webhooks
  (signature verification and replay guards live in payment), the buyer
  actions above, and proof serving. This URL is registered with
  providers; never move it.

No handler registration, signature logic or seller notification belongs
in either file.

## Money rules (decided, not defaults)

- **Mark paid / reject proof / cancel / retry fulfillment: team
  actions.** Operational cashier work, done by the team at scale.
- **Refund: owner-only.** Money out plus access revoked is an owner
  decision. The server enforces this; the admin UI only reflects it.
- **Refund money is manual, honestly.** Refunding records the refund,
  revokes via `onRefund` and emails the buyer — but no provider API
  returns the money automatically. The admin sends it back by hand,
  and buyer/admin copy says exactly that.
- **One order, one paid transition.** Webhook/mutation replays never
  double-fulfill.
- **Cashier email is payment's**: order created + instructions (with
  the guest link), proof received (buyer + payment-admin alert), proof
  rejected, paid receipt, refund notice, expiry warning/expired,
  cancelled. Sellers send only product email after fulfillment.
- **Audit is visible**: every money transition is append-only audited
  and shown per order in the payment admin, filterable by seller
  plugin.
- **Bounds stated plainly**: IDR only; order expiry 24 h with a 72 h
  late-transfer grace window for bank methods; one product per order
  (no cart, tax, shipping or partial refunds).

## What the seller still owns

Product, price, benefits and who may buy; the pre-payment product
confirmation page; idempotent `onPaid`/`onRefund` handlers; product
email/notifications after fulfillment. Everything else is terima
beres — if a seller finds itself writing order email, proof handling,
webhook verification or expiry sweeps, that is a payment bug, not
seller work.

> The claim "any plugin can sell through payment" is only proven by
> the second-seller end-to-end test (a dummy seller with no community
> in the path: register → order → guest pays with proof → mark paid →
> `onPaid` → refund → `onRefund`). Until that test is green, the
> honest wording is: generic core, boundary being completed.
