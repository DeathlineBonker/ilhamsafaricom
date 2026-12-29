// Browser side: consent gate first, loaders only public/conversion
// zones after consent, manual page_view deduped across ClientRouter
// swaps, CTA delegation, attribution capture after marketing
// consent, first-party surface beacon (enum only) in every zone.
import { ATTRIBUTION_COOKIE, CONSENT_COOKIE } from "./constants";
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
export function readConsent(): ClientConsent | null {
  try {
    const raw = readCookie(CONSENT_COOKIE);
    if (!raw) return null;
    const o = JSON.parse(raw);
    return { necessary: true, analytics: o.analytics === true,
      marketing: o.marketing === true, personalization: o.personalization === true };
  } catch { return null; }
}
function writeCookie(name: string, value: string, days: number) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${days * 86400}; SameSite=Lax${secure}`;
}
function deleteCookie(name: string) {
  document.cookie = `${name}=; path=/; max-age=0; SameSite=Lax`;
  document.cookie = `${name}=; path=/; domain=.${location.hostname}; max-age=0; SameSite=Lax`;
}
const VENDOR_COOKIES = ["_ga", "_gid", "_fbp", "_fbc", "_ttp", "_tt_enable_cookie"];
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

declare global { interface Window { dataLayer?: unknown[]; gtag?: (...a: unknown[]) => void; fbq?: (...a: unknown[]) => void; ttq?: any; __sdqAnalytics?: boolean } }
function loadScript(src: string) {
  if (document.querySelector(`script[src="${src}"]`)) return;
  const s = document.createElement("script");
  s.async = true; s.src = src;
  document.head.appendChild(s);
}
let lastPageView = "";
function pageView(cfg: PublicConfig, consent: ClientConsent) {
  const key = location.pathname;
  if (key === lastPageView) return;
  lastPageView = key;
  const path = key.startsWith("/pay/") ? "/pay" : key;
  if (cfg.mode === "gtm" && cfg.gtmId && consent.marketing) {
    window.dataLayer = window.dataLayer ?? [];
    window.dataLayer.push({ event: "page_view", page_path: path });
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
  // Consent Mode v2 basic: Google tags load only after a choice.
  if (cfg.mode === "gtm") {
    if (!cfg.gtmId || !consent.marketing) return;
    window.dataLayer = window.dataLayer ?? [];
    window.dataLayer.push({
      event: "consent_state",
      analytics_storage: consent.analytics ? "granted" : "denied",
      ad_storage: consent.marketing ? "granted" : "denied",
      ad_user_data: consent.marketing ? "granted" : "denied",
      ad_personalization: consent.personalization ? "granted" : "denied",
    });
    loadScript(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(cfg.gtmId)}`);
    return;
  }
  if ((cfg.ga4Id && consent.analytics) || (cfg.googleAdsId && consent.marketing)) {
    window.dataLayer = window.dataLayer ?? [];
    window.gtag = window.gtag ?? ((...a: unknown[]) => { window.dataLayer!.push(a); });
    window.gtag("consent", "default", {
      analytics_storage: consent.analytics ? "granted" : "denied",
      ad_storage: consent.marketing ? "granted" : "denied",
      ad_user_data: consent.marketing ? "granted" : "denied",
      ad_personalization: consent.personalization ? "granted" : "denied",
    });
    const tagId = cfg.ga4Id || cfg.googleAdsId;
    loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(tagId)}`);
    window.gtag("js", new Date());
    if (cfg.ga4Id && consent.analytics)
      window.gtag("config", cfg.ga4Id, { send_page_view: false });
    if (cfg.googleAdsId && consent.marketing)
      window.gtag("config", cfg.googleAdsId);
  }
  if (cfg.metaDatasetId && consent.marketing && !window.fbq) {
    const fbq: any = (...a: unknown[]) => {
      fbq.queue ? fbq.queue.push(a) : fbq.callMethod?.(...a);
    };
    fbq.queue = []; fbq.loaded = true; fbq.version = "2.0";
    window.fbq = fbq;
    loadScript("https://connect.facebook.net/en_US/fbevents.js");
    window.fbq?.("init", cfg.metaDatasetId);
  }
  if (cfg.tiktokPixelId && consent.marketing && !window.ttq) {
    const ttq: any = window.ttq = window.ttq ?? [];
    ttq.methods = ["page", "track", "identify", "instances", "debug", "on",
      "off", "once", "ready", "alias", "group", "enableCookie", "disableCookie"];
    for (const m of ttq.methods)
      ttq[m] = (...a: unknown[]) => { ttq.push([m, ...a]); };
    ttq.load = (id: string) => loadScript(
      `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=ttq`);
    ttq.load(cfg.tiktokPixelId);
  }
}

export interface MountOpts {
  zone: string; surface: string; viewerGroup?: string;
  config: PublicConfig;
}
export function initAnalytics(opts: MountOpts): void {
  const { config: cfg, zone, surface } = opts;
  const thirdPartyZone = zone === "public" || zone === "conversion";
  // First-party surface beacon: every zone, enum only, no content.
  const beacon = () => {
    const payload = JSON.stringify({
      type: "surface", surface, zone, viewerGroup: opts.viewerGroup ?? "",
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
    if (thirdPartyZone) {
      loadProviders(cfg, consent);
      pageView(cfg, consent);
      if (consent.marketing) captureAttribution();
    }
  };
  const save = (consent: ClientConsent) => {
    writeCookie(CONSENT_COOKIE, JSON.stringify(consent), 365);
    if (!consent.analytics && !consent.marketing) {
      for (const name of VENDOR_COOKIES) deleteCookie(name);
      deleteCookie(ATTRIBUTION_COOKIE);
    }
    void fetch("/api/analytics", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "consent", subject: subjectId(), choice: consent,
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
      const c = readConsent();
      if (c?.analytics && cfg.ga4Id)
        window.gtag?.("event", "select_promotion",
          { promotion_name: cta.dataset.analyticsCta });
    }
  });
}
