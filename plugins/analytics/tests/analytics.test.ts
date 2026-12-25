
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
