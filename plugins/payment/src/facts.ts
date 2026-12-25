// Payment facts: the one declarative door for money truth.
// Payment owns transitions; sinks (analytics later) receive facts
// at-least-once from a transactional outbox written in the same D1
// batch as the status transition. Dedup is fact_id, forever.

export interface AttributionContext {
  utmSource?: string; utmMedium?: string; utmCampaign?: string;
  utmTerm?: string; utmContent?: string;
  gclid?: string; fbclid?: string; ttclid?: string;
  landingPath?: string; referrerHost?: string;
  consent?: { analytics?: boolean; marketing?: boolean; personalization?: boolean };
  consentVersion?: string;
}
const clean = (v: unknown, max = 200) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
export function normalizeAttribution(
  input: AttributionContext | null | undefined,
): AttributionContext | null {
  if (!input || typeof input !== "object") return null;
  const out: AttributionContext = {
    utmSource: clean(input.utmSource), utmMedium: clean(input.utmMedium),
    utmCampaign: clean(input.utmCampaign), utmTerm: clean(input.utmTerm),
    utmContent: clean(input.utmContent), gclid: clean(input.gclid, 500),
    fbclid: clean(input.fbclid, 500), ttclid: clean(input.ttclid, 500),
    landingPath: clean(input.landingPath, 500)?.split("?")[0],
    referrerHost: clean(input.referrerHost, 253),
    consentVersion: clean(input.consentVersion, 64),
  };
  if (input.consent && typeof input.consent === "object")
    out.consent = {
      analytics: input.consent.analytics === true,
      marketing: input.consent.marketing === true,
      personalization: input.consent.personalization === true,
    };
  return Object.values(out).some((v) => v !== undefined) ? out : null;
}
export function parseAttribution(json: string | null | undefined): AttributionContext | null {
  try { return normalizeAttribution(JSON.parse(json || "null")); } catch { return null; }
}

export type PaymentFactKind =
  | "order_created" | "payment_attempt" | "payment_proof_submitted"
  | "payment_proof_rejected" | "payment_succeeded" | "payment_failed"
  | "refund_succeeded" | "dispute_opened" | "dispute_closed";
export type PaymentFailureReason =
  | "expired" | "cancelled" | "retired" | "provider_failed"
  | "provider_expired" | "proof_rejected";

export interface PaymentFact {
  factId: string;
  kind: PaymentFactKind;
  orderId: string;
  seller: string;
  productRef: string;
  /** Product value (amount_idr). Never includes the unique code. */
  valueAmount: number;
  /** What was actually collected (total, incl. unique code). */
  collectedAmount: number;
  uniqueCode: number;
  currency: string;
  method: string;
  provider: string;
  occurredAt: string;
  attribution: AttributionContext | null;
  buyer: { userId: string | null; email: string };
  /** Refund/dispute/failure detail; amounts in IDR units. */
  detail?: {
    reason?: PaymentFailureReason;
    refundAmount?: number; refundedTotal?: number; refundRemaining?: number;
    refundId?: string; refundSource?: "manual" | "provider";
    disputeId?: string; disputeStatus?: string;
    providerEventId?: string;
  };
}

export interface FactOrderLike {
  id: string; source_plugin: string; product_ref: string;
  amount_idr: number; total: number; unique_code: number;
  currency?: string | null; method: string; provider: string;
  user_id?: string | null; email?: string | null;
  attribution?: string | null;
}
export function buildFact(
  kind: PaymentFactKind, order: FactOrderLike,
  opts: { factId: string; occurredAt?: string; detail?: PaymentFact["detail"] },
): PaymentFact {
  return {
    factId: opts.factId, kind, orderId: order.id,
    seller: order.source_plugin, productRef: order.product_ref,
    valueAmount: order.amount_idr, collectedAmount: order.total,
    uniqueCode: order.unique_code, currency: order.currency?.trim() || "IDR",
    method: order.method, provider: order.provider,
    occurredAt: opts.occurredAt ?? new Date().toISOString(),
    attribution: parseAttribution(order.attribution),
    buyer: { userId: order.user_id || null, email: order.email ?? "" },
    ...(opts.detail ? { detail: opts.detail } : {}),
  };
}

/** Typed provider webhook classification. Providers classify; orders
 *  decide. amount/currency are provider-reported, validated in orders. */
export interface ProviderEvent {
  kind: "paid" | "failed" | "expired" | "refund" | "dispute" | "pending" | "ignored";
  providerEventId: string | null;
  orderRef: string | null;
  invoiceRef: string | null;
  amount: number | null;
  currency: string | null;
  disputeStatus?: "opened" | "closed_won" | "closed_lost";
}

export type PaymentFactSink = (fact: PaymentFact) => Promise<void>;
const sinks = new Map<string, PaymentFactSink>();
export function registerPaymentFactSink(id: string, sink: PaymentFactSink): void {
  if (!id?.trim() || typeof sink !== "function")
    throw new Error("registerPaymentFactSink needs an id and a sink.");
  sinks.set(id.trim(), sink);
}
export function clearPaymentFactSinks(): void { sinks.clear(); }

export async function ensurePaymentFactTable(db: any): Promise<void> {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS payment_fact_outbox (
       fact_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, kind TEXT NOT NULL,
       payload TEXT NOT NULL, created_at TEXT NOT NULL,
       delivered_at TEXT, attempts INTEGER NOT NULL DEFAULT 0,
       next_at TEXT, last_error TEXT)`,
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_fact_pending ON payment_fact_outbox (delivered_at, next_at, created_at)",
  ).run();
}
/** INSERT OR IGNORE statement; batch it WITH the status transition. */
export function factStatement(db: any, fact: PaymentFact) {
  return db.prepare(
    `INSERT OR IGNORE INTO payment_fact_outbox
       (fact_id, order_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)`,
  ).bind(fact.factId, fact.orderId, fact.kind, JSON.stringify(fact), fact.occurredAt);
}
/** Run statements as one D1 batch when available (transactional);
 *  sequential fallback only for test shims without batch(). */
export async function runBatch(db: any, statements: any[]): Promise<any[]> {
  if (typeof db.batch === "function") return db.batch(statements);
  const out = [];
  for (const s of statements) out.push(await s.run());
  return out;
}
export async function emitFact(db: any, fact: PaymentFact): Promise<void> {
  await factStatement(db, fact).run();
}

/** Drain at-least-once: a fact is delivered only when every sink
 *  accepts it. No sink registered = facts wait, never dropped.
 *  Sink failure backs off; dedup downstream is fact_id. */
export async function drainPaymentFacts(
  db: any, limit = 50,
): Promise<{ checked: number; delivered: number; failed: number; waiting: number }> {
  if (sinks.size === 0) return { checked: 0, delivered: 0, failed: 0, waiting: 0 };
  const now = new Date().toISOString();
  const rows = await db.prepare(
    `SELECT * FROM payment_fact_outbox WHERE delivered_at IS NULL
       AND (next_at IS NULL OR next_at <= ?)
     ORDER BY created_at ASC, fact_id ASC LIMIT ?`,
  ).bind(now, Math.min(200, Math.max(1, limit))).all();
  let delivered = 0, failed = 0;
  for (const row of rows.results ?? []) {
    let fact: PaymentFact;
    try { fact = JSON.parse(row.payload); } catch { continue; }
    try {
      for (const sink of sinks.values()) await sink(fact);
      await db.prepare(
        "UPDATE payment_fact_outbox SET delivered_at = ?, last_error = NULL WHERE fact_id = ?",
      ).bind(new Date().toISOString(), row.fact_id).run();
      delivered++;
    } catch (e) {
      const attempts = (row.attempts ?? 0) + 1;
      const backoffMin = Math.min(360, 2 ** attempts);
      await db.prepare(
        `UPDATE payment_fact_outbox SET attempts = ?, next_at = ?, last_error = ?
          WHERE fact_id = ?`,
      ).bind(attempts,
        new Date(Date.now() + backoffMin * 60_000).toISOString(),
        (e instanceof Error ? e.message : String(e)).slice(0, 500),
        row.fact_id).run();
      failed++;
    }
  }
  const waiting = await db.prepare(
    "SELECT COUNT(*) AS n FROM payment_fact_outbox WHERE delivered_at IS NULL",
  ).first().catch(() => null);
  return { checked: (rows.results ?? []).length, delivered, failed,
    waiting: waiting?.n ?? 0 };
}
