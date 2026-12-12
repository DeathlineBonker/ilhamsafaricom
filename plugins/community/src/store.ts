// The one door to community data (data layer B: plugin-owned D1 tables).
// Astro pages and plugin routes both go through here; no SQL anywhere else.
import { COMMUNITY_ID } from "./constants";
import { autoJoinAllowed, writeAllowed, type Community, type CommunitySummary, type CommunityUpdate } from "./rules";
import { ensureSchema, type D1DatabaseLike } from "./schema";

export const getDb = async (): Promise<D1DatabaseLike> => {
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const db = env.DB as D1DatabaseLike | undefined;
  if (!db) throw new Error("Community storage binding (DB) is unavailable");
  await ensureSchema(db);
  return db;
};

export async function getCommunityBySlug(slug: string): Promise<Community | null> {
  const db = await getDb();
  return db
    .prepare("SELECT id, slug, name, description, visibility, cover_url, join_mode, moderation_default FROM community WHERE slug = ?")
    .bind(slug)
    .first<Community>();
}

export interface MemberIdentity {
  id: string;
  email?: string | null;
  name?: string | null;
  role?: number;
}

export async function membershipStatus(communityId: string, userId: string): Promise<string | null> {
  const db = await getDb();
  const row = await db
    .prepare("SELECT status FROM community_memberships WHERE community_id = ? AND user_id = ?")
    .bind(communityId, userId)
    .first<{ status: string }>();
  return row?.status ?? null;
}

/** P0: every member write goes through here. Staff bypass; everyone else
 *  needs an ACTIVE membership row (banned/left/non-member all blocked). */
export async function assertActiveMember(user: { id: string; role?: number }): Promise<void> {
  if ((user.role ?? 0) >= 20) return;
  const status = await membershipStatus(COMMUNITY_ID, user.id);
  if (!writeAllowed(user.role ?? 0, status))
    throw new Error("Your membership is not active.");
}

// Idempotent membership creation, gated (P0): opening a tab auto-joins
// ONLY a public+open community. Private/invite-only requires explicitJoin
// (the /join flow after invite validation); staff always ensure.
// Returns the membership status, or null when no membership was created.
// Never reactivates an existing banned/left row.
export async function ensureMember(
  communityId: string,
  user: MemberIdentity,
  opts: { explicitJoin?: boolean } = {},
): Promise<string | null> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT c.visibility, c.join_mode, m.status AS status
     FROM community c
     LEFT JOIN community_memberships m ON m.community_id = c.id AND m.user_id = ?
     WHERE c.id = ?`,
  ).bind(user.id, communityId).first<{ visibility: string; join_mode: string; status: string | null }>();
  if (!row) return null;
  const now = new Date().toISOString();
  if (row.status) {
    // Existing member (any status): keep staff_role/profile truthful only.
    await Promise.all([
      ...(user.role !== undefined
        ? [db.prepare(
            "UPDATE community_memberships SET staff_role = ? WHERE community_id = ? AND user_id = ? AND staff_role <> ?",
          ).bind(user.role, communityId, user.id, user.role).run()]
        : []),
      db.prepare(
        `INSERT OR IGNORE INTO community_profiles (user_id, display_name, updated_at) VALUES (?, ?, ?)`,
      ).bind(user.id, user.name ?? "", now).run(),
    ]);
    return row.status;
  }
  const mayCreate = opts.explicitJoin || (user.role ?? 0) >= 20 || autoJoinAllowed(row);
  if (!mayCreate) return null;
  await Promise.all([
    db.prepare(
      `INSERT OR IGNORE INTO community_memberships (id, community_id, user_id, email, status, joined_at, staff_role)
       VALUES (?, ?, ?, ?, 'active', ?, ?)`,
    ).bind(`${communityId}:${user.id}`, communityId, user.id, user.email ?? "", now, user.role ?? 0).run(),
    db.prepare(
      `INSERT OR IGNORE INTO community_profiles (user_id, display_name, updated_at) VALUES (?, ?, ?)`,
    ).bind(user.id, user.name ?? "", now).run(),
  ]);
  return "active";
}

export async function isMember(communityId: string, userId: string): Promise<boolean> {
  const db = await getDb();
  const row = await db
    .prepare("SELECT 1 AS x FROM community_memberships WHERE community_id = ? AND user_id = ? AND status = 'active'")
    .bind(communityId, userId)
    .first<{ x: number }>();
  return !!row;
}

export async function countMembers(communityId: string): Promise<number> {
  const db = await getDb();
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM community_memberships WHERE community_id = ? AND status = 'active'",
    )
    .bind(communityId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function getSummary(): Promise<CommunitySummary> {
  const db = await getDb();
  const community = await db
    .prepare("SELECT id, slug, name, description, visibility, cover_url, join_mode, moderation_default FROM community WHERE id = ?")
    .bind(COMMUNITY_ID)
    .first<Community>();
  if (!community) throw new Error("Community is not set up yet");
  // Members are listed through members.ts (search/filter/pagination);
  // the summary only carries counts so it stays light at any scale.
  return { community, member_count: await countMembers(COMMUNITY_ID) };
}

export async function updateCommunity(update: CommunityUpdate): Promise<CommunitySummary> {
  const db = await getDb();
  await db
    .prepare(
      `UPDATE community SET name = ?, description = ?,
         visibility = COALESCE(?, visibility), cover_url = COALESCE(?, cover_url),
         join_mode = COALESCE(?, join_mode), moderation_default = COALESCE(?, moderation_default),
         updated_at = ? WHERE id = ?`,
    )
    .bind(
      update.name, update.description, update.visibility ?? null, update.cover_url ?? null,
      update.join_mode ?? null, update.moderation_default ?? null,
      new Date().toISOString(), COMMUNITY_ID,
    )
    .run();
  return getSummary();
}

export async function railData() {
  const db = await getDb();
  const [courses, avatars, admins, members] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM community_courses WHERE community_id = ? AND status = 'published'")
      .bind(COMMUNITY_ID).first<{ n: number }>(),
    db.prepare(
      `SELECT COALESCE(p.display_name, '') AS display_name
       FROM community_memberships m LEFT JOIN community_profiles p ON p.user_id = m.user_id
       WHERE m.community_id = ? AND m.status = 'active' ORDER BY m.joined_at DESC LIMIT 8`,
    ).bind(COMMUNITY_ID).all<{ display_name: string }>(),
    db.prepare(
      `SELECT COUNT(*) AS n FROM community_memberships m
       WHERE m.community_id = ? AND m.status = 'active'
         AND (m.staff_role >= 20 OR m.user_id = (SELECT m2.user_id FROM community_memberships m2
              WHERE m2.community_id = m.community_id AND m2.status = 'active'
              ORDER BY m2.joined_at ASC LIMIT 1))`,
    ).bind(COMMUNITY_ID).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM community_memberships WHERE community_id = ? AND status = 'active'")
      .bind(COMMUNITY_ID).first<{ n: number }>(),
  ]);
  return {
    members: members?.n ?? 0,
    courses: courses?.n ?? 0,
    admins: admins?.n ?? 0,
    avatar_names: (avatars.results ?? []).map((r) => r.display_name),
  };
}

export async function overviewStats() {
  const db = await getDb();
  const one = async (sql: string, ...binds: unknown[]) =>
    (await db.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0;
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  // All independent: one parallel wave instead of 9 sequential round trips.
  const [tierRows, recent, log, memberCount, pendingPosts, pendingComments, courses, activeInvites, joined30d, coursesPublished, visRow] =
    await Promise.all([
      db.prepare("SELECT tier, COUNT(*) AS n FROM community_memberships WHERE community_id = ? AND status = 'active' GROUP BY tier")
        .bind(COMMUNITY_ID).all<{ tier: string; n: number }>(),
      db.prepare(
        `SELECT m.user_id, COALESCE(p.display_name, '') AS display_name, m.email, m.tier, m.joined_at
         FROM community_memberships m LEFT JOIN community_profiles p ON p.user_id = m.user_id
         WHERE m.community_id = ? ORDER BY m.joined_at DESC LIMIT 5`,
      ).bind(COMMUNITY_ID).all<{ user_id: string; display_name: string; email: string; tier: string; joined_at: string }>(),
      adminLogPage(1, ""),
      countMembers(COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_posts WHERE community_id = ? AND status = 'pending' AND deleted_at IS NULL", COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_comments WHERE community_id = ? AND status = 'pending' AND deleted_at IS NULL", COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_courses WHERE community_id = ?", COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_invites WHERE community_id = ? AND status = 'active'", COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_memberships WHERE community_id = ? AND joined_at >= ?", COMMUNITY_ID, since),
      one("SELECT COUNT(*) AS n FROM community_courses WHERE community_id = ? AND status = 'published'", COMMUNITY_ID),
      db.prepare("SELECT visibility FROM community WHERE id = ?").bind(COMMUNITY_ID).first<{ visibility: string }>(),
    ]);
  return {
    member_count: memberCount,
    waiting: pendingPosts + pendingComments,
    courses,
    courses_published: coursesPublished,
    visibility: visRow?.visibility ?? "public",
    active_invites: activeInvites,
    tier_counts: Object.fromEntries((tierRows.results ?? []).map((r) => [r.tier, r.n])),
    recent_members: recent.results ?? [],
    joined_30d: joined30d,
    admin_log: log.entries,
  };
}

// Admin log with human names resolved from profiles/memberships where the
// stored actor/target is a user id; free-text targets pass through.
export async function adminLogPage(page = 1, actionFilter = "") {
  const db = await getDb();
  const where = actionFilter ? "l.community_id = ? AND l.action LIKE ?" : "l.community_id = ?";
  const binds: unknown[] = actionFilter ? [COMMUNITY_ID, `${actionFilter}%`] : [COMMUNITY_ID];
  const totalRow = await db.prepare(`SELECT COUNT(*) AS n FROM community_admin_log l WHERE ${where}`)
    .bind(...binds).first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  const p = Math.max(1, Math.min(page, Math.max(1, Math.ceil(total / 20))));
  const rows = await db.prepare(
    `SELECT l.actor, l.action, l.target, l.created_at,
       COALESCE(ap.display_name, am.email, l.actor) AS actor_name,
       COALESCE(tp.display_name, tm.email, l.target) AS target_name
     FROM community_admin_log l
     LEFT JOIN community_profiles ap ON ap.user_id = l.actor
     LEFT JOIN community_memberships am ON am.user_id = l.actor AND am.community_id = l.community_id
     LEFT JOIN community_profiles tp ON tp.user_id = l.target
     LEFT JOIN community_memberships tm ON tm.user_id = l.target AND tm.community_id = l.community_id
     WHERE ${where} ORDER BY l.created_at DESC LIMIT 20 OFFSET ?`,
  ).bind(...binds, (p - 1) * 20).all();
  return { entries: rows.results ?? [], total, page: p, pages: Math.max(1, Math.ceil(total / 20)) };
}

// Skool parity D: owner = earliest active member (same rule as feed crown).
export async function communityOwner(): Promise<{ user_id: string; display_name: string } | null> {
  const db = await getDb();
  return db.prepare(
    `SELECT m.user_id, COALESCE(p.display_name, '') AS display_name
     FROM community_memberships m LEFT JOIN community_profiles p ON p.user_id = m.user_id
     WHERE m.community_id = ? AND m.status = 'active' ORDER BY m.joined_at ASC LIMIT 1`,
  ).bind(COMMUNITY_ID).first<{ user_id: string; display_name: string }>();
}

export async function viewerMembership(userId: string) {
  const db = await getDb();
  return db.prepare(
    `SELECT tier, joined_at, status,
       (user_id = (SELECT m2.user_id FROM community_memberships m2
        WHERE m2.community_id = community_memberships.community_id AND m2.status = 'active'
        ORDER BY m2.joined_at ASC LIMIT 1)) AS is_owner
     FROM community_memberships WHERE community_id = ? AND user_id = ?`,
  ).bind(COMMUNITY_ID, userId).first<{ tier: string; joined_at: string; status: string; is_owner: number }>();
}

// Leave group (Settings modal): status='left' sticks because ensureMember
// never reactivates an existing row; posts/progress are kept, tier resets.
// Owner cannot leave their own community. Rejoin is explicit via /join.
export async function leaveCommunity(userId: string): Promise<{ ok: boolean; error?: string }> {
  const me = await viewerMembership(userId);
  if (!me || me.status !== "active") return { ok: false, error: "Not a member" };
  if (me.is_owner === 1) return { ok: false, error: "The owner cannot leave their own community" };
  const db = await getDb();
  await db.prepare(
    "UPDATE community_memberships SET status = 'left', tier = 'standard' WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).run();
  return { ok: true };
}

// Explicit rejoin from the join page reactivates a 'left' row only —
// banned memberships are never reactivated here.
export async function reactivateIfLeft(userId: string): Promise<void> {
  const db = await getDb();
  await db.prepare(
    "UPDATE community_memberships SET status = 'active', joined_at = ? WHERE community_id = ? AND user_id = ? AND status = 'left'",
  ).bind(new Date().toISOString(), COMMUNITY_ID, userId).run();
}
