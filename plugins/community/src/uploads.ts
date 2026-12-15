// Upload quota + orphan cleanup (P2). Every upload is recorded in
// community_uploads; quota is per user per rolling day. Orphans are R2
// objects under community/ older than the grace period that no content
// row references (post image, course/event/community cover, lesson body).
import { getDb } from "./store";

export const MEMBER_DAILY_UPLOADS = 20;
export const MEMBER_DAILY_BYTES = 50 * 1024 * 1024;
export const ORPHAN_GRACE_DAYS = 7;

export function isOrphan(
  key: string, referenced: Set<string>, uploadedAt: Date, now = new Date(),
): boolean {
  if (referenced.has(key)) return false;
  // Private files (payment proof) are evidence: never orphan-deleted.
  if (key.startsWith("community/private/")) return false;
  return now.getTime() - uploadedAt.getTime() > ORPHAN_GRACE_DAYS * 86400000;
}

/** Extract the R2 key from a stored media URL, or null. */
export function mediaKey(url: string): string | null {
  const m = url.match(/\/api\/community\/media\/(community\/[^\s"')]+)/);
  return m ? m[1] : null;
}

export async function uploadQuotaExceeded(userId: string, bytes: number): Promise<boolean> {
  const db = await getDb();
  const since = new Date(Date.now() - 86400000).toISOString();
  const row = await db.prepare(
    "SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS total FROM community_uploads WHERE user_id = ? AND created_at >= ?",
  ).bind(userId, since).first<{ n: number; total: number }>();
  return (row?.n ?? 0) >= MEMBER_DAILY_UPLOADS || (row?.total ?? 0) + bytes > MEMBER_DAILY_BYTES;
}

export async function recordUpload(key: string, userId: string, bytes: number): Promise<void> {
  const db = await getDb();
  await db.prepare(
    "INSERT OR IGNORE INTO community_uploads (key, user_id, bytes, created_at) VALUES (?, ?, ?, ?)",
  ).bind(key, userId, bytes, new Date().toISOString()).run();
}

interface R2Like {
  list(opts: { prefix: string; cursor?: string }): Promise<{
    objects: { key: string; uploaded: Date }[]; truncated: boolean; cursor?: string;
  }>;
  delete(key: string): Promise<void>;
}

/** Admin-triggered (no cron hook in EmDash plugins): scan, delete orphans. */
export async function cleanupOrphanUploads(dryRun = false): Promise<{
  scanned: number; orphans: number; deleted: number; dry_run: boolean;
}> {
  const db = await getDb();
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const media = env.MEDIA as R2Like | undefined;
  if (!media) throw new Error("Media storage unavailable");
  const referenced = new Set<string>();
  const queries = [
    "SELECT image_url AS u FROM community_posts WHERE image_url != ''",
    "SELECT cover_url AS u FROM community_courses WHERE cover_url != ''",
    "SELECT cover_url AS u FROM community_events WHERE cover_url != ''",
    "SELECT cover_url AS u FROM community WHERE cover_url != ''",
    "SELECT body AS u FROM community_lessons WHERE body LIKE '%/api/community/media/%'",
    "SELECT body_json AS u FROM community_lessons WHERE body_json LIKE '%/api/community/media/%'",
    "SELECT proof_url AS u FROM payment_orders WHERE proof_url IS NOT NULL AND proof_url != ''",
  ];
  for (const q of queries) {
    const rows = await db.prepare(q).all<{ u: string }>();
    for (const r of rows.results ?? []) {
      for (const match of r.u.matchAll(/\/api\/community\/media\/(community\/[^\s"')\\]+)/g)) {
        referenced.add(match[1]);
      }
    }
  }
  let scanned = 0, orphans = 0, deleted = 0, cursor: string | undefined;
  do {
    const page = await media.list({ prefix: "community/", cursor });
    for (const obj of page.objects) {
      scanned++;
      if (!isOrphan(obj.key, referenced, new Date(obj.uploaded))) continue;
      orphans++;
      if (!dryRun) {
        await media.delete(obj.key);
        await db.prepare("DELETE FROM community_uploads WHERE key = ?").bind(obj.key).run();
        deleted++;
      }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { scanned, orphans, deleted, dry_run: dryRun };
}
