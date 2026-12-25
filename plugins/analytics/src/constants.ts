// Analytics plugin: one owner for measurement + distribution.
// Payment owns money facts, community owns product, seo.ts owns SEO;
// this plugin owns taxonomy, consent, attribution, first-party
// rollup, provider adapters and marketing settings. Empty IDs =
// fully off: no script, no banner, no analytics cookie.
export const PLUGIN_ID = "analytics";
export const PLUGIN_VERSION = "0.1.0";
export const CONSENT_VERSION = "2026-12-25.1";
export const PRIVACY_VERSION = "2026-12-25.1";
export const CONSENT_COOKIE = "sdq_consent";
export const ATTRIBUTION_COOKIE = "sdq_attribution";
export const ZONES = ["public", "conversion", "member", "staff", "auth", "pay"] as const;
export type Zone = (typeof ZONES)[number];
/** Third-party pixels may only ever load in these zones. */
export const THIRD_PARTY_ZONES: readonly Zone[] = ["public", "conversion"];
export const SURFACES = [
  "site", "community", "classroom", "calendar", "members", "quests",
  "leaderboard", "about", "plans", "checkout", "pay", "auth",
  "manage", "search", "profile", "notifications", "contact", "legal",
] as const;
export type Surface = (typeof SURFACES)[number];
export const CONSENT_CATEGORIES = [
  "necessary", "analytics", "marketing", "personalization",
] as const;
export type ConsentCategory = (typeof CONSENT_CATEGORIES)[number];
export const PROVIDERS = ["ga4", "meta", "tiktok", "googleAds", "gtm"] as const;
export type ProviderId = (typeof PROVIDERS)[number];
/** Settings schema: public IDs + write-only secrets (encrypted at
 *  rest, never shown again), same pattern as payment. */
export const SETTINGS_SCHEMA = {
  mode: { type: "string" as const, label: "Mode (direct or gtm)" },
  ga4Id: { type: "string" as const, label: "GA4 measurement ID", placeholder: "G-XXXXXXX" },
  ga4ApiSecret: { type: "secret" as const, label: "GA4 Measurement Protocol API secret" },
  stagingGa4Id: { type: "string" as const, label: "Staging GA4 measurement ID (test property)" },
  metaDatasetId: { type: "string" as const, label: "Meta dataset / pixel ID" },
  metaToken: { type: "secret" as const, label: "Meta Conversions API token" },
  metaTestCode: { type: "string" as const, label: "Meta test event code (staging)" },
  tiktokPixelId: { type: "string" as const, label: "TikTok pixel ID" },
  tiktokToken: { type: "secret" as const, label: "TikTok Events API token" },
  tiktokTestCode: { type: "string" as const, label: "TikTok test event code (staging)" },
  googleAdsId: { type: "string" as const, label: "Google Ads conversion ID", placeholder: "AW-XXXXXXXXX" },
  googleAdsConversionLabel: { type: "string" as const, label: "Google Ads conversion label" },
  stagingGoogleAdsId: { type: "string" as const, label: "Staging Google Ads conversion ID" },
  gtmId: { type: "string" as const, label: "Google Tag Manager container ID", placeholder: "GTM-XXXXXXX" },
  searchConsoleVerification: { type: "string" as const, label: "Google Search Console verification" },
  bingVerification: { type: "string" as const, label: "Bing verification (msvalidate.01)" },
} as const;
export type AnalyticsSettingKey = keyof typeof SETTINGS_SCHEMA;
export const SECRET_KEYS = (Object.keys(SETTINGS_SCHEMA) as AnalyticsSettingKey[])
  .filter((k) => SETTINGS_SCHEMA[k].type === "secret");
export const PROVIDER_HOSTS = [
  "www.googletagmanager.com", "www.google-analytics.com",
  "region1.google-analytics.com", "graph.facebook.com",
  "business-api.tiktok.com",
];
