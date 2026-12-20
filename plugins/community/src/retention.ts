// A0 retention (D1 architecture contract 2026-12-16): the one D1 stays
// healthy because rows that stop being useful are pruned on a schedule,
// in bounded batches, instead of accumulating forever. Ledgers are never
// touched: point events, entitlement grants, orders, payment audit.
// Numbers approved by Henry: sent outbox 90d, read notifications 180d,
// unread notifications 365d + newest-1,000-per-user cap (mega contract
// 2026-12-20 §1.6), admin log + identity signals 1y.
import { getDb } from "./store";

export const RETENTION_DAYS = {
  sentOutbox: 90,
  readNotifications: 180,
  unreadNotifications: 365,
  adminLog: 365,
  identitySignals: 365,
} as const;

/** Newest notifications kept per user (mega §1.6). Above this the
 *  oldest rows go first, read or unread — the stated consequence of
 *  the cap Henry approved; the inbox can never grow past it. */
export const NOTIFICATION_CAP_PER_USER = 1000;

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

/** Notification retention, one owner: read rows past 180d, unread
 *  rows past 365d, then the newest-1,000-per-user cap. Every delete
 *  is bounded by RETENTION_BATCH, so one sweep tick deletes at most
 *  3 x 500 notification rows and the next tick continues the catch-up.
 *  Takes the db door as a parameter so behaviour is testable against
 *  a real SQLite database, not source text. */
export async function pruneNotifications(
  db: Db, now = new Date(),
): Promise<{ read: number; unread: number; capped: number; total: number }> {
  const read = await prune(db, "community_notifications",
    "read_at IS NOT NULL AND read_at < ?",
    retentionCutoff(now, RETENTION_DAYS.readNotifications));
  const unread = await prune(db, "community_notifications",
    "read_at IS NULL AND created_at < ?",
    retentionCutoff(now, RETENTION_DAYS.unreadNotifications));
  const capRes = await db.prepare(
    `DELETE FROM community_notifications WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (
           PARTITION BY community_id, user_id
           ORDER BY created_at DESC, id DESC) AS rn
         FROM community_notifications)
       WHERE rn > ? LIMIT ?)`,
  ).bind(NOTIFICATION_CAP_PER_USER, RETENTION_BATCH).run();
  const capped = Number(capRes?.meta?.changes ?? 0);
  return { read, unread, capped, total: read + unread + capped };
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
  // Notifications: read 180d + unread 365d + 1,000/user cap, one
  // owner (pruneNotifications above), same cron as everything else.
  out.notifications = (await pruneNotifications(db, now)).total;
  out.admin_log = await prune(db, "community_admin_log",
    "created_at < ?", retentionCutoff(now, RETENTION_DAYS.adminLog));
  out.identity_signals = await prune(db, "community_identity_signals",
    "created_at < ?", retentionCutoff(now, RETENTION_DAYS.identitySignals));
  return out;
}
