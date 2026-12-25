// Analytics public door: surfaces and host routes only talk here.
// record -> rollup (always, aggregate) + outbox per active provider
// (consent-gated at enqueue AND at send). Payment facts arrive via
// the sink; analytics never reads payment tables.
import { registerPaymentFactSink, type PaymentFact } from "../../payment/src/public";
import { normalizeConsent, providerConsentGranted, type ConsentChoice } from "./consent";
import type { Zone } from "./constants";
import { activeProviders, adapterById } from "./providers";
import {
  isProductionHost, publicConfig, readSettings, settingsView,
  writeSettings, type PublicConfig,
} from "./settings";
import {
  aggregateReport, analyticsDeps, enqueueEvent, latestConsent,
  markDelivered, markFailed, outboxHealth, pendingOutbox,
  recordConsent, rollupEvent, saveAttribution,
} from "./store";
import {
  factToEvent, isSurface, scrubUrl, thirdPartyAllowed,
  type CanonicalEvent,
} from "./taxonomy";

export type { PublicConfig };
export { aggregateReport, settingsView, writeSettings };

export async function getPublicConfig(hostname: string): Promise<PublicConfig> {
  return publicConfig(await readSettings(), hostname);
}
const environment = (hostname?: string) =>
  analyticsDeps().environment ??
  (hostname && !isProductionHost(hostname) ? "staging" : "production");

/** Record one canonical event: first-party rollup always; provider
 *  distribution only third-party zones + consent + active provider. */
export async function recordEvent(
  event: CanonicalEvent, opts: { hostname?: string; viewerGroup?: string } = {},
): Promise<{ queued: number }> {
  const env = environment(opts.hostname);
  await rollupEvent(event, env, opts.viewerGroup ?? "");
  if (!thirdPartyAllowed(event.zone)) return { queued: 0 };
  const settings = await readSettings();
  const providers = activeProviders(settings, env === "production")
    .filter((p) => providerConsentGranted(p, normalizeConsent(event.consent)));
  return { queued: await enqueueEvent(event, providers) };
}

/** Payment fact sink: money truth in, canonical event out. */
export async function handlePaymentFact(fact: PaymentFact): Promise<void> {
  const event = factToEvent(fact);
  if (event) await recordEvent(event);
}
let sinkRegistered = false;
export function registerAnalyticsFactSink(): void {
  if (sinkRegistered) return;
  sinkRegistered = true;
  registerPaymentFactSink("analytics", handlePaymentFact);
}

/** Registration only when the first active membership row is made;
 *  dedup id makes sign-in repeats harmless. Caller passes created. */
export async function recordRegistration(opts: {
  membershipId: string; email?: string; userId?: string;
  attribution?: Record<string, unknown> | null;
  consent?: ConsentChoice; hostname?: string;
}): Promise<void> {
  await recordEvent({
    eventId: `registration:${opts.membershipId}`,
    kind: "registration", occurredAt: new Date().toISOString(),
    zone: "conversion", surface: "auth", email: opts.email,
    externalId: opts.userId, attribution: opts.attribution ?? null,
    consent: opts.consent, url: "/community",
  }, { hostname: opts.hostname });
  if (opts.userId && opts.attribution)
    await saveAttribution(opts.userId, opts.attribution).catch(() => {});
}
export async function recordLead(opts: {
  eventId: string; email?: string;
  consent?: ConsentChoice; hostname?: string;
}): Promise<void> {
  await recordEvent({
    eventId: opts.eventId, kind: "lead",
    occurredAt: new Date().toISOString(), zone: "conversion",
    surface: "contact", email: opts.email, consent: opts.consent,
    url: "/contact",
  }, { hostname: opts.hostname });
}

/** Drain distribution outbox. Consent re-checked at send time via
 *  the event snapshot; a provider that went inactive parks nothing,
 *  it simply is not sent and stays queued for owner visibility. */
export async function dispatchOutbox(limit = 50): Promise<{
  checked: number; delivered: number; failed: number; skipped: number;
}> {
  const settings = await readSettings();
  const rows = await pendingOutbox(limit);
  const fetchFn = analyticsDeps().fetchFn ?? fetch;
  let delivered = 0, failed = 0, skipped = 0;
  for (const row of rows) {
    const adapter = adapterById(row.provider);
    let event: CanonicalEvent;
    try { event = JSON.parse(row.payload); } catch { skipped++; continue; }
    if (!adapter || !providerConsentGranted(
      row.provider, normalizeConsent(event.consent))) {
      // Consent withdrawn after enqueue: discard, never send.
      await markDelivered(row.event_id, row.provider);
      skipped++;
      continue;
    }
    try {
      const built = await adapter.build(event, settings);
      if (!built || built.url.startsWith("client://")) {
        await markDelivered(row.event_id, row.provider);
        delivered++;
        continue;
      }
      const res = await fetchFn(built.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(built.headers ?? {}) },
        body: JSON.stringify(built.body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await markDelivered(row.event_id, row.provider);
      delivered++;
    } catch (e) {
      await markFailed(row.event_id, row.provider, row.attempts ?? 0,
        e instanceof Error ? e.message : String(e));
      failed++;
    }
  }
  return { checked: rows.length, delivered, failed, skipped };
}

export interface CollectInput {
  type?: string; surface?: string; zone?: string; kind?: string;
  viewerGroup?: string; subject?: string; locale?: string;
  choice?: unknown; attribution?: unknown;
}
/** Collect handler logic (host route stays thin): enum allowlist,
 *  no raw IP, no content. Consent posts record proof + attribution. */
export async function handleCollect(
  input: CollectInput, hostname: string,
): Promise<{ ok: true }> {
  if (input.type === "consent") {
    const subject = String(input.subject ?? "").slice(0, 200);
    if (subject) {
      const choice = normalizeConsent(input.choice);
      await recordConsent(subject, choice, {
        surface: isSurface(input.surface) ? input.surface : "site",
        locale: input.locale,
      });
      if (choice.marketing && input.attribution &&
          typeof input.attribution === "object")
        await saveAttribution(subject, input.attribution).catch(() => {});
    }
    return { ok: true };
  }
  const surface = isSurface(input.surface) ? input.surface : "site";
  const zone = (["public", "conversion", "member", "staff", "auth", "pay"]
    .includes(input.zone ?? "") ? input.zone : "public") as Zone;
  const kind = input.kind === "search" ? "search" : "surface_view";
  await recordEvent({
    eventId: `surface:${surface}:${zone}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    kind, occurredAt: new Date().toISOString(), zone, surface,
    url: scrubUrl(`/${surface}`),
  }, { hostname, viewerGroup: String(input.viewerGroup ?? "").slice(0, 20) });
  return { ok: true };
}

export async function analyticsHealth() {
  const settings = await readSettings();
  return {
    view: settingsView(settings),
    outbox: await outboxHealth(),
    report: await aggregateReport(30),
  };
}
export { latestConsent };

// --- Manage door (owner-only enforced by community dispatch) --------
export async function analyticsOwnerView() {
  const { readSettings, settingsView } = await import("./settings");
  const settings = await readSettings();
  return { settings: settingsView(settings), health: await analyticsHealth() };
}
export async function analyticsSaveSettings(input: Record<string, unknown>) {
  const { writeSettings, settingsView } = await import("./settings");
  const { SETTINGS_SCHEMA } = await import("./constants");
  // One standard at the owner door: an unknown key (typo'd ID
  // name, invented field) is rejected, never silently dropped
  // while the caller believes it saved. Key names only in the
  // error, never values. Mode is an enum, not free text that
  // silently normalizes to direct.
  for (const [k, v] of Object.entries(input)) {
    if (!(k in SETTINGS_SCHEMA))
      throw new Error(`Unknown analytics setting: ${k}.`);
    if (v !== null && typeof v !== "string")
      throw new Error(`Analytics setting ${k} must be a string or null.`);
    if (k === "mode" && v !== null && v !== "" &&
        v !== "direct" && v !== "gtm")
      throw new Error("Analytics mode must be direct or gtm.");
  }
  // Plug & play credentials: owner fills/replaces/clears in Manage.
  // Blank secret = keep existing; explicit null = revoke/clear.
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === null) values[k] = "";
    else if (typeof v === "string" && v !== "") values[k] = v;
    else if (typeof v === "string" && !/Secret|Token/.test(k)) values[k] = v;
  }
  const saved = await writeSettings(values as never);
  return { settings: settingsView(saved) };
}
export async function analyticsReport(days = 30) {
  const { aggregateReport } = await import("./store");
  return aggregateReport(days);
}
export async function analyticsTestEvent() {
  const { readSettings } = await import("./settings");
  const settings = await readSettings();
  const results = await dispatchOutbox();
  return { active: (await import("./providers")).activeProviders(
    settings, isProductionHost("")), dispatched: results,
    note: "Test events only send to providers with test codes or staging IDs on staging; production test uses provider test mode codes." };
}

/** Attribution + consent snapshot from first-party cookies.
 *  Attribution cookie exists only after marketing consent. */
export function attributionFromCookies(cookieHeader: string | null) {
  const parse = (name: string) => {
    const m = (cookieHeader ?? "").match(
      new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    if (!m) return null;
    try { return JSON.parse(decodeURIComponent(m[1])); } catch { return null; }
  };
  const consent = parse("sdq_consent");
  const attribution = parse("sdq_attribution");
  if (!consent && !attribution) return null;
  return {
    ...(attribution && typeof attribution === "object" ? attribution : {}),
    consent: consent ?? null,
  };
}
