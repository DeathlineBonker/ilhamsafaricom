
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

import { ADAPTERS, activeProviders } from "../src/providers";
import { normalizeSettings, publicConfig, validateSettings } from "../src/settings";

const settings = normalizeSettings({
  mode: "direct", ga4Id: "G-ABC1234", ga4ApiSecret: "s",
  metaDatasetId: "123456789", metaToken: "mt",
  tiktokPixelId: "C1234567890", tiktokToken: "tt",
  googleAdsId: "AW-123456789", googleAdsConversionLabel: "lbl",
});
const event: any = {
  eventId: "payment_succeeded:o9", kind: "purchase",
  occurredAt: new Date().toISOString(), zone: "conversion",
  surface: "checkout", valueAmount: 99000, currency: "IDR",
  orderId: "o9", productRef: "vip", email: "Buyer@Example.com",
  externalId: "u9", attribution: { fbclid: "fb1", ttclid: "tt1" },
  consent: { marketing: true, analytics: true }, url: "/pay/o9?t=x",
};
describe("provider adapters", () => {
  test("same fact builds every adapter payload, email hashed", async () => {
    for (const adapter of ADAPTERS.filter((a) => a.id !== "gtm")) {
      const built = await adapter.build(event, settings);
      expect(built, adapter.id).toBeTruthy();
      expect(JSON.stringify(built!.body)).not.toContain("Buyer@Example.com");
      expect(JSON.stringify(built!.body)).toContain("99000");
    }
  });
  test("refund: GA4 yes, Meta/TikTok honestly null", async () => {
    const refund = { ...event, kind: "refund", eventId: "refund:r1" };
    const byId = Object.fromEntries(ADAPTERS.map((a) => [a.id, a]));
    expect(await byId.ga4.build(refund, settings)).toBeTruthy();
    expect(await byId.meta.build(refund, settings)).toBeNull();
    expect(await byId.tiktok.build(refund, settings)).toBeNull();
  });
  test("Direct/GTM exclusive validated in settings", () => {
    expect(validateSettings(normalizeSettings(
      { mode: "gtm", gtmId: "GTM-ABC123", ga4Id: "G-ABC1234" }))).toBeTruthy();
    expect(validateSettings(normalizeSettings(
      { mode: "direct", gtmId: "GTM-ABC123" }))).toBeTruthy();
    expect(validateSettings(settings)).toBeNull();
  });
  test("staging isolation: no test ids = no providers, no banner config", () => {
    expect(activeProviders(settings, false)).toEqual([]);
    const cfg = publicConfig(settings, "dev.ilhamsafari.com");
    expect(cfg.anyProvider).toBe(false);
    expect(cfg.ga4Id).toBe("");
    const withTest = normalizeSettings({ ...settings, metaTestCode: "TEST1" });
    expect(activeProviders(withTest, false)).toEqual(["meta"]);
  });
});

describe("client-only providers Fase 3E", () => {
  test("GTM and Google Ads are browser-only, server adapters are not", () => {
    const byId = Object.fromEntries(ADAPTERS.map((a) => [a.id, a]));
    expect(byId.gtm.clientOnly).toBe(true);
    expect(byId.googleAds.clientOnly).toBe(true);
    expect(byId.ga4.clientOnly).toBeUndefined();
    expect(byId.meta.clientOnly).toBeUndefined();
    expect(byId.tiktok.clientOnly).toBeUndefined();
  });
  test("GTM mode active providers is the container alone", () => {
    const gtm = normalizeSettings({ mode: "gtm", gtmId: "GTM-ABC1234" });
    expect(activeProviders(gtm, true)).toEqual(["gtm"]);
    expect(activeProviders(gtm, false)).toEqual([]);
  });
});
