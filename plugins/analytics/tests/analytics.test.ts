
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

import { configureAnalyticsCore, aggregateReport } from "../src/store";
import { recordEvent, dispatchOutbox, handleCollect } from "../src/public";
import { factToEvent, scrubUrl } from "../src/taxonomy";
import { readFileSync } from "node:fs";

const db = d1Shim();
const sent: string[] = [];
beforeAll(() => {
  configureAnalyticsCore({
    db, environment: "production",
    settings: { mode: "direct", metaDatasetId: "123456789", metaToken: "t" },
    fetchFn: (async (url: string) => { sent.push(String(url));
      return new Response("{}", { status: 200 }); }) as any,
  });
});
const purchase = (id: string, consent: any, zone: any = "conversion") => ({
  eventId: id, kind: "purchase" as const,
  occurredAt: new Date().toISOString(), zone, surface: "checkout" as const,
  valueAmount: 99000, currency: "IDR", orderId: "o1",
  email: "buyer@example.com", consent, url: "/pay/o1?t=secret",
});

describe("analytics taxonomy + outbox", () => {
  test("scrubUrl drops query and pay id", () => {
    expect(scrubUrl("/pay/abc?t=tok")).toBe("/pay");
    expect(scrubUrl("https://x.test/plans?utm=a")).toBe("/plans");
  });
  test("fact value excludes unique code", () => {
    const ev = factToEvent({
      factId: "payment_succeeded:o1", kind: "payment_succeeded",
      orderId: "o1", seller: "community", productRef: "vip",
      valueAmount: 99000, collectedAmount: 99497, uniqueCode: 497,
      currency: "IDR", method: "bank-transfer", provider: "manual",
      occurredAt: new Date().toISOString(), attribution: null,
      buyer: { userId: "u1", email: "b@example.com" },
    } as any);
    expect(ev?.kind).toBe("purchase");
    expect(ev?.valueAmount).toBe(99000);
  });
  test("consent granted queues + dispatch sends once, dedup on re-record", async () => {
    const a = await recordEvent(purchase("payment_succeeded:o1", { marketing: true }));
    expect(a.queued).toBe(1);
    const again = await recordEvent(purchase("payment_succeeded:o1", { marketing: true }));
    expect(again.queued).toBe(0);
    const d = await dispatchOutbox();
    expect(d.delivered).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("graph.facebook.com");
  });
  test("no consent and member zone never queue third-party", async () => {
    expect((await recordEvent(purchase("x1", { marketing: false }))).queued).toBe(0);
    expect((await recordEvent(purchase("x2", { marketing: true }, "member"))).queued).toBe(0);
  });
  test("first-party rollup counts member surface, small groups suppressed", async () => {
    for (let i = 0; i < 6; i++)
      await handleCollect({ type: "surface", surface: "community", zone: "member" },
        "ilhamsafari.com");
    const report = await aggregateReport(30);
    expect(report.funnel.surface_view).toBeGreaterThanOrEqual(6);
    expect(report.surfaces.some((s: any) => s.surface === "community")).toBe(true);
  });
  test("collect endpoint accepts sendBeacon: same-origin gate, no CSRF header", async () => {
    // Reason for source pin: csrfGuard demanded a header sendBeacon
    // cannot set, so every beacon 403'd and rollup stayed zero.
    const route = readFileSync(
      new URL("../../../src/pages/api/analytics.ts", import.meta.url), "utf8");
    expect(route).not.toContain("csrfGuard");
    const before = (db.raw.query(
      "SELECT COALESCE(SUM(count),0) AS n FROM analytics_rollup").get() as any).n;
    await handleCollect({ type: "surface", surface: "plans",
      zone: "conversion", viewerGroup: "visitor" }, "dev.ilhamsafari.com");
    const after = (db.raw.query(
      "SELECT COALESCE(SUM(count),0) AS n FROM analytics_rollup").get() as any).n;
    expect(after).toBe(before + 1);
    const row = db.raw.query(
      "SELECT environment, surface, zone FROM analytics_rollup WHERE surface='plans'").get() as any;
    expect(row.environment).toBe("production"); // test deps pin environment
    expect(row.zone).toBe("conversion");
  });
});

describe("analytics settings owner door (operator Fase 8)", () => {
  test("16 named keys pinned; unknown/non-string/bad-mode rejected, blank keeps, null revokes", async () => {
    const { SETTINGS_SCHEMA } = await import("../src/constants");
    expect(Object.keys(SETTINGS_SCHEMA).sort()).toEqual([
      "bingVerification", "ga4ApiSecret", "ga4Id",
      "googleAdsConversionLabel", "googleAdsId", "gtmId",
      "metaDatasetId", "metaTestCode", "metaToken", "mode",
      "searchConsoleVerification", "stagingGa4Id",
      "stagingGoogleAdsId", "tiktokPixelId", "tiktokTestCode",
      "tiktokToken",
    ]);
    db.raw.query(`CREATE TABLE IF NOT EXISTS options
      (name TEXT PRIMARY KEY, value TEXT, revision TEXT)`).run();
    const { analyticsSaveSettings } = await import("../src/public");
    // Unknown key: rejected whole, nothing partially saved.
    await expect(analyticsSaveSettings(
      { ga4Id: "G-TEST1", ga4_id: "G-1" }))
      .rejects.toThrow(/Unknown analytics setting: ga4_id/);
    await expect(analyticsSaveSettings({ metaToken: 123 }))
      .rejects.toThrow(/must be a string or null/);
    await expect(analyticsSaveSettings({ mode: "banana" }))
      .rejects.toThrow(/mode must be direct or gtm/);
    // Injected fixture secret is set; blank keeps it.
    const kept: any = await analyticsSaveSettings({ metaToken: "" });
    expect(kept.settings.secretsSet.metaToken).toBe(true);
    expect(kept.settings).not.toHaveProperty("metaToken");
    expect(kept.settings.ga4Id).toBe("");
    // Null revokes; the value never comes back either way.
    const revoked: any = await analyticsSaveSettings(
      { metaToken: null });
    expect(revoked.settings.secretsSet.metaToken).toBe(false);
    expect(revoked.settings).not.toHaveProperty("metaToken");
  });
});
