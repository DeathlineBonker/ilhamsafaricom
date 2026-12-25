// Consent = legal gate, not a banner decoration. Four categories,
// non-necessary default off, versioned append-only proof, revoke
// stops distribution immediately (queued rows are discarded in
// store.ts). Google Consent Mode v2 basic mapping only.
import { CONSENT_VERSION, PRIVACY_VERSION } from "./constants";

export interface ConsentChoice {
  necessary: true;
  analytics: boolean;
  marketing: boolean;
  personalization: boolean;
}
export const DENIED: ConsentChoice = {
  necessary: true, analytics: false, marketing: false, personalization: false,
};
export function normalizeConsent(input: unknown): ConsentChoice {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    necessary: true,
    analytics: o.analytics === true,
    marketing: o.marketing === true,
    personalization: o.personalization === true,
  };
}
/** Google Consent Mode v2 basic signals. */
export function consentModeSignals(c: ConsentChoice) {
  const g = (v: boolean) => (v ? "granted" : "denied");
  return {
    analytics_storage: g(c.analytics),
    ad_storage: g(c.marketing),
    ad_user_data: g(c.marketing),
    ad_personalization: g(c.personalization),
  };
}
/** Which consent category a provider needs before any load/send. */
export const PROVIDER_CONSENT: Record<string, "analytics" | "marketing"> = {
  ga4: "analytics", meta: "marketing", tiktok: "marketing",
  googleAds: "marketing", gtm: "marketing",
};
export function providerConsentGranted(
  provider: string, c: ConsentChoice | undefined | null,
): boolean {
  if (!c) return false;
  const cat = PROVIDER_CONSENT[provider];
  return cat ? c[cat] === true : false;
}
/** Banner text hash recorded with proof; changing copy changes it. */
export const CONSENT_TEXT =
  "We use cookies: necessary always; analytics, marketing and " +
  "personalization only with your permission. You can change this anytime.";
export async function consentTextHash(): Promise<string> {
  const data = new TextEncoder().encode(
    `${CONSENT_VERSION}|${PRIVACY_VERSION}|${CONSENT_TEXT}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export const consentVersions = () => ({
  consentVersion: CONSENT_VERSION, privacyVersion: PRIVACY_VERSION,
});
/** Re-ask at most every 12 months or when versions change. */
export function consentStale(
  recordedAt: string, version: string, now = Date.now(),
): boolean {
  if (version !== CONSENT_VERSION) return true;
  const t = Date.parse(recordedAt);
  return !Number.isFinite(t) || now - t > 365 * 24 * 3600_000;
}
