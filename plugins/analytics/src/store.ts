// Analytics storage: own DDL (consent log, distribution outbox,
// daily first-party rollup, attribution snapshots). No raw per-member
// rows: rollup is aggregate enum counts only, no slug/title/query/
// user-id. Small groups (<5) are suppressed in reports.
import type { ConsentChoice } from "./consent";
import { consentTextHash, consentVersions } from "./consent";
import type { CanonicalEvent } from "./taxonomy";

export interface AnalyticsCoreDeps {
  db?: any;
  settings?: Record<string, unknown>;
  fetchFn?: typeof fetch;
  environment?: "production" | "staging";
}
let coreDeps: AnalyticsCoreDeps = {};
export function configureAnalyticsCore(deps: AnalyticsCoreDeps | null): void {
  coreDeps = deps ? { ...coreDeps, ...deps } : {};
  if (!deps) { ready = null; readyDb = null; }
}
export const analyticsDeps = () => coreDeps;

let ready: Promise<void> | null = null;
let readyDb: any = null;
export async function getDb(): Promise<any> {
  let db = coreDeps.db;
  if (!db) {
    const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
    db = env.DB as any;
  }
  if (!db) throw new Error("Analytics storage binding (DB) is unavailable");
  if (readyDb !== db) { ready = null; readyDb = db; }
  ready ??= ensureTables(db);
  await ready;
  return db;
}
async function ensureTables(db: any): Promise<void> {
  const stmts = [
    `CREATE TABLE IF NOT EXISTS analytics_consent_log (
       id TEXT PRIMARY KEY, subject TEXT NOT NULL, choice TEXT NOT NULL,
       surface TEXT NOT NULL, locale TEXT NOT NULL DEFAULT 'en',
       consent_version TEXT NOT NULL, privacy_version TEXT NOT NULL,
       text_hash TEXT NOT NULL, recorded_at TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_analytics_consent_subject
       ON analytics_consent_log (subject, recorded_at)`,
    `CREATE TABLE IF NOT EXISTS analytics_outbox (
       event_id TEXT NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL,
       payload TEXT NOT NULL, occurred_at TEXT NOT NULL,
       delivered_at TEXT, attempts INTEGER NOT NULL DEFAULT 0,
       next_at TEXT, last_error TEXT, parked INTEGER NOT NULL DEFAULT 0,
       PRIMARY KEY (event_id, provider))`,
    `CREATE INDEX IF NOT EXISTS idx_analytics_outbox_pending
       ON analytics_outbox (delivered_at, parked, next_at, occurred_at)`,
    `CREATE TABLE IF NOT EXISTS analytics_rollup (
       day TEXT NOT NULL, environment TEXT NOT NULL, surface TEXT NOT NULL,
       zone TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
       viewer_group TEXT NOT NULL DEFAULT '', count INTEGER NOT NULL DEFAULT 0,
       value_amount INTEGER NOT NULL DEFAULT 0,
       PRIMARY KEY (day, environment, surface, zone, kind, source, viewer_group))`,
    `CREATE TABLE IF NOT EXISTS analytics_attribution (
       subject TEXT PRIMARY KEY, snapshot TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  ];
  for (const sql of stmts) await db.prepare(sql).run();
}

/** Append-only consent proof. Subject = member id or anon consent id. */
export async function recordConsent(
  subject: string, choice: ConsentChoice,
  opts: { surface?: string; locale?: string } = {},
): Promise<void> {
  const db = await getDb();
  const v = consentVersions();
  await db.prepare(
    `INSERT INTO analytics_consent_log
       (id, subject, choice, surface, locale, consent_version,
        privacy_version, text_hash, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), subject.slice(0, 200), JSON.stringify(choice),
    (opts.surface ?? "site").slice(0, 40), (opts.locale ?? "en").slice(0, 8),
    v.consentVersion, v.privacyVersion, await consentTextHash(),
    new Date().toISOString()).run();
  // Revoke = queued, unsent distribution for denied categories dies now.
  const denied: string[] = [];
  if (!choice.analytics) denied.push("ga4");
  if (!choice.marketing) denied.push("meta", "tiktok", "googleAds");
  // GTM serves analytics or marketing: queued rows die only when
  // both are denied (legacy rows; new GTM events are browser-only).
  if (!choice.analytics && !choice.marketing) denied.push("gtm");
  if (denied.length) await discardQueued(denied);
}
export async function latestConsent(subject: string): Promise<ConsentChoice | null> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT choice FROM analytics_consent_log WHERE subject = ?
     ORDER BY recorded_at DESC LIMIT 1`,
  ).bind(subject.slice(0, 200)).first().catch(() => null);
  if (!row) return null;
  try { return JSON.parse(row.choice); } catch { return null; }
}

/** Enqueue one distribution row per provider; unique event+provider. */
export async function enqueueEvent(
  event: CanonicalEvent, providers: string[],
): Promise<number> {
  if (!providers.length) return 0;
  const db = await getDb();
  let n = 0;
  for (const provider of providers) {
    const r = await db.prepare(
      `INSERT OR IGNORE INTO analytics_outbox
         (event_id, provider, kind, payload, occurred_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(event.eventId, provider, event.kind, JSON.stringify(event),
      event.occurredAt).run();
    n += r?.meta?.changes ?? 0;
  }
  return n;
}
export async function discardQueued(providers: string[]): Promise<void> {
  const db = await getDb();
  for (const p of providers)
    await db.prepare(
      "DELETE FROM analytics_outbox WHERE provider = ? AND delivered_at IS NULL",
    ).bind(p).run();
}
/** Remove one outbox row without claiming delivery: consent
 *  withdrawn, browser-only provider, or a payload that can never
 *  send. Delivered means a provider actually accepted it. */
export async function discardOutboxRow(
  eventId: string, provider: string,
): Promise<void> {
  const db = await getDb();
  await db.prepare(
    "DELETE FROM analytics_outbox WHERE event_id = ? AND provider = ?",
  ).bind(eventId, provider).run();
}
export async function pendingOutbox(limit = 50): Promise<any[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT * FROM analytics_outbox WHERE delivered_at IS NULL AND parked = 0
       AND (next_at IS NULL OR next_at <= ?)
     ORDER BY occurred_at ASC, event_id ASC LIMIT ?`,
  ).bind(new Date().toISOString(), Math.min(200, Math.max(1, limit))).all();
  return rows.results ?? [];
}
export async function markDelivered(eventId: string, provider: string): Promise<void> {
  const db = await getDb();
  await db.prepare(
    `UPDATE analytics_outbox SET delivered_at = ?, last_error = NULL
     WHERE event_id = ? AND provider = ?`,
  ).bind(new Date().toISOString(), eventId, provider).run();
}
export const MAX_ATTEMPTS = 8;
export async function markFailed(
  eventId: string, provider: string, attempts: number, error: string,
): Promise<void> {
  const db = await getDb();
  const next = attempts + 1;
  const parked = next >= MAX_ATTEMPTS ? 1 : 0;
  const backoffMin = Math.min(360, 2 ** next);
  await db.prepare(
    `UPDATE analytics_outbox SET attempts = ?, parked = ?, next_at = ?,
       last_error = ? WHERE event_id = ? AND provider = ?`,
  ).bind(next, parked,
    new Date(Date.now() + backoffMin * 60_000).toISOString(),
    error.slice(0, 500), eventId, provider).run();
}
export async function outboxHealth(): Promise<Record<string, any>> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT provider,
       SUM(CASE WHEN delivered_at IS NOT NULL THEN 1 ELSE 0 END) AS delivered,
       SUM(CASE WHEN delivered_at IS NULL AND parked = 0 THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN parked = 1 THEN 1 ELSE 0 END) AS parked
     FROM analytics_outbox GROUP BY provider`,
  ).all().catch(() => ({ results: [] }));
  const out: Record<string, any> = {};
  for (const r of rows.results ?? []) out[r.provider] = r;
  return out;
}

/** First-party aggregate rollup: enum dimensions only. */
export async function rollupEvent(
  event: CanonicalEvent, environment: string, viewerGroup = "",
): Promise<void> {
  const db = await getDb();
  const day = event.occurredAt.slice(0, 10);
  const source = String(
    (event.attribution as any)?.utm_source ??
    (event.attribution as any)?.utmSource ?? "").slice(0, 60);
  await db.prepare(
    `INSERT INTO analytics_rollup
       (day, environment, surface, zone, kind, source, viewer_group, count, value_amount)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(day, environment, surface, zone, kind, source, viewer_group)
     DO UPDATE SET count = count + 1, value_amount = value_amount + excluded.value_amount`,
  ).bind(day, environment, event.surface, event.zone, event.kind, source,
    viewerGroup.slice(0, 20), Math.round(event.valueAmount ?? 0)).run();
}
export const SMALL_GROUP = 5;
export async function aggregateReport(days = 30): Promise<any> {
  const db = await getDb();
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const rows = await db.prepare(
    `SELECT kind, source, SUM(count) AS count, SUM(value_amount) AS value
     FROM analytics_rollup WHERE day >= ? GROUP BY kind, source
     ORDER BY kind, count DESC`,
  ).bind(since).all().catch(() => ({ results: [] }));
  const totals = new Map<string, { count: number; value: number }>();
  const bySource: any[] = [];
  for (const r of rows.results ?? []) {
    const t = totals.get(r.kind) ?? { count: 0, value: 0 };
    t.count += r.count; t.value += r.value ?? 0;
    totals.set(r.kind, t);
    // Small groups suppressed: never expose a cell under the floor.
    if (r.count >= SMALL_GROUP)
      bySource.push({ kind: r.kind, source: r.source || "(direct)", count: r.count });
  }
  // Fase 3E: suppression covers the funnel and money too, as the
  // privacy policy promises. A kind under the floor is named in
  // `suppressed` with no count, and purchase/refund value (hence net
  // revenue) is null until its own count reaches the floor — a
  // value beside a suppressed count would identify the small group.
  const funnel: Record<string, number> = {};
  const suppressed: string[] = [];
  for (const [kind, t] of totals) {
    if (t.count >= SMALL_GROUP) funnel[kind] = t.count;
    else suppressed.push(kind);
  }
  const valueOf = (kind: string) => {
    const t = totals.get(kind);
    return t && t.count >= SMALL_GROUP ? t.value : null;
  };
  const purchaseValue = valueOf("purchase");
  const refundValue = valueOf("refund");
  const surfaces = await db.prepare(
    `SELECT surface, zone, SUM(count) AS count FROM analytics_rollup
     WHERE day >= ? GROUP BY surface, zone ORDER BY count DESC`,
  ).bind(since).all().catch(() => ({ results: [] }));
  return {
    days, funnel, suppressed, bySource,
    surfaces: (surfaces.results ?? []).filter((r: any) => r.count >= SMALL_GROUP),
    // Net is only honest when both sides are visible (or refunds
    // truly absent); a suppressed refund makes net unknown, not 0.
    netRevenue: purchaseValue === null ||
        (totals.has("refund") && refundValue === null)
      ? null : purchaseValue - (refundValue ?? 0),
    purchaseValue, refundValue,
    smallGroupFloor: SMALL_GROUP,
  };
}
export async function saveAttribution(subject: string, snapshot: unknown): Promise<void> {
  const db = await getDb();
  await db.prepare(
    `INSERT INTO analytics_attribution (subject, snapshot, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(subject) DO UPDATE SET snapshot = excluded.snapshot,
       updated_at = excluded.updated_at`,
  ).bind(subject.slice(0, 200), JSON.stringify(snapshot ?? {}),
    new Date().toISOString()).run();
}
export async function retentionSweep(): Promise<{ outbox: number; attribution: number }> {
  const db = await getDb();
  const old = new Date(Date.now() - 400 * 86400_000).toISOString();
  const a = await db.prepare(
    "DELETE FROM analytics_outbox WHERE delivered_at IS NOT NULL AND delivered_at < ?",
  ).bind(old).run().catch(() => null);
  const b = await db.prepare(
    "DELETE FROM analytics_attribution WHERE updated_at < ?",
  ).bind(new Date(Date.now() - 90 * 86400_000).toISOString()).run().catch(() => null);
  return { outbox: a?.meta?.changes ?? 0, attribution: b?.meta?.changes ?? 0 };
}
