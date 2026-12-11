// One data-access door for the community_* tables (data layer B).
// Astro pages import this server-side directly; admin goes through plugin
// routes. D1 binding comes from virtual:emdash/env, like email-inbox-store.
import {
  DEFAULT_COMMUNITY_NAME,
  DEFAULT_TIER_ID,
  INVITE_ERROR_EMAIL_MISMATCH,
  INVITE_ERROR_EXHAUSTED,
  INVITE_ERROR_EXPIRED,
  INVITE_ERROR_INACTIVE,
  INVITE_ERROR_INVALID_CODE,
  INVITE_ERROR_NOT_FOUND,
  MEMBERSHIP_STATUS_ACTIVE,
  SETTING_COMMUNITY_DESCRIPTION,
  SETTING_COMMUNITY_NAME,
  SETTING_VISIBILITY,
  VISIBILITY_PRIVATE,
  VISIBILITY_PUBLIC,
} from "./constants";
import {
  generateInviteCode,
  isValidInviteCode,
  normalizeEmail,
  type CommunitySettings,
  type InviteRecord,
  type MemberListItem,
  type MembershipRecord,
  type OverrideRecord,
  type ProfileRecord,
  type TabRecord,
  type TierRecord,
} from "./rules";
import { ensureSchema, type D1DatabaseLike } from "./schema";

const getDb = async (): Promise<D1DatabaseLike> => {
  const { env } = (await import("virtual:emdash/env")) as unknown as { env: { DB: D1DatabaseLike } };
  if (!env?.DB) throw new Error("Community storage binding (DB) is unavailable");
  await ensureSchema(env.DB);
  return env.DB;
};

export interface CommunityUser {
  id: string;
  email: string;
  name?: string | null;
  role?: number;
}

// ---------- Row mappers ----------

type Row = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" ? value : Number(value ?? 0));
const bool = (value: unknown) => num(value) === 1;
const nullableNum = (value: unknown) => (value === null || value === undefined ? null : num(value));

const toTier = (row: Row): TierRecord => ({
  id: str(row.id),
  name: str(row.name),
  rank: num(row.rank),
  description: str(row.description),
  priceLabel: str(row.price_label),
  isDefault: bool(row.is_default),
  active: bool(row.active),
  createdAt: num(row.created_at),
  updatedAt: num(row.updated_at),
});

const toTab = (row: Row): TabRecord => ({
  id: str(row.id),
  slug: str(row.slug),
  label: str(row.label),
  sortOrder: num(row.sort_order),
  minTierRank: num(row.min_tier_rank),
  enabled: bool(row.enabled),
});

const toMembership = (row: Row): MembershipRecord => ({
  userId: str(row.user_id),
  tierId: str(row.tier_id),
  level: num(row.level),
  points: num(row.points),
  trusted: bool(row.trusted),
  status: str(row.status),
  joinedAt: num(row.joined_at),
  updatedAt: num(row.updated_at),
});

const toProfile = (row: Row): ProfileRecord => ({
  userId: str(row.user_id),
  displayName: str(row.display_name),
  bio: str(row.bio),
  avatarUrl: str(row.avatar_url),
  timezone: str(row.timezone),
  updatedAt: num(row.updated_at),
});

const toOverride = (row: Row): OverrideRecord => ({
  id: str(row.id),
  userId: str(row.user_id),
  targetType: str(row.target_type),
  targetId: str(row.target_id),
  grantedBy: str(row.granted_by),
  createdAt: num(row.created_at),
});

const toInvite = (row: Row): InviteRecord => ({
  id: str(row.id),
  code: str(row.code),
  tierId: str(row.tier_id),
  email: typeof row.email === "string" ? row.email : null,
  maxUses: nullableNum(row.max_uses),
  usedCount: num(row.used_count),
  active: bool(row.active),
  expiresAt: nullableNum(row.expires_at),
  createdBy: str(row.created_by),
  sentAt: nullableNum(row.sent_at),
  createdAt: num(row.created_at),
});

// ---------- Settings ----------

export async function getSettings(): Promise<CommunitySettings> {
  const db = await getDb();
  const { results } = await db.prepare(`SELECT key, value FROM community_settings`).all<Row>();
  const map = new Map((results ?? []).map((row) => [str(row.key), str(row.value)]));
  return {
    visibility:
      map.get(SETTING_VISIBILITY) === VISIBILITY_PRIVATE ? VISIBILITY_PRIVATE : VISIBILITY_PUBLIC,
    communityName: map.get(SETTING_COMMUNITY_NAME) || DEFAULT_COMMUNITY_NAME,
    communityDescription: map.get(SETTING_COMMUNITY_DESCRIPTION) ?? "",
  };
}

export async function setSetting(key: string, value: string): Promise<void> {
  const db = await getDb();
  await db
    .prepare(
      `INSERT INTO community_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .bind(key, value)
    .run();
}

// ---------- Tiers & tabs ----------

export async function listTiers(): Promise<TierRecord[]> {
  const db = await getDb();
  const { results } = await db
    .prepare(`SELECT * FROM community_tiers ORDER BY rank ASC, created_at ASC`)
    .all<Row>();
  return (results ?? []).map(toTier);
}

export interface TierUpsertInput {
  id?: string;
  name: string;
  rank: number;
  description?: string;
  priceLabel?: string;
  isDefault?: boolean;
  active?: boolean;
}

export async function upsertTier(input: TierUpsertInput): Promise<TierRecord> {
  const db = await getDb();
  const now = Date.now();
  const id = input.id ?? crypto.randomUUID();
  const statements = [];
  if (input.isDefault) {
    statements.push(db.prepare(`UPDATE community_tiers SET is_default = 0 WHERE id != ?`).bind(id));
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO community_tiers
          (id, name, rank, description, price_label, is_default, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, rank = excluded.rank, description = excluded.description,
          price_label = excluded.price_label, is_default = excluded.is_default,
          active = excluded.active, updated_at = excluded.updated_at`,
      )
      .bind(
        id,
        input.name,
        input.rank,
        input.description ?? "",
        input.priceLabel ?? "",
        input.isDefault ? 1 : 0,
        input.active === false ? 0 : 1,
        now,
        now,
      ),
  );
  await db.batch(statements);
  const row = await db.prepare(`SELECT * FROM community_tiers WHERE id = ?`).bind(id).first<Row>();
  if (!row) throw new Error("Tier upsert failed");
  return toTier(row);
}

export async function listTabs(): Promise<TabRecord[]> {
  const db = await getDb();
  const { results } = await db
    .prepare(`SELECT * FROM community_tabs ORDER BY sort_order ASC, slug ASC`)
    .all<Row>();
  return (results ?? []).map(toTab);
}

export interface TabUpdateInput {
  id: string;
  label?: string;
  sortOrder?: number;
  minTierRank?: number;
  enabled?: boolean;
}

export async function updateTab(input: TabUpdateInput): Promise<TabRecord | null> {
  const db = await getDb();
  const current = await db
    .prepare(`SELECT * FROM community_tabs WHERE id = ?`)
    .bind(input.id)
    .first<Row>();
  if (!current) return null;
  const tab = toTab(current);
  await db
    .prepare(
      `UPDATE community_tabs SET label = ?, sort_order = ?, min_tier_rank = ?, enabled = ?
       WHERE id = ?`,
    )
    .bind(
      input.label ?? tab.label,
      input.sortOrder ?? tab.sortOrder,
      input.minTierRank ?? tab.minTierRank,
      (input.enabled ?? tab.enabled) ? 1 : 0,
      input.id,
    )
    .run();
  const row = await db
    .prepare(`SELECT * FROM community_tabs WHERE id = ?`)
    .bind(input.id)
    .first<Row>();
  return row ? toTab(row) : null;
}

// ---------- Memberships & profiles ----------

export async function getMembership(userId: string): Promise<MembershipRecord | null> {
  const db = await getDb();
  const row = await db
    .prepare(`SELECT * FROM community_memberships WHERE user_id = ?`)
    .bind(userId)
    .first<Row>();
  return row ? toMembership(row) : null;
}

async function defaultTierId(db: D1DatabaseLike): Promise<string> {
  const row = await db
    .prepare(
      `SELECT id FROM community_tiers WHERE is_default = 1 AND active = 1 ORDER BY rank ASC LIMIT 1`,
    )
    .first<Row>();
  return row ? str(row.id) : DEFAULT_TIER_ID;
}

/**
 * Idempotently creates membership (default tier) + profile for an
 * authenticated EmDash user. Applies to every role, staff included
 * (team-as-member). Safe to call on every community page load.
 */
export async function ensureMembership(
  user: CommunityUser,
): Promise<{ membership: MembershipRecord; profile: ProfileRecord }> {
  const db = await getDb();
  const now = Date.now();
  const tierId = await defaultTierId(db);
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO community_memberships
          (user_id, tier_id, level, points, trusted, status, joined_at, updated_at)
         VALUES (?, ?, 1, 0, 0, ?, ?, ?)`,
      )
      .bind(user.id, tierId, MEMBERSHIP_STATUS_ACTIVE, now, now),
    db
      .prepare(
        `INSERT OR IGNORE INTO community_profiles
          (user_id, display_name, bio, avatar_url, timezone, updated_at)
         VALUES (?, ?, '', '', '', ?)`,
      )
      .bind(user.id, user.name ?? "", now),
  ]);
  const membershipRow = await db
    .prepare(`SELECT * FROM community_memberships WHERE user_id = ?`)
    .bind(user.id)
    .first<Row>();
  const profileRow = await db
    .prepare(`SELECT * FROM community_profiles WHERE user_id = ?`)
    .bind(user.id)
    .first<Row>();
  if (!membershipRow || !profileRow) throw new Error("Membership ensure failed");
  return { membership: toMembership(membershipRow), profile: toProfile(profileRow) };
}

export async function listMembers(): Promise<MemberListItem[]> {
  const db = await getDb();
  // Read-only join into EmDash's users table for email/name/role; the
  // community never writes there.
  const { results } = await db
    .prepare(
      `SELECT m.user_id, u.email, u.name, u.role, m.tier_id,
              t.name AS tier_name, t.rank AS tier_rank,
              m.level, m.points, m.trusted, m.status, m.joined_at
       FROM community_memberships m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN community_tiers t ON t.id = m.tier_id
       ORDER BY m.joined_at ASC`,
    )
    .all<Row>();
  return (results ?? []).map((row) => ({
    userId: str(row.user_id),
    email: str(row.email),
    name: str(row.name),
    role: num(row.role),
    tierId: str(row.tier_id),
    tierName: str(row.tier_name),
    tierRank: num(row.tier_rank),
    level: num(row.level),
    points: num(row.points),
    trusted: bool(row.trusted),
    status: str(row.status),
    joinedAt: num(row.joined_at),
  }));
}

export async function setMemberTier(userId: string, tierId: string): Promise<boolean> {
  const db = await getDb();
  const tier = await db.prepare(`SELECT id FROM community_tiers WHERE id = ?`).bind(tierId).first<Row>();
  if (!tier) return false;
  const result = await db
    .prepare(`UPDATE community_memberships SET tier_id = ?, updated_at = ? WHERE user_id = ?`)
    .bind(tierId, Date.now(), userId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function countMembers(): Promise<number> {
  const db = await getDb();
  const row = await db
    .prepare(`SELECT COUNT(*) AS total FROM community_memberships WHERE status = ?`)
    .bind(MEMBERSHIP_STATUS_ACTIVE)
    .first<Row>();
  return row ? num(row.total) : 0;
}

// ---------- Overrides ----------

export async function listOverrides(userId?: string): Promise<OverrideRecord[]> {
  const db = await getDb();
  const { results } = userId
    ? await db
        .prepare(`SELECT * FROM community_overrides WHERE user_id = ? ORDER BY created_at ASC`)
        .bind(userId)
        .all<Row>()
    : await db
        .prepare(`SELECT * FROM community_overrides ORDER BY created_at DESC LIMIT 200`)
        .all<Row>();
  return (results ?? []).map(toOverride);
}

export async function grantOverride(input: {
  userId: string;
  targetType: string;
  targetId: string;
  grantedBy: string;
}): Promise<OverrideRecord> {
  const db = await getDb();
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT OR IGNORE INTO community_overrides
        (id, user_id, target_type, target_id, granted_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, input.userId, input.targetType, input.targetId, input.grantedBy, Date.now())
    .run();
  const row = await db
    .prepare(
      `SELECT * FROM community_overrides
       WHERE user_id = ? AND target_type = ? AND target_id = ?`,
    )
    .bind(input.userId, input.targetType, input.targetId)
    .first<Row>();
  if (!row) throw new Error("Override grant failed");
  return toOverride(row);
}

export async function revokeOverride(id: string): Promise<boolean> {
  const db = await getDb();
  const result = await db.prepare(`DELETE FROM community_overrides WHERE id = ?`).bind(id).run();
  return (result.meta?.changes ?? 0) > 0;
}

// ---------- Invites ----------

export interface InviteCreateInput {
  tierId: string;
  email?: string | null;
  maxUses?: number | null;
  expiresAt?: number | null;
  createdBy: string;
}

export async function createInvite(input: InviteCreateInput): Promise<InviteRecord> {
  const db = await getDb();
  const id = crypto.randomUUID();
  const code = generateInviteCode();
  await db
    .prepare(
      `INSERT INTO community_invite_links
        (id, code, tier_id, email, max_uses, used_count, active, expires_at, created_by, sent_at, created_at)
       VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?, NULL, ?)`,
    )
    .bind(
      id,
      code,
      input.tierId,
      input.email ? normalizeEmail(input.email) : null,
      input.maxUses ?? null,
      input.expiresAt ?? null,
      input.createdBy,
      Date.now(),
    )
    .run();
  const row = await db
    .prepare(`SELECT * FROM community_invite_links WHERE id = ?`)
    .bind(id)
    .first<Row>();
  if (!row) throw new Error("Invite create failed");
  return toInvite(row);
}

export async function listInvites(): Promise<InviteRecord[]> {
  const db = await getDb();
  const { results } = await db
    .prepare(`SELECT * FROM community_invite_links ORDER BY created_at DESC LIMIT 200`)
    .all<Row>();
  return (results ?? []).map(toInvite);
}

export async function revokeInvite(id: string): Promise<boolean> {
  const db = await getDb();
  const result = await db
    .prepare(`UPDATE community_invite_links SET active = 0 WHERE id = ?`)
    .bind(id)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function markInviteSent(id: string): Promise<void> {
  const db = await getDb();
  await db
    .prepare(`UPDATE community_invite_links SET sent_at = ? WHERE id = ?`)
    .bind(Date.now(), id)
    .run();
}

export type RedeemInviteResult =
  | { ok: true; tierId: string }
  | { ok: false; error: string };

/**
 * Redeems an invite for an authenticated user: applies the invite's tier to
 * their membership (new or existing member) and increments used_count.
 * Email-bound invites only redeem for the matching account email.
 */
export async function redeemInvite(code: string, user: CommunityUser): Promise<RedeemInviteResult> {
  if (!isValidInviteCode(code)) return { ok: false, error: INVITE_ERROR_INVALID_CODE };
  const db = await getDb();
  const row = await db
    .prepare(`SELECT * FROM community_invite_links WHERE code = ?`)
    .bind(code)
    .first<Row>();
  if (!row) return { ok: false, error: INVITE_ERROR_NOT_FOUND };
  const invite = toInvite(row);
  if (!invite.active) return { ok: false, error: INVITE_ERROR_INACTIVE };
  if (invite.expiresAt !== null && invite.expiresAt <= Date.now()) {
    return { ok: false, error: INVITE_ERROR_EXPIRED };
  }
  if (invite.maxUses !== null && invite.usedCount >= invite.maxUses) {
    return { ok: false, error: INVITE_ERROR_EXHAUSTED };
  }
  if (invite.email && normalizeEmail(user.email) !== invite.email) {
    return { ok: false, error: INVITE_ERROR_EMAIL_MISMATCH };
  }
  await ensureMembership(user);
  // Guard the increment so concurrent redemptions cannot exceed max_uses.
  const claimed = await db
    .prepare(
      `UPDATE community_invite_links SET used_count = used_count + 1
       WHERE id = ? AND active = 1 AND (max_uses IS NULL OR used_count < max_uses)`,
    )
    .bind(invite.id)
    .run();
  if ((claimed.meta?.changes ?? 0) === 0) return { ok: false, error: INVITE_ERROR_EXHAUSTED };
  await db
    .prepare(`UPDATE community_memberships SET tier_id = ?, updated_at = ? WHERE user_id = ?`)
    .bind(invite.tierId, Date.now(), user.id)
    .run();
  return { ok: true, tierId: invite.tierId };
}

// ---------- Member context ----------

export interface MemberContext {
  membership: MembershipRecord;
  profile: ProfileRecord;
  tier: TierRecord | null;
  overrides: OverrideRecord[];
}

/** Ensures membership, then returns everything entitlement checks need. */
export async function getMemberContext(user: CommunityUser): Promise<MemberContext> {
  const { membership, profile } = await ensureMembership(user);
  const db = await getDb();
  const tierRow = await db
    .prepare(`SELECT * FROM community_tiers WHERE id = ?`)
    .bind(membership.tierId)
    .first<Row>();
  const overrides = await listOverrides(user.id);
  return {
    membership,
    profile,
    tier: tierRow ? toTier(tierRow) : null,
    overrides,
  };
}
