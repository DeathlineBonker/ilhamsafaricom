// Upload quota + orphan cleanup (P2). Every upload is recorded in
// community_uploads; quota is per user per rolling day. Orphans are R2
// objects under community/ older than the grace period that no content
// row references. References are scanned in EVERY rich-content column
// (ED-22): plain body/description AND Portable Text body_pt/
// description_pt for posts, comments, reviews, quest submissions,
// lessons, courses, events and quests — an image embedded in a body
// must never be deleted as an orphan — plus covers and post image.
// Payment proof is the cashier's (payment plugin owns its storage,
// retention and deletion); this scan never reads payment tables.
import { getDb } from "./store";
import {
  MEMBER_DAILY_BYTES, MEMBER_DAILY_UPLOADS, UPLOAD_KIND_LABEL,
  canonicalUploadMime, imageDimensions, matchesMagicBytes,
  sanitizeDownloadName, uploadCapBytes, uploadSpecForMime,
} from "./media/registry";
import type { UploadKind } from "./media/model";
export { MEMBER_DAILY_BYTES, MEMBER_DAILY_UPLOADS };

export const ORPHAN_GRACE_DAYS = 7;

export function isOrphan(
  key: string, referenced: Set<string>, uploadedAt: Date, now = new Date(),
): boolean {
  if (referenced.has(key)) return false;
  // Private prefix = legacy payment proof (pre-cashier-service):
  // payment owns it, community orphan cleanup never deletes it.
  if (key.startsWith("community/private/")) return false;
  return now.getTime() - uploadedAt.getTime() > ORPHAN_GRACE_DAYS * 86400000;
}

/**
 * Every R2 key referenced in a stored text/PT-JSON value. Handles the
 * JSON-escaped slash form (`\/api\/...`) too, so a PT column can never
 * hide a reference from the orphan scan.
 */
export function extractMediaKeys(text: string): string[] {
  const normalized = (text ?? "").replace(/\\\//g, "/");
  return [...normalized.matchAll(/\/api\/community\/media\/(community\/[^\s"')\\]+)/g)]
    .map((m) => m[1]);
}

/**
 * Reference scan for orphan cleanup (ED-22): one query per column
 * that can hold an uploaded-media URL. Text columns are LIKE-filtered
 * so only rows mentioning media are read. Exported for tests — adding
 * a rich-content column without adding it here reopens the data-loss
 * hole this list exists to close.
 */
const mediaLike = (table: string, column: string) =>
  `SELECT ${column} AS u FROM ${table} WHERE ${column} LIKE '%/api/community/media/%'`;
export const ORPHAN_REFERENCE_QUERIES: string[] = [
  "SELECT image_url AS u FROM community_posts WHERE image_url != ''",
  mediaLike("community_posts", "body"),
  mediaLike("community_posts", "body_pt"),
  mediaLike("community_comments", "body"),
  mediaLike("community_comments", "body_pt"),
  mediaLike("community_reviews", "body"),
  mediaLike("community_reviews", "body_pt"),
  mediaLike("community_quest_submissions", "body"),
  mediaLike("community_quest_submissions", "body_pt"),
  mediaLike("community_lessons", "body"),
  mediaLike("community_lessons", "body_pt"),
  // Lesson header video: an uploaded file referenced only here was
  // invisible to the scan and deletable as an "orphan".
  mediaLike("community_lessons", "video_url"),
  "SELECT cover_url AS u FROM community_courses WHERE cover_url != ''",
  mediaLike("community_courses", "description"),
  mediaLike("community_courses", "description_pt"),
  "SELECT cover_url AS u FROM community_events WHERE cover_url != ''",
  mediaLike("community_events", "description"),
  mediaLike("community_events", "description_pt"),
  mediaLike("community_quests", "description"),
  mediaLike("community_quests", "description_pt"),
  "SELECT cover_url AS u FROM community WHERE cover_url != ''",
  "SELECT logo_url AS u FROM community WHERE logo_url != ''",
  mediaLike("community", "description"),
  mediaLike("community", "description_pt"),
  // Group rules + welcome message hold rich content too (contract
  // 2026-12-22: rules_pt was missing, its images were deletable).
  mediaLike("community", "rules_pt"),
  mediaLike("community", "welcome_message"),
  "SELECT avatar_url AS u FROM community_profiles WHERE avatar_url != ''",
];

/** Member daily envelope across image+audio+file (legacy kind NULL
 *  counts as image). Staff video never reaches here. */
export async function uploadQuotaExceeded(
  userId: string, bytes: number, _kind: UploadKind = "image",
): Promise<boolean> {
  const db = await getDb();
  const since = new Date(Date.now() - 86400000).toISOString();
  const row = await db.prepare(
    "SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS total FROM community_uploads WHERE user_id = ? AND created_at >= ? AND (kind IS NULL OR kind IN ('image','audio','file'))",
  ).bind(userId, since).first<{ n: number; total: number }>();
  return (row?.n ?? 0) >= MEMBER_DAILY_UPLOADS || (row?.total ?? 0) + bytes > MEMBER_DAILY_BYTES;
}

export interface UploadRecordMeta {
  kind?: UploadKind; mime?: string; name?: string;
  width?: number; height?: number; duration?: number;
}
export async function recordUpload(
  key: string, userId: string, bytes: number, meta: UploadRecordMeta = {},
): Promise<void> {
  const db = await getDb();
  await db.prepare(
    `INSERT OR IGNORE INTO community_uploads
       (key, user_id, bytes, created_at, kind, mime, name, width, height, duration)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(key, userId, bytes, new Date().toISOString(),
    meta.kind ?? null, meta.mime ?? null, meta.name ?? null,
    meta.width ?? null, meta.height ?? null, meta.duration ?? null).run();
}

/** Recorded size/dimensions for a brand logo/cover key, or null
 *  for a pre-registry upload (format check only then). */
export async function uploadMetaForKey(key: string): Promise<
  { bytes: number; width: number | null; height: number | null } | null
> {
  const db = await getDb();
  return await db.prepare(
    "SELECT bytes, width, height FROM community_uploads WHERE key = ?",
  ).bind(key).first<{ bytes: number; width: number | null; height: number | null }>()
    .catch(() => null);
}

interface R2Like {
  list(opts: { prefix: string; cursor?: string }): Promise<{
    objects: { key: string; uploaded: Date }[]; truncated: boolean; cursor?: string;
  }>;
  delete(key: string): Promise<void>;
}

/** Scan + delete orphans. Runs daily from the community cron
 *  (plugin.ts) and on demand from Manage; idempotent — the 7-day
 *  grace and the reference scan above are the safety, and a run
 *  cut short simply leaves the rest for the next one. */
export async function cleanupOrphanUploads(dryRun = false): Promise<{
  scanned: number; orphans: number; deleted: number; dry_run: boolean;
}> {
  const db = await getDb();
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const media = env.MEDIA as R2Like | undefined;
  if (!media) throw new Error("Media storage unavailable");
  const referenced = new Set<string>();
  for (const q of ORPHAN_REFERENCE_QUERIES) {
    const rows = await db.prepare(q).all<{ u: string }>();
    for (const r of rows.results ?? []) {
      for (const key of extractMediaKeys(r.u ?? "")) referenced.add(key);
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

/** Upload refusal with the HTTP status the human route answers;
 *  MCP maps it to its error envelope. One door, one message. */
export class UploadError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface StoreUploadInput {
  userId: string;
  isStaff: boolean;
  filename: string;
  mime: string;
  size: number;
  /** First 64 KB, read from the file itself — magic bytes,
   *  canonical type and image dimensions come from here, never
   *  from client metadata. */
  head: Uint8Array;
  /** Stream (human route) or bytes (MCP base64). */
  data: ReadableStream | Uint8Array;
  duration?: number;
  /** Injectable seams for behavior tests. */
  media?: {
    put: (k: string, v: unknown, o: unknown) => Promise<unknown>;
    delete: (k: string) => Promise<unknown>;
  };
  record?: typeof recordUpload;
  quotaExceeded?: typeof uploadQuotaExceeded;
}

/** THE upload door (operator Fase 10): human route and MCP
 *  upload_asset are thin consumers of this one owner — spec,
 *  staff/member caps, magic bytes, member daily quota, R2 put,
 *  dimensions, record-or-remove. Member quota applies to members
 *  on BOTH surfaces; staff caps follow gate.view on both. */
export async function storeUpload(input: StoreUploadInput): Promise<{
  url: string; size: number; kind: UploadKind; mime: string;
  name: string; width?: number; height?: number; duration?: number;
}> {
  const { filename, mime } = input;
  // SVG is rejected outright (contract 2026-12-22): it never
  // rendered on our surfaces and does not survive email/OG.
  if (mime === "image/svg+xml" || /\.svg$/i.test(filename))
    throw new UploadError(400,
      "SVG uploads are not supported — use PNG, JPG, WebP or GIF instead.");
  const spec = uploadSpecForMime(mime);
  if (!spec)
    throw new UploadError(400,
      "That file type is not supported — images, MP4/WebM video, MP3/M4A/OGG audio, PDF, PPT/Word/Excel or ZIP.");
  const capBytes = uploadCapBytes(spec, input.isStaff);
  if (capBytes === null)
    throw new UploadError(403, spec.kind === "video"
      ? "Video files are staff-only — paste a YouTube, Vimeo or Loom link instead."
      : `${UPLOAD_KIND_LABEL[spec.kind]} are staff-only.`);
  if (input.size === 0) throw new UploadError(400, "That file is empty.");
  if (input.size > capBytes)
    throw new UploadError(400, `Max ${Math.round(capBytes / 1024 / 1024)} MB`);
  if (!matchesMagicBytes(input.head, mime))
    throw new UploadError(400, "File content does not match its type.");
  const canonical = canonicalUploadMime(spec, input.head);
  if (!input.isStaff) {
    const quota = input.quotaExceeded ?? uploadQuotaExceeded;
    if (await quota(input.userId, input.size, spec.kind))
      throw new UploadError(429,
        "Daily upload limit reached (20 files / 50 MB)");
  }
  let media = input.media;
  if (!media) {
    const { env } = (await import("virtual:emdash/env")) as {
      env: Record<string, unknown>;
    };
    media = env.MEDIA as StoreUploadInput["media"];
  }
  if (!media) throw new UploadError(500, "Media storage unavailable");
  const name = sanitizeDownloadName(filename || `upload.${spec.ext}`);
  const key = `community/${crypto.randomUUID()}.${spec.ext}`;
  try {
    await media.put(key, input.data, {
      httpMetadata: {
        contentType: canonical,
        ...(spec.kind === "file"
          ? { contentDisposition: spec.ext === "pdf"
              ? `inline; filename="${name}"`
              : `attachment; filename="${name}"` } : {}),
      },
    });
  } catch {
    throw new UploadError(500, "Media storage unavailable");
  }
  const dims = spec.kind === "image"
    ? imageDimensions(input.head, canonical) : null;
  const meta = {
    kind: spec.kind, mime: canonical, name,
    width: dims?.width, height: dims?.height,
    duration: input.duration,
  };
  try {
    await (input.record ?? recordUpload)(key, input.userId, input.size, meta);
  } catch {
    // Honest failure: an unrecorded upload would leak quota and
    // orphan accounting, so remove the object and fail.
    await media.delete(key).catch(() => {});
    throw new UploadError(500,
      "Upload could not be recorded — please try again.");
  }
  return { url: `/api/community/media/${key}`, size: input.size, ...meta };
}
