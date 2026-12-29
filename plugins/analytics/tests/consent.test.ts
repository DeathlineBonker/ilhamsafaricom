
// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test, beforeAll } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
export function d1Shim() {
  const raw = new Database(":memory:");
  const norm = (v: unknown) => (v === undefined ? null : v);
  return {
    raw,
    prepare(sql: string) {
      let binds: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) { binds = args.map(norm); return stmt; },
        async run() { const r = raw.prepare(sql).run(...(binds as any[]));
          return { meta: { changes: r.changes } }; },
        async first() { return raw.prepare(sql).get(...(binds as any[])) ?? null; },
        async all() { return { results: raw.prepare(sql).all(...(binds as any[])) }; },
      };
      return stmt;
    },
  };
}

import { aggregateReport, configureAnalyticsCore, latestConsent } from "../src/store";
import { recordEvent } from "../src/public";
import { handleCollect } from "../src/public";
import { consentCookieValue, consentModeSignals, currentConsent, normalizeConsent, parseConsentCookie, providerConsentGranted, DENIED } from "../src/consent";
import { readFileSync } from "node:fs";
const src = (p: string) =>
  readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

const db = d1Shim();
beforeAll(() => {
  configureAnalyticsCore({
    db, environment: "production",
    settings: { mode: "direct", metaDatasetId: "123456789", metaToken: "t" },
    fetchFn: (async () => new Response("{}", { status: 200 })) as any,
  });
});
describe("consent", () => {
  test("default denied, granular normalize, consent mode basic mapping", () => {
    expect(normalizeConsent(null)).toEqual(DENIED);
    expect(normalizeConsent({ marketing: true }).analytics).toBe(false);
    expect(consentModeSignals({ necessary: true, analytics: true,
      marketing: false, personalization: true })).toEqual({
      analytics_storage: "granted", ad_storage: "denied",
      ad_user_data: "denied", ad_personalization: "granted",
    });
  });
  test("proof recorded append-only, revoke discards queued distribution", async () => {
    await recordEvent({
      eventId: "payment_succeeded:rev", kind: "purchase",
      occurredAt: new Date().toISOString(), zone: "conversion",
      surface: "checkout", valueAmount: 1000, currency: "IDR",
      consent: { marketing: true },
    });
    const before = db.raw.query(
      "SELECT COUNT(*) AS n FROM analytics_outbox WHERE delivered_at IS NULL").get() as any;
    expect(before.n).toBe(1);
    await handleCollect({ type: "consent", subject: "anon:x",
      choice: { analytics: false, marketing: false, personalization: false },
      surface: "site" }, "ilhamsafari.com");
    const after = db.raw.query(
      "SELECT COUNT(*) AS n FROM analytics_outbox WHERE delivered_at IS NULL").get() as any;
    expect(after.n).toBe(0);
    const latest = await latestConsent("anon:x");
    expect(latest?.marketing).toBe(false);
    const log = db.raw.query(
      "SELECT consent_version, text_hash FROM analytics_consent_log").get() as any;
    expect(log.consent_version).toBeTruthy();
    expect(log.text_hash).toHaveLength(64);
  });
  test("cookie settings door lives with providers off; choice still recorded", async () => {
    // Source pins with reason: the dead-button bug was an early
    // return before the handler and a banner rendered only when a
    // provider was active. Behavior proof is the live click.
    const client = src("plugins/analytics/src/client.ts");
    expect(client).not.toContain("if (!cfg.anyProvider) return");
    const astro = src("plugins/analytics/src/Analytics.astro");
    expect(astro).not.toContain("{config.anyProvider && (");
    // Fase 3D: consent is a modal cm-sheet dialog through the one
    // dialog owner, not a fixed section. Source pins with reason:
    // focus/Escape behaviour is openDialog's, proven in
    // dialog-primitives-f; here only the wiring contract.
    expect(astro).toContain('<dialog data-consent-banner');
    expect(astro).toContain('class="consent cm-sheet"');
    expect(astro).not.toContain("<section data-consent-banner");
    expect(astro).toContain('aria-expanded="false"');
    expect(astro).toContain('aria-controls="consent-options"');
    expect(astro).toContain("min-height: var(--tap-target)");
    expect(astro).toContain("z-index: var(--z-toast)");
    expect(astro).not.toContain("z-index: 90");
    expect(client).toContain("openDialog(banner");
    expect(client).toContain("closeDialog(banner)");
    expect(client).toContain('setAttribute("aria-expanded"');
    await handleCollect({ type: "consent", subject: "anon:off",
      choice: { analytics: true, marketing: false, personalization: false },
      surface: "site" }, "dev.ilhamsafari.com");
    expect((await latestConsent("anon:off"))?.analytics).toBe(true);
  });
});

describe("consent Fase 3E", () => {
  test("GTM consent is analytics OR marketing, others stay categorical", () => {
    const a = { necessary: true as const, analytics: true, marketing: false, personalization: false };
    const m = { ...a, analytics: false, marketing: true };
    expect(providerConsentGranted("gtm", a)).toBe(true);
    expect(providerConsentGranted("gtm", m)).toBe(true);
    expect(providerConsentGranted("gtm", DENIED)).toBe(false);
    expect(providerConsentGranted("ga4", m)).toBe(false);
    expect(providerConsentGranted("meta", a)).toBe(false);
  });
  test("cookie carries choice+version+at; stale or legacy re-asks", () => {
    const now = Date.parse("2026-12-29T00:00:00Z");
    const fresh = consentCookieValue(
      { necessary: true, analytics: true, marketing: false, personalization: false },
      "2026-12-29T00:00:00Z");
    expect(parseConsentCookie(fresh)?.version).toBeTruthy();
    expect(currentConsent(fresh, now)?.analytics).toBe(true);
    // Legacy flat cookie: no version, never trusted forever.
    expect(currentConsent(JSON.stringify(
      { analytics: true, marketing: true }), now)).toBeNull();
    // Old version re-asks even when young.
    const old = JSON.stringify({ analytics: true, marketing: true,
      version: "2000-01-01.1", at: "2026-12-29T00:00:00Z" });
    expect(currentConsent(old, now)).toBeNull();
    // Current version older than 12 months re-asks.
    const aged = consentCookieValue(
      { necessary: true, analytics: true, marketing: true, personalization: false },
      "2025-01-01T00:00:00Z");
    expect(currentConsent(aged, now)).toBeNull();
    expect(currentConsent("not json", now)).toBeNull();
    expect(currentConsent(null, now)).toBeNull();
  });
  test("funnel/value suppression: <5 hidden, >=5 shown, net honest", async () => {
    for (let i = 0; i < 5; i++)
      await recordEvent({
        eventId: `payment_succeeded:sup${i}`, kind: "purchase",
        occurredAt: new Date().toISOString(), zone: "conversion",
        surface: "checkout", valueAmount: 1000, currency: "IDR",
        consent: { marketing: false },
      });
    await recordEvent({
      eventId: "refund:sup1", kind: "refund",
      occurredAt: new Date().toISOString(), zone: "conversion",
      surface: "checkout", valueAmount: 1000, currency: "IDR",
      consent: { marketing: false },
    });
    const report = await aggregateReport(30);
    // Earlier test in this file recorded one purchase: total 6.
    expect(report.funnel.purchase).toBe(6);
    expect(report.purchaseValue).toBe(6000);
    expect(report.funnel.refund).toBeUndefined();
    expect(report.suppressed).toContain("refund");
    expect(report.refundValue).toBeNull();
    expect(report.netRevenue).toBeNull();
  });
});
