// Contract 4 ban-evasion signals: hashed email / IP-velocity evidence
// routed to the moderation review queue. NEVER an auto-ban: a signal
// flags the member (posts/comments hold for review) and a human decides.
// Raw emails/IPs are not stored here — only domain-separated SHA-256
// hashes. Set COMMUNITY_HASH_SECRET (env secret) to HMAC-style pepper
// the hashes; rotating it orphans old hashes (signals simply stop
// matching), it never breaks joins.
import { COMMUNITY_ID } from "./constants";
import { canRoleNumber } from "./capability";
import { getDb, logAdmin } from "./store";

/** Canonical email for matching: lowercase, +tag stripped, Gmail dots
 *  removed and googlemail folded — the usual ban-dodge spellings. */
export function canonicalEmail(raw: string | null | undefined): string {
  const email = (raw ?? "").trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1) return "";
  let local = email.slice(0, at).split("+")[0];
  let domain = email.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return local && domain ? `${local}@${domain}` : "";
}

const sha256Hex = async (text: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

async function hashSecret(): Promise<string> {
  try {
    const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
    return typeof env.COMMUNITY_HASH_SECRET === "string" ? env.COMMUNITY_HASH_SECRET : "";
  } catch { return ""; }
}
export async function emailHash(email: string | null | undefined, secret = ""): Promise<string> {
  const canon = canonicalEmail(email);
  if (!canon) return "";
  return sha256Hex(`sdq-email-v1:${secret}:${canon}`);
}
export async function ipHash(ip: string | null | undefined, secret = ""): Promise<string> {
  const value = (ip ?? "").trim().toLowerCase();
  if (!value || value === "unknown") return "";
  return sha256Hex(`sdq-ip-v1:${secret}:${value}`);
}

export const IP_VELOCITY_DISTINCT_USERS = 4; // >=4 accounts, same IP, 1h
export const IP_VELOCITY_WINDOW_MS = 3600_000;

export interface ReviewSignal {
  id: string; user_id: string; author_name: string; signal_type: string;
  detail: string; status: string; created_at: string;
}

async function openSignal(userId: string, type: string, detail: string): Promise<boolean> {
  const db = await getDb();
  // One open signal per (member, type): repeat joins refresh nothing and
  // never stack queue noise. Dismissed signals may re-open on new evidence.
  const existing = await db.prepare(
    "SELECT id FROM community_review_signals WHERE community_id = ? AND user_id = ? AND signal_type = ? AND status = 'open'",
  ).bind(COMMUNITY_ID, userId, type).first<{ id: string }>().catch(() => null);
  if (existing) return false;
  await db.prepare(
    `INSERT INTO community_review_signals (id, community_id, user_id, signal_type, detail, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?)`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, userId, type, detail.slice(0, 300), new Date().toISOString()).run();
  await db.prepare(
    "UPDATE community_memberships SET evasion_review = 1 WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).run().catch(() => {});
  return true;
}

/**
 * Record a join attempt's identity signal and evaluate evasion evidence.
 * Called from the join POST (the only explicit-join door). Best-effort:
 * a signal failure must never block a legitimate join.
 * Returns the signal types opened (for tests/logging; UI reads the queue).
 */
export async function recordJoinSignal(user: { id: string; email?: string | null; role?: number }, ip: string): Promise<string[]> {
  if (canRoleNumber(user.role, "gate.view")) return [];
  try {
    const db = await getDb();
    const secret = await hashSecret();
    const [eh, ih] = await Promise.all([emailHash(user.email, secret), ipHash(ip, secret)]);
    if (!eh && !ih) return [];
    const now = new Date();
    // Dedupe refreshes: same account+IP inside 10 minutes is one attempt.
    const recent = await db.prepare(
      `SELECT id FROM community_identity_signals
       WHERE community_id = ? AND user_id = ? AND ip_hash = ? AND created_at > ?`,
    ).bind(COMMUNITY_ID, user.id, ih, new Date(now.getTime() - 600_000).toISOString())
      .first<{ id: string }>().catch(() => null);
    if (!recent) {
      await db.prepare(
        `INSERT INTO community_identity_signals (id, community_id, user_id, email_hash, ip_hash, kind, created_at)
         VALUES (?, ?, ?, ?, ?, 'join', ?)`,
      ).bind(crypto.randomUUID(), COMMUNITY_ID, user.id, eh, ih, now.toISOString()).run();
    }
    const opened: string[] = [];
    // Banned-account match: same canonical email or same IP as a ban
    // tombstone (kind='ban' only — removed members may rejoin openly).
    if (eh) {
      const hit = await db.prepare(
        `SELECT user_id FROM community_bans
         WHERE community_id = ? AND kind = 'ban' AND email_hash = ? AND user_id != ?
           AND (expires_at IS NULL OR expires_at > ?) LIMIT 1`,
      ).bind(COMMUNITY_ID, eh, user.id, now.toISOString()).first<{ user_id: string }>().catch(() => null);
      if (hit && await openSignal(user.id, "banned_email_match",
        "Join email matches a banned account (canonical hash). Review before trusting; not auto-banned."))
        opened.push("banned_email_match");
    }
    if (ih) {
      const hit = await db.prepare(
        `SELECT user_id FROM community_bans
         WHERE community_id = ? AND kind = 'ban' AND ip_hash = ? AND user_id != ?
           AND (expires_at IS NULL OR expires_at > ?) LIMIT 1`,
      ).bind(COMMUNITY_ID, ih, user.id, now.toISOString()).first<{ user_id: string }>().catch(() => null);
      if (hit && await openSignal(user.id, "banned_ip_match",
        "Join IP matches a banned account's join IP (hash). Shared IPs happen — review, not auto-ban."))
        opened.push("banned_ip_match");
      // IP velocity: many distinct accounts joining from one IP quickly.
      const vel = await db.prepare(
        `SELECT COUNT(DISTINCT user_id) AS n FROM community_identity_signals
         WHERE community_id = ? AND ip_hash = ? AND created_at > ?`,
      ).bind(COMMUNITY_ID, ih, new Date(now.getTime() - IP_VELOCITY_WINDOW_MS).toISOString())
        .first<{ n: number }>().catch(() => null);
      if ((vel?.n ?? 0) >= IP_VELOCITY_DISTINCT_USERS
        && await openSignal(user.id, "ip_velocity",
          `${vel!.n} distinct accounts joined from this IP within 1 hour. Review for a signup wave.`))
        opened.push("ip_velocity");
    }
    return opened;
  } catch {
    return [];
  }
}

/** Capture ban tombstone hashes from the member's email + latest join IP. */
export async function banHashesFor(userId: string): Promise<{ email_hash: string; ip_hash: string }> {
  try {
    const db = await getDb();
    const [member, signal] = await Promise.all([
      db.prepare("SELECT email FROM community_memberships WHERE community_id = ? AND user_id = ?")
        .bind(COMMUNITY_ID, userId).first<{ email: string }>().catch(() => null),
      db.prepare(
        `SELECT email_hash, ip_hash FROM community_identity_signals
         WHERE community_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1`,
      ).bind(COMMUNITY_ID, userId).first<{ email_hash: string; ip_hash: string }>().catch(() => null),
    ]);
    const secret = await hashSecret();
    return {
      email_hash: signal?.email_hash || await emailHash(member?.email, secret),
      ip_hash: signal?.ip_hash || "",
    };
  } catch { return { email_hash: "", ip_hash: "" }; }
}

export async function listReviewSignals(limit = 50): Promise<ReviewSignal[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT s.id, s.user_id, COALESCE(p.display_name, '') AS author_name,
            s.signal_type, s.detail, s.status, s.created_at
     FROM community_review_signals s
     LEFT JOIN community_profiles p ON p.user_id = s.user_id
     WHERE s.community_id = ? AND s.status = 'open'
     ORDER BY s.created_at ASC LIMIT ?`,
  ).bind(COMMUNITY_ID, Math.min(200, Math.max(1, limit))).all<ReviewSignal>().catch(() => ({ results: [] as ReviewSignal[] }));
  return rows.results ?? [];
}

export async function openSignalCount(): Promise<number> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM community_review_signals WHERE community_id = ? AND status = 'open'",
  ).bind(COMMUNITY_ID).first<{ n: number }>().catch(() => null);
  return row?.n ?? 0;
}

/** Dismiss (human reviewed, member is fine): clears the hold flag when no
 *  other open signal remains. Banning stays a separate explicit act. */
export async function resolveReviewSignal(id: string, actor: string, reason = ""): Promise<{ ok: boolean }> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT user_id, signal_type FROM community_review_signals WHERE id = ? AND community_id = ? AND status = 'open'",
  ).bind(id, COMMUNITY_ID).first<{ user_id: string; signal_type: string }>().catch(() => null);
  if (!row) return { ok: false };
  await db.prepare(
    "UPDATE community_review_signals SET status = 'dismissed', resolved_by = ?, resolved_at = ? WHERE id = ?",
  ).bind(actor, new Date().toISOString(), id).run();
  const remaining = await openSignalCountFor(row.user_id);
  if (remaining === 0) {
    await db.prepare(
      "UPDATE community_memberships SET evasion_review = 0 WHERE community_id = ? AND user_id = ?",
    ).bind(COMMUNITY_ID, row.user_id).run().catch(() => {});
  }
  await logAdmin(actor, "evasion.signal-dismissed", row.user_id, row.signal_type, reason);
  return { ok: true };
}
async function openSignalCountFor(userId: string): Promise<number> {
  const db = await getDb();
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM community_review_signals WHERE community_id = ? AND user_id = ? AND status = 'open'",
  ).bind(COMMUNITY_ID, userId).first<{ n: number }>().catch(() => null);
  return row?.n ?? 0;
}
