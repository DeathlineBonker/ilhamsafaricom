// The one door to community data (data layer B: plugin-owned D1 tables).
// Astro pages and plugin routes both go through here; no SQL anywhere else.
import { COMMUNITY_ID } from "./constants";
import type { Community, CommunitySummary, CommunityUpdate, MemberRow } from "./rules";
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
    .prepare("SELECT id, slug, name, description, visibility FROM community WHERE slug = ?")
    .bind(slug)
    .first<Community>();
}

export interface MemberIdentity {
  id: string;
  email?: string | null;
  name?: string | null;
}

// Idempotent: joining twice, or a team account opening the community, keeps one row.
// Team accounts are members too (staff role only adds admin surfaces).
export async function ensureMember(communityId: string, user: MemberIdentity): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT OR IGNORE INTO community_memberships (id, community_id, user_id, email, status, joined_at)
       VALUES (?, ?, ?, ?, 'active', ?)`,
    )
    .bind(`${communityId}:${user.id}`, communityId, user.id, user.email ?? "", now)
    .run();
  await db
    .prepare(
      `INSERT OR IGNORE INTO community_profiles (user_id, display_name, updated_at) VALUES (?, ?, ?)`,
    )
    .bind(user.id, user.name ?? "", now)
    .run();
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
    .prepare("SELECT id, slug, name, description, visibility FROM community WHERE id = ?")
    .bind(COMMUNITY_ID)
    .first<Community>();
  if (!community) throw new Error("Community is not set up yet");
  const members = await db
    .prepare(
      `SELECT m.user_id, m.email, COALESCE(p.display_name, '') AS display_name, m.status, m.joined_at, m.tier
       FROM community_memberships m
       LEFT JOIN community_profiles p ON p.user_id = m.user_id
       WHERE m.community_id = ?
       ORDER BY m.joined_at ASC
       LIMIT 200`,
    )
    .bind(COMMUNITY_ID)
    .all<MemberRow>();
  return {
    community,
    member_count: await countMembers(COMMUNITY_ID),
    members: members.results ?? [],
  };
}

export async function updateCommunity(update: CommunityUpdate): Promise<CommunitySummary> {
  const db = await getDb();
  await db
    .prepare("UPDATE community SET name = ?, description = ?, updated_at = ? WHERE id = ?")
    .bind(update.name, update.description, new Date().toISOString(), COMMUNITY_ID)
    .run();
  return getSummary();
}
