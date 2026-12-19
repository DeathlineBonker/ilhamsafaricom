// A0 retention (D1 architecture contract 2026-12-16): the one D1 stays
// healthy because rows that stop being useful are pruned on a schedule,
// in bounded batches, instead of accumulating forever. Ledgers are never
// touched: point events, entitlement grants, orders, payment audit.
// Numbers approved by Henry: sent outbox 90d, read notifications 180d,
// admin log + identity signals 1y.
import { getDb } from "./store";

export const RETENTION_DAYS = {
  sentOutbox: 90,
  readNotifications: 180,
  adminLog: 365,
  identitySignals: 365,
} as const;

/** Max rows deleted per table per sweep: one cron tick must never hold
 *  the single D1 thread hostage catching up years of backlog. */
export const RETENTION_BATCH = 500;

export function retentionCutoff(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

type Db = { prepare(q: string): any };

async function prune(db: Db, table: string, where: string, cutoff: string): Promise<number> {
  const res = await db.prepare(
    `DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE ${where} LIMIT ?)`,
  ).bind(cutoff, RETENTION_BATCH).run();
  return Number(res?.meta?.changes ?? 0);
}

export async function sweepRetention(now = new Date()): Promise<Record<string, number>> {
  const db = (await getDb()) as unknown as Db;
  const out: Record<string, number> = {};
  // Sent email: proof of sending stops mattering after 90 days. Pending /
  // failed rows are never pruned here (they are still work).
  out.email_outbox = await prune(db, "community_email_outbox",
    "status = 'sent' AND sent_at IS NOT NULL AND sent_at < ?",
    retentionCutoff(now, RETENTION_DAYS.sentOutbox));
  // Drain log: one row per cron minute (~1,440/day) — prune on the
  // same 90-day window as sent mail so it cannot grow forever.
  out.email_drain_log = await prune(db, "community_email_drain_log",
    "started_at < ?", retentionCutoff(now, RETENTION_DAYS.sentOutbox))
    .catch(() => 0);
  // Read notifications only: unread is still the member's inbox.
  out.notifications = await prune(db, "community_notifications",
    "read_at IS NOT NULL AND read_at < ?",
    retentionCutoff(now, RETENTION_DAYS.readNotifications));
  out.admin_log = await prune(db, "community_admin_log",
    "created_at < ?", retentionCutoff(now, RETENTION_DAYS.adminLog));
  out.identity_signals = await prune(db, "community_identity_signals",
    "created_at < ?", retentionCutoff(now, RETENTION_DAYS.identitySignals));
  return out;
}
