// Marketing settings: owner-filled IDs + write-only encrypted
// secrets, Direct/GTM exclusive validated here (not a UI note),
// public config carries no secret. Non-production hosts are
// isolated: third parties stay off unless test/staging IDs exist.
import {
  encryptPluginSetting, getPluginSetting, resolvePluginEncryptionKeys,
} from "emdash";
import {
  PLUGIN_ID, SECRET_KEYS, SETTINGS_SCHEMA,
  type AnalyticsSettingKey,
} from "./constants";
import { analyticsDeps, getDb } from "./store";

export interface AnalyticsSettings {
  mode: "direct" | "gtm";
  ga4Id: string; ga4ApiSecret: string; stagingGa4Id: string;
  metaDatasetId: string; metaToken: string; metaTestCode: string;
  tiktokPixelId: string; tiktokToken: string; tiktokTestCode: string;
  googleAdsId: string; googleAdsConversionLabel: string;
  stagingGoogleAdsId: string; gtmId: string;
  searchConsoleVerification: string; bingVerification: string;
}
const EMPTY: AnalyticsSettings = {
  mode: "direct", ga4Id: "", ga4ApiSecret: "", stagingGa4Id: "",
  metaDatasetId: "", metaToken: "", metaTestCode: "",
  tiktokPixelId: "", tiktokToken: "", tiktokTestCode: "",
  googleAdsId: "", googleAdsConversionLabel: "", stagingGoogleAdsId: "",
  gtmId: "", searchConsoleVerification: "", bingVerification: "",
};
let cache: { at: number; value: AnalyticsSettings } | null = null;
export const clearSettingsCache = () => { cache = null; };

export async function readSettings(): Promise<AnalyticsSettings> {
  const injected = analyticsDeps().settings;
  if (injected) return normalizeSettings(injected);
  if (cache && Date.now() - cache.at < 60_000) return cache.value;
  const keys = Object.keys(SETTINGS_SCHEMA) as AnalyticsSettingKey[];
  const values = await Promise.all(
    keys.map((k) => getPluginSetting(PLUGIN_ID, k).catch(() => null)));
  const raw: Record<string, unknown> = {};
  keys.forEach((k, i) => { raw[k] = values[i]; });
  const value = normalizeSettings(raw);
  cache = { at: Date.now(), value };
  return value;
}
export function normalizeSettings(raw: Record<string, unknown>): AnalyticsSettings {
  const s = (k: string) => typeof raw[k] === "string" ? (raw[k] as string).trim() : "";
  return {
    ...EMPTY,
    mode: s("mode") === "gtm" ? "gtm" : "direct",
    ga4Id: s("ga4Id"), ga4ApiSecret: s("ga4ApiSecret"),
    stagingGa4Id: s("stagingGa4Id"), metaDatasetId: s("metaDatasetId"),
    metaToken: s("metaToken"), metaTestCode: s("metaTestCode"),
    tiktokPixelId: s("tiktokPixelId"), tiktokToken: s("tiktokToken"),
    tiktokTestCode: s("tiktokTestCode"), googleAdsId: s("googleAdsId"),
    googleAdsConversionLabel: s("googleAdsConversionLabel"),
    stagingGoogleAdsId: s("stagingGoogleAdsId"), gtmId: s("gtmId"),
    searchConsoleVerification: s("searchConsoleVerification"),
    bingVerification: s("bingVerification"),
  };
}
const ID_PATTERNS: Partial<Record<AnalyticsSettingKey, RegExp>> = {
  ga4Id: /^G-[A-Z0-9]{4,}$/i, stagingGa4Id: /^G-[A-Z0-9]{4,}$/i,
  metaDatasetId: /^\d{5,}$/, tiktokPixelId: /^[A-Z0-9]{8,}$/i,
  googleAdsId: /^AW-\d+$/i, stagingGoogleAdsId: /^AW-\d+$/i,
  gtmId: /^GTM-[A-Z0-9]{4,}$/i,
};
export function validateSettings(
  next: AnalyticsSettings,
): string | null {
  for (const [key, pattern] of Object.entries(ID_PATTERNS)) {
    const v = (next as any)[key] as string;
    if (v && !pattern!.test(v)) return `${key} format looks wrong.`;
  }
  // Direct XOR GTM: a container plus built-in adapters double-counts
  // and can bypass consent. Enforced in settings, not a warning.
  const directActive = !!(next.ga4Id || next.metaDatasetId ||
    next.tiktokPixelId || next.googleAdsId);
  if (next.mode === "gtm" && directActive)
    return "GTM mode and direct provider IDs cannot both be active. Clear one side.";
  if (next.mode === "direct" && next.gtmId)
    return "Direct mode is active; clear the GTM container ID or switch mode to GTM.";
  return null;
}
export async function writeSettings(
  values: Partial<Record<AnalyticsSettingKey, string>>,
): Promise<AnalyticsSettings> {
  const current = await readSettings();
  const merged = normalizeSettings({ ...current, ...values });
  const error = validateSettings(merged);
  if (error) throw new Error(error);
  const db = await getDb();
  let env: Record<string, unknown> | undefined;
  try {
    env = ((await import("virtual:emdash/env")) as any).env;
  } catch { /* tests: key resolution falls back to process env */ }
  const keys = await resolvePluginEncryptionKeys(env as never);
  for (const [key, value] of Object.entries(values)) {
    if (!(key in SETTINGS_SCHEMA) || typeof value !== "string") continue;
    const encoded = SECRET_KEYS.includes(key as AnalyticsSettingKey) && value
      ? await encryptPluginSetting(PLUGIN_ID, key, value, keys)
      : value;
    await db.prepare(
      `INSERT INTO options (name, value, revision) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value,
         revision = excluded.revision`,
    ).bind(`plugin:${PLUGIN_ID}:settings:${key}`,
      JSON.stringify(encoded), crypto.randomUUID()).run();
  }
  clearSettingsCache();
  if (analyticsDeps().settings)
    Object.assign(analyticsDeps().settings!, values);
  return readSettings();
}
/** Owner view: secrets are write-only, only "set" booleans return. */
export function settingsView(s: AnalyticsSettings) {
  const { ga4ApiSecret, metaToken, tiktokToken, ...pub } = s;
  return {
    ...pub,
    secretsSet: {
      ga4ApiSecret: !!ga4ApiSecret, metaToken: !!metaToken,
      tiktokToken: !!tiktokToken,
    },
  };
}
export interface PublicConfig {
  mode: "direct" | "gtm";
  environment: "production" | "staging";
  ga4Id: string; metaDatasetId: string; tiktokPixelId: string;
  googleAdsId: string; googleAdsConversionLabel: string; gtmId: string;
  searchConsoleVerification: string; bingVerification: string;
  /** Any third-party provider actually active for this host. */
  anyProvider: boolean;
}
export function isProductionHost(hostname: string): boolean {
  return !hostname.startsWith("dev.") && hostname !== "localhost" &&
    !hostname.endsWith(".workers.dev");
}
/** Public config for a host. Staging isolation: GA4/Google Ads only
 *  via staging IDs, Meta/TikTok only with test codes, GTM off. */
export function publicConfig(
  s: AnalyticsSettings, hostname: string,
): PublicConfig {
  const prod = isProductionHost(hostname);
  const cfg: PublicConfig = {
    mode: s.mode,
    environment: prod ? "production" : "staging",
    ga4Id: prod ? s.ga4Id : s.stagingGa4Id,
    metaDatasetId: prod || s.metaTestCode ? s.metaDatasetId : "",
    tiktokPixelId: prod || s.tiktokTestCode ? s.tiktokPixelId : "",
    googleAdsId: prod ? s.googleAdsId : s.stagingGoogleAdsId,
    googleAdsConversionLabel: s.googleAdsConversionLabel,
    gtmId: prod ? s.gtmId : "",
    searchConsoleVerification: s.searchConsoleVerification,
    bingVerification: s.bingVerification,
    anyProvider: false,
  };
  cfg.anyProvider = cfg.mode === "gtm"
    ? !!cfg.gtmId
    : !!(cfg.ga4Id || cfg.metaDatasetId || cfg.tiktokPixelId || cfg.googleAdsId);
  return cfg;
}
