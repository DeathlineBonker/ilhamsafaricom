// Provider adapters: one registry, canonical event in, platform
// payload out. A new provider = one entry here + settings fields;
// core never learns provider names. Refund has no honest Meta/
// TikTok standard event, so those adapters return null for it and
// first-party net revenue stays the truth.
import { PROVIDER_EVENT_NAMES, scrubUrl, type CanonicalEvent } from "./taxonomy";
import type { AnalyticsSettings } from "./settings";

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(value.trim().toLowerCase()));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}
const epoch = (iso: string) => Math.floor(Date.parse(iso) / 1000);

export interface Adapter {
  id: string;
  /** Browser-only delivery (GTM dataLayer / Google Ads gtag): the
   *  server never queues or marks these delivered; the browser copy
   *  through trackBrowserEvent is the real send. */
  clientOnly?: boolean;
  /** Configured + allowed on this environment. */
  active(s: AnalyticsSettings, prod: boolean): boolean;
  build(event: CanonicalEvent, s: AnalyticsSettings):
    Promise<{ url: string; body: unknown; headers?: Record<string, string> } | null>;
}

export const ga4Adapter: Adapter = {
  id: "ga4",
  active: (s, prod) => prod ? !!(s.ga4Id && s.ga4ApiSecret)
    : !!(s.stagingGa4Id && s.ga4ApiSecret),
  async build(event, s) {
    const name = PROVIDER_EVENT_NAMES.ga4[event.kind];
    if (!name) return null;
    const id = s.ga4Id || s.stagingGa4Id;
    return {
      url: `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(id)}&api_secret=${encodeURIComponent(s.ga4ApiSecret)}`,
      body: {
        client_id: event.externalId ? await sha256Hex(event.externalId) : event.eventId,
        timestamp_micros: epoch(event.occurredAt) * 1_000_000,
        events: [{
          name,
          params: {
            event_id: event.eventId,
            page_location: scrubUrl(event.url ?? "/"),
            value: event.valueAmount, currency: event.currency ?? "IDR",
            transaction_id: event.orderId,
            items: event.productRef
              ? [{ item_id: event.productRef, price: event.valueAmount }] : undefined,
          },
        }],
      },
    };
  },
};

export const metaAdapter: Adapter = {
  id: "meta",
  active: (s, prod) => !!(s.metaDatasetId && s.metaToken && (prod || s.metaTestCode)),
  async build(event, s) {
    const name = PROVIDER_EVENT_NAMES.meta[event.kind];
    if (!name) return null;
    const userData: Record<string, unknown> = {};
    if (event.email) userData.em = [await sha256Hex(event.email)];
    if (event.externalId) userData.external_id = [await sha256Hex(event.externalId)];
    const attr = event.attribution as any;
    if (attr?.fbclid) userData.fbc = `fb.1.${epoch(event.occurredAt)}.${attr.fbclid}`;
    return {
      url: `https://graph.facebook.com/v21.0/${encodeURIComponent(s.metaDatasetId)}/events?access_token=${encodeURIComponent(s.metaToken)}`,
      body: {
        data: [{
          event_name: name, event_time: epoch(event.occurredAt),
          event_id: event.eventId, action_source: "website",
          event_source_url: scrubUrl(event.url ?? "/"),
          user_data: userData,
          custom_data: {
            value: event.valueAmount, currency: event.currency ?? "IDR",
            content_ids: event.productRef ? [event.productRef] : undefined,
            order_id: event.orderId,
          },
        }],
        ...(s.metaTestCode ? { test_event_code: s.metaTestCode } : {}),
      },
    };
  },
};

export const tiktokAdapter: Adapter = {
  id: "tiktok",
  active: (s, prod) => !!(s.tiktokPixelId && s.tiktokToken && (prod || s.tiktokTestCode)),
  async build(event, s) {
    const name = PROVIDER_EVENT_NAMES.tiktok[event.kind];
    if (!name) return null;
    const user: Record<string, unknown> = {};
    if (event.email) user.email = await sha256Hex(event.email);
    if (event.externalId) user.external_id = await sha256Hex(event.externalId);
    const attr = event.attribution as any;
    if (attr?.ttclid) user.ttclid = attr.ttclid;
    return {
      url: "https://business-api.tiktok.com/open_api/v1.3/event/track/",
      headers: { "Access-Token": s.tiktokToken },
      body: {
        event_source: "web", event_source_id: s.tiktokPixelId,
        ...(s.tiktokTestCode ? { test_event_code: s.tiktokTestCode } : {}),
        data: [{
          event: name, event_time: epoch(event.occurredAt),
          event_id: event.eventId,
          page: { url: scrubUrl(event.url ?? "/") },
          user,
          properties: {
            value: event.valueAmount, currency: event.currency ?? "IDR",
            content_id: event.productRef, order_id: event.orderId,
          },
        }],
      },
    };
  },
};

/** Google Ads conversion is browser gtag + enhanced conversions;
 *  there is no honest server endpoint without Ads API OAuth. The
 *  adapter only describes the browser payload shape; recordEvent
 *  never queues it and dispatch never marks it delivered. */
export const googleAdsAdapter: Adapter = {
  id: "googleAds",
  clientOnly: true,
  active: (s, prod) => prod ? !!s.googleAdsId : !!s.stagingGoogleAdsId,
  async build(event, s) {
    const name = PROVIDER_EVENT_NAMES.googleAds[event.kind];
    if (!name) return null;
    return {
      url: "client://google-ads",
      body: {
        send_to: `${s.googleAdsId || s.stagingGoogleAdsId}/${s.googleAdsConversionLabel}`,
        value: event.valueAmount, currency: event.currency ?? "IDR",
        transaction_id: event.eventId,
        user_data: event.email
          ? { sha256_email_address: await sha256Hex(event.email) } : undefined,
      },
    };
  },
};

/** GTM mode: filtered canonical dataLayer only, pushed client-side
 *  after consent state by trackBrowserEvent. The server queues
 *  nothing for GTM and claims no delivery. */
export const gtmAdapter: Adapter = {
  id: "gtm",
  clientOnly: true,
  active: (s, prod) => prod && s.mode === "gtm" && !!s.gtmId,
  async build(event) {
    return {
      url: "client://gtm",
      body: {
        event: event.kind, event_id: event.eventId,
        value: event.valueAmount, currency: event.currency ?? "IDR",
        page_path: scrubUrl(event.url ?? "/"),
      },
    };
  },
};

export const ADAPTERS: Adapter[] = [
  ga4Adapter, metaAdapter, tiktokAdapter, googleAdsAdapter, gtmAdapter,
];
export const adapterById = (id: string) => ADAPTERS.find((a) => a.id === id);

/** Providers an event should be distributed to right now. */
export function activeProviders(
  s: AnalyticsSettings, prod: boolean,
): string[] {
  if (s.mode === "gtm") return gtmAdapter.active(s, prod) ? ["gtm"] : [];
  return ADAPTERS.filter((a) => a.id !== "gtm" && a.active(s, prod))
    .map((a) => a.id);
}
