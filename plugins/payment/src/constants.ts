// Payment plugin: provider connection + verification only. Product, price and
// benefits live in the selling plugin (community tiers). One buyer
// method, bank transfer (exact total + unique code), confirmed manually
// via proof or automatically via Moota mutation matching. Kontrak H:
// the Manage Payment tab is the only cashier desk and the only settings
// path — this plugin registers no EmDash admin page. Dormant gateway
// settings (Henry 2026-12-18: kept, not deleted) stay stored below for
// their future GW stages; nothing live reads them (orders.ts loads them
// only inside the dormant registry boundary) and buyers never see them.
import { siteConfig } from "../../../site.config";

export const PLUGIN_ID = "payment";
export const PLUGIN_VERSION = "0.1.0";
// No admin pages: Manage Payment tab is the one desk (Kontrak H §3c).
// Documented Moota API: OAuth2 Bearer access token, webhook with HMAC-SHA256
// `Signature` header (documenter.getpostman.com/view/8956026/SVn3sFH9).
// Base is admin-configurable because Moota versions its API host paths.
export const MOOTA_DEFAULT_BASE = "https://app.moota.co/api/v2";
export const LIVE_SETTINGS_SCHEMA = {
  apiToken: {
    type: "secret" as const,
    label: "Moota access token",
    description: "OAuth2 access token from your Moota application. Stored encrypted, never shown again.",
  },
  webhookSecret: {
    type: "secret" as const,
    label: "Moota webhook secret",
    description: "Secret used to verify the HMAC-SHA256 Signature header on Moota mutation webhooks.",
  },
  apiBase: {
    type: "string" as const,
    label: "Moota API base URL",
    description: "Leave the default unless Moota moves its API.",
    placeholder: MOOTA_DEFAULT_BASE,
    default: MOOTA_DEFAULT_BASE,
  },
  bankName: { type: "string" as const, label: "Bank name", placeholder: "BCA" },
  bankAccountNumber: { type: "string" as const, label: "Bank account number", placeholder: "1234567890" },
  bankAccountName: { type: "string" as const, label: "Account holder name", placeholder: siteConfig.legalName },
  disabledMethods: { type: "string" as const, label: "Disabled payment methods (comma ids)", placeholder: "bank-transfer" },
  methodOrder: { type: "string" as const, label: "Payment method order (comma ids)", placeholder: "bank-transfer" },
  alertEmails: {
    type: "string" as const,
    label: "Cashier alert emails (comma separated)",
    description: "Payment team addresses that receive proof-submitted and fulfillment-failed alerts. Buyer cashier email goes to the buyer automatically.",
    placeholder: "owner@example.com, team@example.com",
  },
  siteOrigin: {
    type: "string" as const,
    label: "Site origin for payment email links",
    description: `e.g. https://${siteConfig.domain} — used to build absolute /pay links (with guest token) in cashier email.`,
    placeholder: "https://example.com",
  },
};
// Dormant gateway settings: stored for GW stages, never shown in any
// desk and never read by live paths (see dormantGatewaySettings).
export const DORMANT_GATEWAY_SETTINGS_SCHEMA = {
  xenditSecretKey: {
    type: "secret" as const,
    label: "Xendit secret key",
    description: "From Xendit Dashboard > Settings > Developers > API Keys (test or live). Stored encrypted, never shown again.",
  },
  xenditWebhookToken: {
    type: "secret" as const,
    label: "Xendit webhook verification token",
    description: "From Xendit Dashboard > Settings > Developers > Webhooks. Verifies x-callback-token on invoice callbacks.",
  },
  mayarApiKey: {
    type: "secret" as const,
    label: "Mayar API key",
    description: "Read & Write key from web.mayar.id/api-keys (sandbox: web.mayar.io). Stored encrypted, never shown again.",
  },
  mayarWebhookToken: {
    type: "secret" as const,
    label: "Mayar webhook token",
    description: "Long random token you invent; Mayar does not sign webhooks, so it rides in the webhook URL (?provider=mayar&token=…).",
  },
  stripeSecretKey: {
    type: "secret" as const,
    label: "Stripe secret key",
    description: "From Stripe Dashboard > Developers > API keys (sk_test_… or sk_live_…). Stored encrypted, never shown again.",
  },
  stripeWebhookSecret: {
    type: "secret" as const,
    label: "Stripe webhook signing secret",
    description: "From Stripe Dashboard > Developers > Webhooks (whsec_…). Verifies Stripe-Signature on checkout.session.completed.",
  },
  singapayClientId: { type: "string" as const, label: "SingaPay Client ID", placeholder: "From Developer Tools > Credentials" },
  singapayApiKey: {
    type: "secret" as const,
    label: "SingaPay API key",
    description: "X-PARTNER-ID from Developer Tools > Credentials. Stored encrypted, never shown again.",
  },
  singapayClientSecret: {
    type: "secret" as const,
    label: "SingaPay Client Secret",
    description: "HMAC key for access token + webhook signatures. Not the HMAC Validation Key. Stored encrypted.",
  },
  singapayAccountId: { type: "string" as const, label: "SingaPay account ID (ULID)", placeholder: "Account that receives payment-link payments" },
  singapayApiBase: {
    type: "string" as const,
    label: "SingaPay API base URL",
    description: "Production https://payment-b2b.singapay.id — sandbox https://sandbox-payment-b2b.singapay.id (credentials must match environment).",
    placeholder: "https://payment-b2b.singapay.id",
    default: "https://payment-b2b.singapay.id",
  },
  mayarApiBase: {
    type: "string" as const,
    label: "Mayar API base URL",
    description: "Production https://api.mayar.id/hl/v2 — sandbox https://api.mayar.io/hl/v2 (key must match environment).",
    placeholder: "https://api.mayar.id/hl/v2",
    default: "https://api.mayar.id/hl/v2",
  },
};
// Combined schema only so writeCashierSettings can tell secret fields
// apart for encrypted storage; it is not an admin settings form.
export const SETTINGS_SCHEMA = {
  ...LIVE_SETTINGS_SCHEMA,
  ...DORMANT_GATEWAY_SETTINGS_SCHEMA,
};
// Live keys are the only ones live paths load; dormant keys load only
// inside the dormant registry boundary (orders.ts).
export const LIVE_SETTINGS_KEYS = {
  apiToken: "apiToken",
  webhookSecret: "webhookSecret",
  apiBase: "apiBase",
  bankName: "bankName",
  bankAccountNumber: "bankAccountNumber",
  bankAccountName: "bankAccountName",
  disabledMethods: "disabledMethods",
  methodOrder: "methodOrder",
  alertEmails: "alertEmails",
  siteOrigin: "siteOrigin",
} as const;
export const DORMANT_GATEWAY_SETTINGS_KEYS = {
  xenditSecretKey: "xenditSecretKey",
  xenditWebhookToken: "xenditWebhookToken",
  mayarApiKey: "mayarApiKey",
  mayarWebhookToken: "mayarWebhookToken",
  mayarApiBase: "mayarApiBase",
  stripeSecretKey: "stripeSecretKey",
  stripeWebhookSecret: "stripeWebhookSecret",
  singapayClientId: "singapayClientId",
  singapayApiKey: "singapayApiKey",
  singapayClientSecret: "singapayClientSecret",
  singapayAccountId: "singapayAccountId",
  singapayApiBase: "singapayApiBase",
} as const;
export const SETTINGS_KEYS = {
  ...LIVE_SETTINGS_KEYS,
  ...DORMANT_GATEWAY_SETTINGS_KEYS,
} as const;
export const ORDER_EXPIRY_HOURS = 24;
// P1-7: a transfer landing within this window after expiry still pays
// the expired order automatically; after that, admin recovery (mark
// paid on the expired order in Payment admin) is the path.
export const LATE_PAYMENT_GRACE_HOURS = 72;

// Fulfillment queue: retry with backoff, then park + alert (never silent).
export const FULFILLMENT_MAX_ATTEMPTS = 8;
export const FULFILLMENT_CLAIM_STALE_MINUTES = 5;
// Expiry warning window before expires_at (cashier email, deduped).
export const EXPIRY_WARNING_HOURS = 6;
