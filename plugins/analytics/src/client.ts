// Browser side: consent gate first, loaders only public/conversion
// zones after consent, manual page_view deduped across ClientRouter
// swaps, CTA delegation, attribution capture after marketing
// consent, first-party surface beacon (enum only) in every zone.
//
// Fase 3E: GTM loads for analytics OR marketing with Google Consent
// Mode default (all denied, before gtm.js/gtag.js) + update on every
// save/revoke; revoke also revokes already-loaded Meta/TikTok and
// deletes that category's cookies, and every browser event re-reads
// the current consent cookie, so a revoked category stops at once.
// The consent cookie carries choice+version+at: a stale version or
// a choice older than 12 months re-asks. The persistent consent
// subject id exists only while analytics or marketing is granted;
// a reject-all proof uses a one-time id and stores no identifier.
import { ATTRIBUTION_COOKIE, CONSENT_COOKIE } from "./constants";
import { consentCookieValue, currentConsent } from "./consent";
// Fase 3D: consent is a modal dialog through the one dialog owner
// (focus trap, Escape/backdrop, focus return, scroll lock), never a
// hand-wired fixed section.
import {
  closeDialog, DIALOG_SHEET_CSS, openDialog,
} from "../../community/src/dialog";
import type { PublicConfig } from "./settings";

export interface ClientConsent {
  necessary: true; analytics: boolean;
  marketing: boolean; personalization: boolean;
}
const DENIED: ClientConsent = {
  necessary: true, analytics: false, marketing: false, personalization: false,
};
function readCookie(name: string): string | null {
  const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}
/** Current choice only: stale version/age reads as no choice. */
export function readConsent(): ClientConsent | null {
  return currentConsent(readCookie(CONSENT_COOKIE));
}
function writeCookie(name: string, value: string, days: number) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${days * 86400}; SameSite=Lax${secure}`;
}
function deleteCookie(name: string) {
  document.cookie = `${name}=; path=/; max-age=0; SameSite=Lax`;
  document.cookie = `${name}=; path=/; domain=.${location.hostname}; max-age=0; SameSite=Lax`;
}
const ANALYTICS_COOKIES = ["_ga", "_gid"];
const MARKETING_COOKIES = ["_fbp", "_fbc", "_ttp", "_tt_enable_cookie"];
function deleteCategoryCookies(consent: ClientConsent) {
  if (!consent.analytics) {
    for (const name of ANALYTICS_COOKIES) deleteCookie(name);
    // GA4 also sets per-property _ga_<id> cookies.
    for (const part of document.cookie.split(";")) {
      const name = part.split("=")[0]?.trim() ?? "";
      if (name.startsWith("_ga_")) deleteCookie(name);
    }
  }
  if (!consent.marketing) {
    for (const name of MARKETING_COOKIES) deleteCookie(name);
    deleteCookie(ATTRIBUTION_COOKIE);
  }
  if (!consent.analytics && !consent.marketing)
    deleteCookie("sdq_consent_id");
}
/** Persistent proof subject, only while a category is granted. */
export function subjectId(): string {
  let id = readCookie("sdq_consent_id");
  if (!id) {
    id = `anon:${crypto.randomUUID()}`;
    writeCookie("sdq_consent_id", id, 365);
  }
  return id;
}
export function captureAttribution(): Record<string, string> | null {
  const q = new URLSearchParams(location.search);
  const out: Record<string, string> = {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term",
    "utm_content", "gclid", "fbclid", "ttclid"]) {
    const v = q.get(k);
    if (v) out[k] = v.slice(0, 500);
  }
  if (!Object.keys(out).length) {
    try { return JSON.parse(readCookie(ATTRIBUTION_COOKIE) ?? "null"); }
    catch { return null; }
  }
  out.landing_path = location.pathname;
  writeCookie(ATTRIBUTION_COOKIE, JSON.stringify(out), 90);
  return out;
}
export function readAttribution(): Record<string, string> | null {
  try { return JSON.parse(readCookie(ATTRIBUTION_COOKIE) ?? "null"); }
  catch { return null; }
}

declare global { interface Window {
  dataLayer?: unknown[]; gtag?: (...a: unknown[]) => void;
  fbq?: (...a: unknown[]) => void; ttq?: any;
  __sdqConsentDefault?: boolean; __sdqConsentReady?: boolean;
  __sdqConfigured?: Record<string, boolean>;
} }
function loadScript(src: string) {
  if (document.querySelector(`script[src="${src}"]`)) return;
  const s = document.createElement("script");
  s.async = true; s.src = src;
  document.head.appendChild(s);
}
const signals = (c: ClientConsent) => ({
  analytics_storage: c.analytics ? "granted" : "denied",
  ad_storage: c.marketing ? "granted" : "denied",
  ad_user_data: c.marketing ? "granted" : "denied",
  ad_personalization: c.personalization ? "granted" : "denied",
});
/** Consent Mode: default all-denied exactly once, before any Google
 *  script; then an update with the visitor's actual choice. Runs on
 *  every save/revoke too, so a loaded container hears the revoke. */
function pushConsentMode(cfg: PublicConfig, consent: ClientConsent) {
  const googleConfigured = cfg.mode === "gtm"
    ? !!cfg.gtmId : !!(cfg.ga4Id || cfg.googleAdsId);
  if (!googleConfigured) return;
  window.dataLayer = window.dataLayer ?? [];
  if (!window.gtag) {
    window.gtag = function gtag() {
      window.dataLayer!.push(arguments);
    } as (...a: unknown[]) => void;
  }
  if (!window.__sdqConsentDefault) {
    window.__sdqConsentDefault = true;
    window.gtag("consent", "default", signals(DENIED));
  }
  window.gtag("consent", "update", signals(consent));
  window.__sdqConsentReady = true;
}
let lastPageView = "";
function pageView(cfg: PublicConfig, consent: ClientConsent) {
  const key = `${location.pathname}:${consent.analytics}:${consent.marketing}`;
  if (key === lastPageView) return;
  lastPageView = key;
  const path = location.pathname.startsWith("/pay/")
    ? "/pay" : location.pathname;
  if (cfg.mode === "gtm") {
    if (cfg.gtmId && (consent.analytics || consent.marketing)) {
      window.dataLayer = window.dataLayer ?? [];
      window.dataLayer.push({ event: "page_view", page_path: path });
    }
    return;
  }
  if (cfg.ga4Id && consent.analytics)
    window.gtag?.("event", "page_view", { page_path: path });
  if (cfg.metaDatasetId && consent.marketing)
    window.fbq?.("track", "PageView");
  if (cfg.tiktokPixelId && consent.marketing)
    window.ttq?.page?.();
}
function loadProviders(cfg: PublicConfig, consent: ClientConsent) {
  if (cfg.mode === "gtm") {
    // Container loads for analytics or marketing; Consent Mode
    // (pushed before this) decides which tags inside may fire.
    if (cfg.gtmId && (consent.analytics || consent.marketing))
      loadScript(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(cfg.gtmId)}`);
    return;
  }
  if ((cfg.ga4Id && consent.analytics) ||
      (cfg.googleAdsId && consent.marketing)) {
    const tagId = (cfg.ga4Id && consent.analytics)
      ? cfg.ga4Id : cfg.googleAdsId;
    loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(tagId)}`);
    window.__sdqConfigured = window.__sdqConfigured ?? {};
    if (!window.__sdqConfigured.js) {
      window.__sdqConfigured.js = true;
      window.gtag?.("js", new Date());
    }
    if (cfg.ga4Id && consent.analytics && !window.__sdqConfigured.ga4) {
      window.__sdqConfigured.ga4 = true;
      window.gtag?.("config", cfg.ga4Id, { send_page_view: false });
    }
    if (cfg.googleAdsId && consent.marketing &&
        !window.__sdqConfigured.ads) {
      window.__sdqConfigured.ads = true;
      window.gtag?.("config", cfg.googleAdsId);
    }
  }
  if (cfg.metaDatasetId) {
    if (consent.marketing && !window.fbq) {
      const fbq: any = (...a: unknown[]) => {
        fbq.queue ? fbq.queue.push(a) : fbq.callMethod?.(...a);
      };
      fbq.queue = []; fbq.loaded = true; fbq.version = "2.0";
      window.fbq = fbq;
      loadScript("https://connect.facebook.net/en_US/fbevents.js");
      window.fbq?.("init", cfg.metaDatasetId);
    } else if (window.fbq) {
      // Already-loaded pixel hears grant/revoke immediately.
      window.fbq("consent", consent.marketing ? "grant" : "revoke");
    }
  }
  if (cfg.tiktokPixelId) {
    if (consent.marketing && !window.ttq) {
      const ttq: any = window.ttq = [];
      ttq.methods = ["page", "track", "identify", "instances", "debug",
        "on", "off", "once", "ready", "alias", "group", "enableCookie",
        "disableCookie"];
      for (const m of ttq.methods)
        ttq[m] = (...a: unknown[]) => { ttq.push([m, ...a]); };
      ttq.load = (id: string) => loadScript(
        `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=ttq`);
      ttq.load(cfg.tiktokPixelId);
    } else if (window.ttq) {
      if (consent.marketing) window.ttq.enableCookie?.();
      else window.ttq.disableCookie?.();
    }
  }
}

// --- One browser conversion door (Fase 3E) --------------------------
// pay / checkout / contact speak only this. It re-reads consent and
// the mount config on every attempt (revoke stops a pending retry),
// fires each configured provider once per event_id, and in GTM mode
// pushes the same event_id to dataLayer so browser and server copies
// dedupe. Zones outside public/conversion never fire third-party.
export type BrowserEventKind =
  "purchase" | "begin_checkout" | "lead" | "cta_click";
export interface BrowserEvent {
  kind: BrowserEventKind; eventId: string;
  value?: number; currency?: string; promotionName?: string;
}
const BROWSER_NAMES: Record<BrowserEventKind, {
  gtm: string; gtag: string; meta?: string; tiktok?: string;
}> = {
  purchase: { gtm: "purchase", gtag: "purchase",
    meta: "Purchase", tiktok: "Purchase" },
  begin_checkout: { gtm: "begin_checkout", gtag: "begin_checkout",
    meta: "InitiateCheckout", tiktok: "InitiateCheckout" },
  lead: { gtm: "generate_lead", gtag: "generate_lead",
    meta: "Lead", tiktok: "Contact" },
  cta_click: { gtm: "select_promotion", gtag: "select_promotion" },
};
const firedBrowserEvents = new Set<string>();
export function trackBrowserEvent(
  event: BrowserEvent, attempt = 0,
): boolean {
  const mount = document.querySelector<HTMLElement>(
    "[data-analytics-mount]");
  if (!mount) return false;
  const zone = mount.dataset.zone ?? "";
  if (zone !== "public" && zone !== "conversion") return false;
  const consent = readConsent();
  if (!consent || (!consent.analytics && !consent.marketing))
    return false;
  let cfg: PublicConfig;
  try { cfg = JSON.parse(mount.dataset.config ?? "{}"); }
  catch { return false; }
  const names = BROWSER_NAMES[event.kind];
  const currency = event.currency ?? "IDR";
  let pending = false;
  const once = (provider: string, fire: () => void) => {
    const key = `${event.kind}:${event.eventId}:${provider}`;
    if (firedBrowserEvents.has(key)) return;
    firedBrowserEvents.add(key);
    fire();
  };
  if (cfg.mode === "gtm") {
    if (cfg.gtmId && (consent.analytics || consent.marketing)) {
      // Wait until init pushed Consent Mode default+update, so the
      // container never sees a conversion before consent state.
      if (!window.__sdqConsentReady) pending = true;
      else once("gtm", () => {
        window.dataLayer = window.dataLayer ?? [];
        window.dataLayer.push({
          event: names.gtm, event_id: event.eventId,
          transaction_id: event.eventId,
          value: event.value, currency,
          promotion_name: event.promotionName,
        });
      });
    }
  } else {
    if (names.meta && cfg.metaDatasetId && consent.marketing) {
      if (window.fbq) once("meta", () => window.fbq!("track",
        names.meta!, { value: event.value, currency },
        { eventID: event.eventId }));
      else pending = true;
    }
    if (names.tiktok && cfg.tiktokPixelId && consent.marketing) {
      if (window.ttq?.track) once("tiktok", () => window.ttq.track(
        names.tiktok!, { value: event.value, currency },
        { event_id: event.eventId }));
      else pending = true;
    }
    const gtagWanted = (cfg.ga4Id && consent.analytics) ||
      (cfg.googleAdsId && consent.marketing);
    if (gtagWanted) {
      if (window.gtag) once("gtag", () => window.gtag!("event",
        names.gtag, {
          transaction_id: event.eventId, event_id: event.eventId,
          value: event.value, currency,
          promotion_name: event.promotionName,
        }));
      else pending = true;
    }
  }
  if (pending && attempt < 20)
    setTimeout(() => trackBrowserEvent(event, attempt + 1), 500);
  return !pending;
}

export interface MountOpts {
  zone: string; surface: string; viewerGroup?: string;
  config: PublicConfig;
}
export function initAnalytics(opts: MountOpts): void {
  const { config: cfg, zone, surface } = opts;
  const thirdPartyZone = zone === "public" || zone === "conversion";
  // First-party surface beacon: every zone, enum only, no content.
  // The member tier group rides along only with analytics consent;
  // before any choice the count is anonymous surface use.
  const beacon = () => {
    const payload = JSON.stringify({
      type: "surface", surface, zone,
      viewerGroup: readConsent()?.analytics
        ? (opts.viewerGroup ?? "") : "",
    });
    if (navigator.sendBeacon)
      navigator.sendBeacon("/api/analytics",
        new Blob([payload], { type: "application/json" }));
    else void fetch("/api/analytics", { method: "POST", body: payload,
      headers: { "Content-Type": "application/json" }, keepalive: true }).catch(() => {});
  };
  // Initial mount and astro:page-load both fire on first load;
  // one surface_view per pathname per short window, not two.
  let lastBeacon = { key: "", at: 0 };
  const beaconOnce = () => {
    const key = `${surface}:${zone}:${location.pathname}`;
    const now = Date.now();
    if (key === lastBeacon.key && now - lastBeacon.at < 2000) return;
    lastBeacon = { key, at: now };
    beacon();
  };
  beaconOnce();
  document.addEventListener("astro:page-load", beaconOnce);

  // Cookie settings is a legal door, not a provider feature: the
  // dialog and its handler live even when every provider is off.
  // Only the automatic banner waits for an active provider.
  const banner = document.querySelector<HTMLDialogElement>(
    "[data-consent-banner]");
  const ensureSheetCss = () => {
    if (document.getElementById("cm-sheet-css")) return;
    const style = document.createElement("style");
    style.id = "cm-sheet-css";
    style.textContent = DIALOG_SHEET_CSS;
    document.head.appendChild(style);
  };
  const setOptionsOpen = (open: boolean) => {
    const options = banner?.querySelector<HTMLElement>(
      "[data-consent-options]");
    if (options) options.hidden = !open;
    banner?.querySelector("[data-consent=\"customize\"]")
      ?.setAttribute("aria-expanded", String(open));
  };
  const openConsent = (returnFocus?: HTMLElement) => {
    if (!banner) return;
    ensureSheetCss();
    openDialog(banner, returnFocus ? { returnFocus } : {});
  };
  const apply = (consent: ClientConsent) => {
    if (!thirdPartyZone) return;
    // Consent Mode default+update always precede any Google load,
    // and a revoke update reaches an already-loaded container.
    pushConsentMode(cfg, consent);
    loadProviders(cfg, consent);
    pageView(cfg, consent);
    if (consent.marketing) captureAttribution();
  };
  const save = (consent: ClientConsent) => {
    writeCookie(CONSENT_COOKIE, consentCookieValue(consent), 365);
    deleteCategoryCookies(consent);
    const granted = consent.analytics || consent.marketing;
    void fetch("/api/analytics", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "consent",
        // Reject-all stores no identifier: one-time proof subject.
        subject: granted ? subjectId() : `anon:${crypto.randomUUID()}`,
        choice: consent,
        surface, locale: document.documentElement.lang,
        attribution: consent.marketing ? captureAttribution() : null,
      }),
    }).catch(() => {});
    closeDialog(banner);
    apply(consent);
  };
  const existing = readConsent();
  if (existing) apply(existing);
  else if (cfg.anyProvider) openConsent();
  document.addEventListener("astro:page-load", () => {
    const c = readConsent();
    if (c && thirdPartyZone) pageView(cfg, c);
  });
  banner?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-consent]");
    if (!btn) return;
    const action = btn.dataset.consent;
    if (action === "accept")
      save({ necessary: true, analytics: true, marketing: true, personalization: true });
    else if (action === "reject") save({ ...DENIED });
    else if (action === "customize")
      setOptionsOpen(banner.querySelector<HTMLElement>(
        "[data-consent-options]")?.hidden !== false);
    else if (action === "save") {
      const get = (name: string) =>
        banner.querySelector<HTMLInputElement>(`[data-consent-cat="${name}"]`)?.checked === true;
      save({ necessary: true, analytics: get("analytics"),
        marketing: get("marketing"), personalization: get("personalization") });
    }
  });
  document.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>(
      "[data-cookie-settings]");
    if (el) {
      e.preventDefault();
      const c = readConsent();
      banner?.querySelectorAll<HTMLInputElement>("[data-consent-cat]")
        .forEach((box) => {
          box.checked = c?.[box.dataset.consentCat as
            "analytics" | "marketing" | "personalization"] === true;
        });
      setOptionsOpen(true);
      openConsent(el);
    }
    const cta = (e.target as HTMLElement).closest<HTMLElement>(
      "[data-analytics-cta]");
    if (cta && thirdPartyZone) {
      trackBrowserEvent({
        kind: "cta_click",
        eventId: `cta:${crypto.randomUUID()}`,
        promotionName: cta.dataset.analyticsCta,
      });
    }
  });
}
