// The one door to community data (data layer B: plugin-owned D1 tables).
// Astro pages and plugin routes both go through here; no SQL anywhere else.
import { COMMUNITY_ID, COMMUNITY_PATH, COMMUNITY_SLUG } from "./constants";
import { canRoleNumber } from "./capability";
import { BRAND_COVER_MAX_BYTES, BRAND_COVER_MAX_HEIGHT, BRAND_COVER_MAX_WIDTH, BRAND_LOGO_MAX_BYTES, BRAND_LOGO_MAX_DIMENSION, autoJoinAllowed, avatarUrlFromIdentity, brandCoverError, brandLogoError, communityLinksJson, levelConfigJson, parseAboutMedia, parseLevelConfig, serializeAboutMedia, writeAllowed, type Community, type CommunitySummary, type CommunityUpdate, type LevelConfig } from "./rules";
import { effectiveTierExpirySql, effectiveTierSql, ensureSchema, ownerUserIdSql, type D1DatabaseLike } from "./schema";
import { normalizeRichBody } from "./portable";
import { purgeMemberCountCaches, purgeShared, sharedCached } from "./shared-cache";
import { notifyEvent, sendWelcome } from "./email";
import { fullDateTime, sha256 } from "../../../src/lib/format";

export const getDb = async (): Promise<D1DatabaseLike> => {
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const db = env.DB as D1DatabaseLike | undefined;
  if (!db) throw new Error("Community storage binding (DB) is unavailable");
  await ensureSchema(db);
  return db;
};

/** Stage D: side effects that must not block the mutation response
 *  (notifications, email enqueue, broadcast, mention notify) run via
 *  the Workers execution context so the isolate stays alive for them.
 *  Astro's Cloudflare adapter exposes it as `locals.cfContext`
 *  (older shapes: `locals.runtime.ctx`). No context (tests, plugin
 *  routes, local dev) falls back to fire-and-forget `void` — same
 *  best-effort semantics these effects already had, never a throw
 *  into the response path. */
export type DeferFn = (promise: Promise<unknown>) => void;
export function defer(locals: unknown, promise: Promise<unknown>): void {
  const p = Promise.resolve(promise).catch(() => {});
  const l = locals as {
    cfContext?: { waitUntil?: (p: Promise<unknown>) => void };
    runtime?: { ctx?: { waitUntil?: (p: Promise<unknown>) => void };
      waitUntil?: (p: Promise<unknown>) => void };
  } | null | undefined;
  const ctx = l?.cfContext ?? l?.runtime?.ctx ?? l?.runtime;
  try {
    if (ctx && typeof ctx.waitUntil === "function") { ctx.waitUntil(p); return; }
  } catch { /* context already closed: fall through to void */ }
  void p;
}
export function makeDefer(locals: unknown): DeferFn {
  return (promise) => defer(locals, promise);
}

/** Admin audit log entry. Lives in store (not members) so tiers.ts can
 *  log entitlement grants without a tiers <-> members import cycle. */
export async function logAdmin(actor: string, action: string, target: string, detail = "", reason = ""): Promise<void> {
  const db = await getDb();
  await db
    .prepare("INSERT INTO community_admin_log (id, community_id, actor, action, target, detail, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), COMMUNITY_ID, actor, action, target, detail, reason.slice(0, 500), new Date().toISOString())
    .run();
}

/** D1 caps bound parameters (~100/query). Chunk every IN(...) list at
 *  90 so bulk/comment queries never die at scale. */
export const BIND_CHUNK = 90;
export function chunkBinds<T>(items: T[], size = BIND_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
/** LT-17: shared-cache part for the community row on the page
 *  render path (page-context, 60s). Every door below that writes
 *  the row purges it, so owner changes land immediately; TTL is
 *  only the backstop for out-of-band edits. Write/API paths keep
 *  reading getCommunityBySlug fresh. */
export function communityCachePart(slug: string = COMMUNITY_SLUG): string {
  return `community:${slug}`;
}

export async function getCommunityBySlug(slug: string): Promise<Community | null> {
  const db = await getDb();
  const community = await db
    .prepare("SELECT id, slug, name, description, description_pt, visibility, cover_url, logo_url, tagline, accent_color, links_json, about_media_json, rules_pt, welcome_message, join_mode, comment_min_level, leaderboard_min_level, posting_gate, raid_mode, quota_standard, quota_premium, quota_vip, referral_enabled, referral_reward_days, watched_words, broadcast_min_interval_hours, recap_weekly_day, recap_weekly_hour, automod_enabled, automod_blocked_domains, automod_hold_shorteners, automod_mention_limit, level_config, owner_user_id FROM community WHERE slug = ?")
    .bind(slug)
    .first<Community>();
  return community ? withDerivedGate(community) : null;
}
/** Stage 8 slice 2: THE door for the owner's level config. Shared-
 *  cached like other viewer-independent parts; updateCommunity purges
 *  "level-config" (+ distribution/community) on save, TTL backstops.
 *  Empty/corrupt stored value = defaults (parseLevelConfig). A
 *  dbOverride (tests) reads that database directly, uncached. */
export async function getLevelConfig(dbOverride?: D1DatabaseLike): Promise<LevelConfig> {
  const load = async () => {
    const db = dbOverride ?? (await getDb());
    const row = await db.prepare("SELECT level_config FROM community WHERE id = ?")
      .bind(COMMUNITY_ID).first<{ level_config: string }>().catch(() => null);
    return parseLevelConfig(row?.level_config);
  };
  return dbOverride ? load() : sharedCached("level-config", load);
}
export function withDerivedGate(c: Community): Community {
  const gate = c.posting_gate ?? "first-post";
  return { ...c, post_min_level: gate==="level2"?2:gate==="level3"?3:0,
    moderation_default: gate==="off"?"none":"first_time" };
}
export interface MemberIdentity {
  id: string;
  email?: string | null;
  name?: string | null;
  role?: number;
  // Profile photo from the auth provider. EmDash locals.user carries
  // `avatarUrl` (Google `picture`); other spellings are read defensively
  // by avatarUrlFromIdentity(). Every membership-door caller passes
  // locals.user straight through, so sync happens centrally here.
  avatarUrl?: string | null;
  avatar_url?: string | null;
  picture?: string | null;
  image?: string | { src?: string | null; url?: string | null } | null;
}

export async function membershipStatus(communityId: string, userId: string, dbOverride?: D1DatabaseLike): Promise<string | null> {
  const db = dbOverride ?? (await getDb());
  const row = await db
    .prepare("SELECT status FROM community_memberships WHERE community_id = ? AND user_id = ?")
    .bind(communityId, userId)
    .first<{ status: string }>();
  return row?.status ?? null;
}

/** P0: every member write goes through here. Staff bypass; everyone else
 *  needs an ACTIVE membership row (banned/left/non-member all blocked). */
export async function banRecord(userId: string): Promise<{ kind: string } | null> {
  try {
    const db = await getDb();
    return await db.prepare(
      `SELECT kind FROM community_bans WHERE community_id = ? AND user_id = ?
       AND (expires_at IS NULL OR expires_at > ?)`,
    ).bind(COMMUNITY_ID, userId, new Date().toISOString()).first<{ kind: string }>();
  } catch { return null; }
}

export async function assertActiveMember(user: { id: string; role?: number }): Promise<void> {
  // A ban/removal tombstone blocks writes even for staff roles: role
  // bypass must never resurrect a banned staff account (Contract 1).
  const [status, ban] = await Promise.all([
    membershipStatus(COMMUNITY_ID, user.id), banRecord(user.id),
  ]);
  if (ban || status === "banned")
    throw new Error("Your membership is not active.");
  if (canRoleNumber(user.role, "gate.view")) return;
  if (!writeAllowed(user.role ?? 0, status))
    throw new Error("Your membership is not active.");
}

// Membership lifecycle, split into four named doors (Tahap 3 §3.4).
// Sign-in IS joining (Henry, 2026-12-17): no second JOIN GROUP
// confirmation. A signed-in person arriving at a public, open
// community becomes an active member automatically — the first
// surface that composes these doors creates the row. Private or
// invite-only communities never auto-join (explicitJoin, the /join
// flow after invite/raid validation, is their only door); staff
// roles are always ensured so Manage/admin surfaces work. Callers
// compose the doors in
// order — membershipGate, syncMemberProfile + claimOwnerIfUnset,
// joinCommunity — passing the gate result through, so the
// steady-state path stays ONE query and zero writes (the old single
// function paid banRecord + 2-3 no-op writes on EVERY page render,
// pure queue time on single-threaded D1). Never reactivates a
// banned/left row; joinCommunity is the only membership creator.

export interface MembershipSnapshot {
  visibility: string;
  join_mode: string;
  owner_user_id: string | null;
  status: string | null;
  ban_kind: string | null;
  profile_avatar: string | null;
  profile_avatar_source: string | null;
  has_profile: number;
}

export interface MembershipGateResult {
  /** Effective status: "banned"/"removed" tombstone wins over the
   *  membership row; null when no membership (or no community row). */
  status: string | null;
  /** True when a ban/removed tombstone blocks sync/claim/join.
   *  A removed tombstone does not block an explicitJoin gate: the
   *  join door deletes it, exactly as the old single function did. */
  blocked: boolean;
  snapshot: MembershipSnapshot | null;
}

/** One query for everything the steady-state path needs: membership,
 *  ban tombstone, owner claim state, stored avatar. */
async function loadMembershipSnapshot(
  db: D1DatabaseLike, communityId: string, personId: string,
): Promise<MembershipSnapshot | null> {
  return db.prepare(
    `SELECT c.visibility, c.join_mode, c.owner_user_id, m.status AS status,
            b.kind AS ban_kind,
            p.avatar_url AS profile_avatar,
            p.avatar_source AS profile_avatar_source,
            (p.user_id IS NOT NULL) AS has_profile
     FROM community c
     LEFT JOIN community_memberships m ON m.community_id = c.id AND m.user_id = ?
     LEFT JOIN community_bans b ON b.community_id = c.id AND b.user_id = ?
       AND (b.expires_at IS NULL OR b.expires_at > ?)
     LEFT JOIN community_profiles p ON p.user_id = ?
     WHERE c.id = ?`,
  ).bind(personId, personId, new Date().toISOString(), personId, communityId)
    .first<MembershipSnapshot>();
}

function gateFromSnapshot(
  snapshot: MembershipSnapshot | null,
  opts: { explicitJoin?: boolean },
): MembershipGateResult {
  if (!snapshot) return { status: null, blocked: false, snapshot: null };
  if (snapshot.ban_kind === "ban")
    return { status: "banned", blocked: true, snapshot };
  if (snapshot.ban_kind === "removed" && !opts.explicitJoin)
    return { status: "removed", blocked: true, snapshot };
  return { status: snapshot.status, blocked: false, snapshot };
}

/** Status + ban gate for page render. Read-only: never creates a
 *  membership, never writes. Pass the result to the other doors so
 *  they reuse this snapshot instead of re-querying. */
export async function membershipGate(
  communityId: string,
  personId: string,
  opts: { explicitJoin?: boolean } = {},
): Promise<MembershipGateResult> {
  const db = await getDb();
  return gateFromSnapshot(
    await loadMembershipSnapshot(db, communityId, personId), opts);
}

/** Sync the Google/provider photo into community_profiles.avatar_url
 *  (insert for a new profile, update only on a non-empty, changed,
 *  https-validated URL — never blank a stored photo, never touch a
 *  member-edited display_name on conflict). Existing members only,
 *  steady state zero writes. `gate` must come from membershipGate
 *  for the same community/person. */
export async function syncMemberProfile(
  communityId: string,
  user: MemberIdentity,
  gate?: MembershipGateResult,
): Promise<void> {
  const g = gate ?? (await membershipGate(communityId, user.id));
  const row = g.snapshot;
  if (!row || g.blocked || !row.status) return;
  // Fase 3A: a member/agent-chosen photo (avatar_source='custom')
  // is durable — provider sync never overwrites it, even when the
  // Google photo changes. Only provider photos refresh here.
  if (row.has_profile && row.profile_avatar_source === "custom") return;
  const avatarUrl = avatarUrlFromIdentity(user);
  if (row.has_profile && (avatarUrl === "" || row.profile_avatar === avatarUrl)) return;
  const db = await getDb();
  await profileUpsert(db, user, avatarUrl, new Date().toISOString()).run();
}

function profileUpsert(
  db: D1DatabaseLike, user: MemberIdentity, avatarUrl: string, now: string,
) {
  return db.prepare(
    `INSERT INTO community_profiles (user_id, display_name, avatar_url, avatar_source, updated_at)
     VALUES (?, ?, ?, 'provider', ?)
     ON CONFLICT(user_id) DO UPDATE SET
       avatar_url = excluded.avatar_url, avatar_source = 'provider',
       updated_at = excluded.updated_at
     WHERE excluded.avatar_url <> ''
       AND community_profiles.avatar_url <> excluded.avatar_url
       AND community_profiles.avatar_source <> 'custom'`,
  ).bind(user.id, user.name ?? "", avatarUrl, now);
}

/** Claim ownership if unset (fresh copy): first active member to
 *  arrive becomes owner; atomic, never overwrites. Afterwards
 *  owner moves only by transfer in Manage. */
export async function claimOwnerIfUnset(
  communityId: string,
  user: MemberIdentity,
  gate?: MembershipGateResult,
): Promise<void> {
  const g = gate ?? (await membershipGate(communityId, user.id));
  const row = g.snapshot;
  if (!row || g.blocked || row.status !== "active" || row.owner_user_id) return;
  const db = await getDb();
  await db.prepare(
    "UPDATE community SET owner_user_id = ? WHERE id = ? AND owner_user_id IS NULL",
  ).bind(user.id, communityId).run();
  await purgeShared([communityCachePart()]).catch(() => {});
}

/** Stage 9 slice 1: another person's membership row already owns
 *  this email as active or banned. One query, banned wins (a ban
 *  must never be escaped through a second door/person). The v41
 *  partial unique index is the hard guard; this check is what
 *  lets the doors behave honestly instead of dying on it. */
export async function emailMembershipClash(
  db: D1DatabaseLike, communityId: string, userId: string, email: string,
): Promise<"active" | "banned" | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  const row = await db.prepare(
    `SELECT status FROM community_memberships
      WHERE community_id = ? AND user_id <> ? AND email <> ''
        AND lower(email) = ? AND status IN ('active', 'banned')
      ORDER BY CASE status WHEN 'banned' THEN 0 ELSE 1 END LIMIT 1`,
  ).bind(communityId, userId, normalized).first<{ status: string }>();
  return row?.status === "banned" ? "banned" : row ? "active" : null;
}

/** Refuse activating a row whose email another active/banned row
 *  already owns (manual unban / rejoin doors). Without this the
 *  v41 index would throw a raw constraint error mid-flow — after
 *  side effects like tombstone deletion. Honest error instead:
 *  merge the people or resolve the other row first. */
export async function assertActivatableEmail(
  db: D1DatabaseLike, communityId: string, userId: string, email: string,
): Promise<void> {
  const clash = await emailMembershipClash(db, communityId, userId, email);
  if (clash)
    throw new Error(
      `Another ${clash} membership already uses this email. Merge the accounts or resolve that membership first.`);
}

/** The only membership creator: sign-in auto-join for a public,
 *  open community, the explicit /join door (invite/private/raid),
 *  or the staff ensure. Idempotent — an existing row returns its status
 *  untouched (sync/claim are their own doors), banned/removed return
 *  their tombstone status, a non-member who may not create returns
 *  null. Raid mode pauses NEW joins (existing members/staff
 *  unaffected) unless the join door verified a Turnstile token
 *  (Contract 4). Welcome email queued, deduped, best-effort. */
export async function joinCommunity(
  communityId: string,
  user: MemberIdentity,
  opts: { explicitJoin?: boolean; raidVerified?: boolean } = {},
  gate?: MembershipGateResult,
  dbOverride?: D1DatabaseLike,
): Promise<string | null> {
  const g = gate ?? (await membershipGate(communityId, user.id, opts));
  const row = g.snapshot;
  if (!row) return null;
  if (row.ban_kind === "ban") return "banned";
  if (row.ban_kind === "removed" && !opts.explicitJoin) return "removed";
  const mayCreate = opts.explicitJoin || canRoleNumber(user.role, "gate.view") || autoJoinAllowed(row); // sign-in = member (public+open); invite/private stay explicit
  if (!row.status && !mayCreate) return null;
  const db = dbOverride ?? (await getDb());
  if (row.ban_kind === "removed" && opts.explicitJoin) {
    await db.prepare("DELETE FROM community_bans WHERE community_id = ? AND user_id = ?")
      .bind(communityId, user.id).run();
  }
  if (row.status) return row.status;
  if (!canRoleNumber(user.role, "gate.view") && !opts.raidVerified) {
    const raid = await db.prepare("SELECT raid_mode FROM community WHERE id = ?")
      .bind(communityId).first<{ raid_mode: number }>().catch(() => null);
    if (raid?.raid_mode === 1) return "raid-paused";
  }
  const now = new Date().toISOString();
  const flagged = await db.prepare(
    "SELECT id FROM community_review_signals WHERE community_id = ? AND user_id = ? AND status = 'open' LIMIT 1",
  ).bind(communityId, user.id).first<{ id: string }>().catch(() => null);
  // One active row per email (v41 index): a second account with
  // an email another active row owns enters as plain member on a
  // shadow row (email ''); a banned row refuses outright.
  const email = (user.email ?? "").trim();
  const clash = await emailMembershipClash(db, communityId, user.id, email);
  if (clash === "banned") return "banned";
  let membershipEmail = clash === "active" ? "" : email;
  const insertMembership = (rowEmail: string) => db.prepare(
    `INSERT INTO community_memberships (id, community_id, user_id, email, status, joined_at, evasion_review, ba_user_id)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
  ).bind(`${communityId}:${user.id}`, communityId, user.id, rowEmail, now, flagged ? 1 : 0, user.id).run();
  try {
    await insertMembership(membershipEmail);
  } catch (error) {
    // Lost a race: either our own row landed concurrently (return
    // its real status), another person claimed the email active
    // between check and insert (retry as the shadow row), or a
    // ban landed (refuse). Anything else is a real failure.
    const own = await membershipStatus(communityId, user.id, db).catch(() => null);
    if (own) return own;
    const raced = await emailMembershipClash(db, communityId, user.id, email);
    if (raced === "banned") return "banned";
    if (raced !== "active" || membershipEmail === "") throw error;
    membershipEmail = "";
    await insertMembership(membershipEmail);
  }
  await profileUpsert(db, user, avatarUrlFromIdentity(user), now).run();
  // The row just created is active; claim against that fact, not the
  // pre-join snapshot (whose status was null). A shadow row never
  // claims ownership: its email already belongs to someone else's
  // active row, so crowning it would orphan the real owner.
  if (membershipEmail === email)
    await claimOwnerIfUnset(communityId, user, {
      status: "active", blocked: false,
      snapshot: { ...row, status: "active" },
    });
  // Phase 2 welcome email (queued, deduped per member, best-effort).
  // Shadow rows skip it: that human already has a membership (and
  // got welcomed) under the row that owns the email.
  if (membershipEmail === email)
    void sendWelcome(user).catch(() => {});
  // New active member: rail/member-count caches drop together so
  // the count the rail shows matches Manage immediately.
  if (!dbOverride)
    await purgeMemberCountCaches(communityId).catch(() => {});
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


/** The one active-member count SQL, owned by members.ts (Batch
 *  D). Dynamic import: members.ts imports this module, so a
 *  static import back would be a cycle. */
async function activeMemberCountSql(): Promise<string> {
  const { activeMemberCountSql: sql } = await import("./members");
  return sql();
}

/** Live homepage proof counts; fail-open handled by caller. */
export async function communityProofCounts(): Promise<{members:number;courses:number;events:number}> {
  const db = await getDb();
  const one = async (sql: string) => (await db.prepare(sql).bind(COMMUNITY_ID).first<{n:number}>())?.n ?? 0;
  const [members, courses, events] = await Promise.all([
    one(await activeMemberCountSql()),
    one("SELECT COUNT(*) AS n FROM community_courses WHERE community_id=? AND status='published'"),
    one("SELECT COUNT(*) AS n FROM community_events WHERE community_id=? AND starts_at > datetime('now')"),
  ]);
  return { members, courses, events };
}

/**
 * Live homepage proof: counts + member avatars + published course
 * titles + next event. Public-safe fields only (display name, avatar,
 * course/event titles) -- never emails or gated bodies. Fail-open is
 * the caller's job; homepage must never break on community tables.
 */
export async function communityProof() {
  const db = await getDb();
  const [counts, avatars, courses, nextEvent] = await Promise.all([
    communityProofCounts(),
    db.prepare(
      `SELECT COALESCE(p.display_name,'') AS display_name, COALESCE(p.avatar_url,'') AS avatar_url
       FROM community_memberships m LEFT JOIN community_profiles p ON p.user_id=m.user_id
       WHERE m.community_id=? AND m.status='active' ORDER BY m.joined_at DESC LIMIT 8`,
    ).bind(COMMUNITY_ID).all<{ display_name: string; avatar_url: string }>(),
    db.prepare(
      "SELECT title FROM community_courses WHERE community_id=? AND status='published' ORDER BY created_at DESC LIMIT 6",
    ).bind(COMMUNITY_ID).all<{ title: string }>(),
    db.prepare(
      "SELECT title, starts_at FROM community_events WHERE community_id=? AND status='published' AND starts_at > datetime('now') ORDER BY starts_at ASC LIMIT 1",
    ).bind(COMMUNITY_ID).first<{ title: string; starts_at: string }>(),
  ]);
  return {
    ...counts,
    avatars: avatars.results ?? [],
    courseTitles: (courses.results ?? []).map((c) => c.title).filter(Boolean),
    nextEvent: nextEvent ?? null,
  };
}

/** Active member count: identical for every viewer, so it rides the
 *  shared cache (TTL 300s, Kontrak B) instead of a COUNT(*) on
 *  nearly every page + rail render. Display number only -- gates
 *  never read it. */
export async function countMembers(communityId: string): Promise<number> {
  return sharedCached(`member-count:${communityId}`, async () => {
    const db = await getDb();
    const row = await db
      .prepare(await activeMemberCountSql())
      .bind(communityId)
      .first<{ n: number }>();
    return row?.n ?? 0;
  });
}

export async function getSummary(): Promise<CommunitySummary> {
  const db = await getDb();
  const community = await db
    .prepare("SELECT id, slug, name, description, description_pt, visibility, cover_url, logo_url, tagline, accent_color, links_json, about_media_json, rules_pt, welcome_message, join_mode, comment_min_level, leaderboard_min_level, posting_gate, raid_mode, quota_standard, quota_premium, quota_vip, referral_enabled, referral_reward_days, watched_words, broadcast_min_interval_hours, recap_weekly_day, recap_weekly_hour, automod_enabled, automod_blocked_domains, automod_hold_shorteners, automod_mention_limit, level_config, owner_user_id FROM community WHERE id = ?")
    .bind(COMMUNITY_ID)
    .first<Community>();
  if (!community) throw new Error("Community is not set up yet");
  const derived = withDerivedGate(community);
  // Members are listed through members.ts (search/filter/pagination);
  // the summary only carries counts so it stays light at any scale.
  return { community: derived, member_count: await countMembers(COMMUNITY_ID) };
}

export async function updateCommunity(update: CommunityUpdate, actor = "admin", reason = ""): Promise<CommunitySummary> {
  const db = await getDb();
  const before = (await getSummary()).community as unknown as Record<string, unknown>;
  // Brand media save path (media contract 2026-12-22): a CHANGED
  // logo/cover must pass the same upload-only format rules as the
  // schema (callers that bypass the schema cannot smuggle an
  // external/SVG/WebP logo in), and its recorded upload size /
  // dimensions must fit the email/OG limits in rules.ts. There is
  // no derivative generation — the uploaded file IS what email,
  // OG and web serve, so it must arrive the right size. An
  // unchanged legacy value is left alone (clearing/replacing it
  // is the owner's move, not a blocker on unrelated saves); a
  // path with no registry row (pre-registry upload) is checked
  // for format only.
  for (const field of ["logo_url", "cover_url"] as const) {
    const next = update[field];
    if (next === undefined || next === String(before[field] ?? "")) continue;
    const formatError = field === "logo_url" ? brandLogoError(next) : brandCoverError(next);
    if (formatError) throw new Error(formatError);
    if (!next) continue;
    const key = next.replace(/^\/api\/community\/media\//, "");
    const { uploadMetaForKey } = await import("./uploads");
    const row = await uploadMetaForKey(key);
    if (!row) continue;
    const label = field === "logo_url" ? "Logo" : "Cover";
    const maxBytes = field === "logo_url" ? BRAND_LOGO_MAX_BYTES : BRAND_COVER_MAX_BYTES;
    const maxWidth = field === "logo_url" ? BRAND_LOGO_MAX_DIMENSION : BRAND_COVER_MAX_WIDTH;
    const maxHeight = field === "logo_url" ? BRAND_LOGO_MAX_DIMENSION : BRAND_COVER_MAX_HEIGHT;
    if (row.bytes > maxBytes)
      throw new Error(`${label} file is too large (${Math.round(row.bytes / 1024)} KB) — max ${Math.round(maxBytes / 1024)} KB. Upload a smaller ${label.toLowerCase()}.`);
    if ((row.width ?? 0) > maxWidth || (row.height ?? 0) > maxHeight)
      throw new Error(`${label} image is too large (${row.width}x${row.height}) — max ${maxWidth}x${maxHeight}. Upload a smaller ${label.toLowerCase()}.`);
  }
  // About gallery images obey the cover rules exactly (same brand
  // door): upload-only PNG/JPG/WebP, same byte/dimension limits
  // against the upload registry. Images already in the saved
  // gallery are left alone, like an unchanged cover, so resending
  // the gallery never blocks an unrelated save. Video/embed items
  // were shape-checked by the schema; uploads carry their own
  // staff limits from storeUpload.
  if (update.about_media !== undefined) {
    const savedSrcs = new Set(parseAboutMedia(before.about_media_json)
      .flatMap((item) => item.kind === "image" ? [item.src] : []));
    for (const item of update.about_media) {
      if (item.kind !== "image" || savedSrcs.has(item.src)) continue;
      const formatError = brandCoverError(item.src);
      if (formatError) throw new Error(formatError);
      const key = item.src.replace(/^\/api\/community\/media\//, "");
      const { uploadMetaForKey } = await import("./uploads");
      const row = await uploadMetaForKey(key);
      if (!row) continue;
      if (row.bytes > BRAND_COVER_MAX_BYTES)
        throw new Error(`About gallery image file is too large (${Math.round(row.bytes / 1024)} KB) — max ${Math.round(BRAND_COVER_MAX_BYTES / 1024)} KB. Upload a smaller image.`);
      if ((row.width ?? 0) > BRAND_COVER_MAX_WIDTH || (row.height ?? 0) > BRAND_COVER_MAX_HEIGHT)
        throw new Error(`About gallery image is too large (${row.width}x${row.height}) — max ${BRAND_COVER_MAX_WIDTH}x${BRAND_COVER_MAX_HEIGHT}. Upload a smaller image.`);
    }
  }
  // D7: description is rich (TipTap/Portable Text) like every other
  // description; plain `description` is its projection for rail/meta.
  // A save that does not touch the description (e.g. a level-gate tap
  // resending the saved text without PT) must not flatten formatting.
  const rich = update.description_pt === undefined && update.description === before.description
    ? { body: update.description, body_pt: String(before.description_pt ?? "") }
    : normalizeRichBody(update.description, update.description_pt, "admin");
  const rulesPt = update.rules_pt === undefined ? null
    : update.rules_pt.trim() ? normalizeRichBody("", update.rules_pt, "admin").body_pt : "";
  await db
    .prepare(
      `UPDATE community SET name = ?, description = ?, description_pt = ?,
         visibility = COALESCE(?, visibility), cover_url = COALESCE(?, cover_url), logo_url = COALESCE(?, logo_url), tagline = COALESCE(?, tagline), accent_color = COALESCE(?, accent_color),
         links_json = COALESCE(?, links_json), about_media_json = COALESCE(?, about_media_json), rules_pt = COALESCE(?, rules_pt), welcome_message = COALESCE(?, welcome_message),
         join_mode = COALESCE(?, join_mode),
         quota_standard = COALESCE(?, quota_standard), quota_premium = COALESCE(?, quota_premium),
         quota_vip = COALESCE(?, quota_vip), referral_enabled = COALESCE(?, referral_enabled),
         referral_reward_days = COALESCE(?, referral_reward_days), watched_words = COALESCE(?, watched_words),
         broadcast_min_interval_hours = COALESCE(?, broadcast_min_interval_hours),
         recap_weekly_day = COALESCE(?, recap_weekly_day),
         recap_weekly_hour = COALESCE(?, recap_weekly_hour),
         comment_min_level = COALESCE(?, comment_min_level),
         leaderboard_min_level = COALESCE(?, leaderboard_min_level),
         posting_gate = COALESCE(?, posting_gate),
         raid_mode = COALESCE(?, raid_mode),
         automod_enabled = COALESCE(?, automod_enabled),
         automod_blocked_domains = COALESCE(?, automod_blocked_domains),
         automod_hold_shorteners = COALESCE(?, automod_hold_shorteners),
         automod_mention_limit = COALESCE(?, automod_mention_limit),
         level_config = COALESCE(?, level_config),
         updated_at = ? WHERE id = ?`,
    )
    .bind(
      update.name, rich.body, rich.body_pt, update.visibility ?? null, update.cover_url ?? null, update.logo_url ?? null, update.tagline ?? null, update.accent_color ?? null,
      update.links === undefined ? null : communityLinksJson(update.links),
      update.about_media === undefined ? null : serializeAboutMedia(update.about_media),
      rulesPt, update.welcome_message ?? null,
      update.join_mode ?? null,
      update.quota_standard ?? null, update.quota_premium ?? null, update.quota_vip ?? null,
      update.referral_enabled === undefined ? null : update.referral_enabled ? 1 : 0,
      update.referral_reward_days ?? null,
      update.watched_words ?? null, update.broadcast_min_interval_hours ?? null,
      update.recap_weekly_day ?? null, update.recap_weekly_hour ?? null,
      update.comment_min_level ?? null,
      update.leaderboard_min_level ?? null,
      update.posting_gate ?? null,
      update.raid_mode === undefined ? null : update.raid_mode ? 1 : 0,
      update.automod_enabled === undefined ? null : update.automod_enabled ? 1 : 0,
      update.automod_blocked_domains ?? null,
      update.automod_hold_shorteners === undefined ? null : update.automod_hold_shorteners ? 1 : 0,
      update.automod_mention_limit ?? null,
      update.level_config === undefined ? null : levelConfigJson(update.level_config),
      new Date().toISOString(), COMMUNITY_ID,
    )
    .run();
  const after = await getSummary();
  // Owner changed community settings: derived shared parts (quota
  // benefit lines, rail, join price) purge now, TTL is backstop.
  await purgeShared(["plan-benefits", "rail", "join-price", "level-config", "level-distribution", communityCachePart()]).catch(() => {});
  const shown = (k: string, v: unknown) => k === "level_config" ? levelConfigJson(v)
    : k === "links" ? communityLinksJson(v)
    : k === "about_media" ? serializeAboutMedia(parseAboutMedia(v))
    : String(v ?? "");
  const beforeValue = (k: string) => k === "links" ? before.links_json
    : k === "about_media" ? before.about_media_json : before[k];
  const changed = Object.entries(update)
    .filter(([k, v]) => k !== "reason" && k !== "description_pt" && k !== "rules_pt" && v !== undefined && shown(k, beforeValue(k)) !== shown(k, v))
    .map(([k, v]) => `${k}: ${shown(k, beforeValue(k))} -> ${shown(k, v)}`);
  if (changed.length) await logAdmin(actor, "settings.update", COMMUNITY_ID, changed.join("; ").slice(0, 1000), reason);
  return after;
}

export async function railData() {
  const db = await getDb();
  // Kontrak D: admins count by LIVE role (+ explicit owner).
  // Dynamic import: identity imports store.
  const { membershipStaffPersonIds } = await import("./identity");
  const adminIds = new Set(await membershipStaffPersonIds(db).catch(() => [] as string[]));
  const ownerId = await currentOwnerId(db).catch(() => null);
  if (ownerId) adminIds.add(ownerId);
  const adminList = [...adminIds];
  const adminsP = (async () => {
    let n = 0;
    for (let i = 0; i < adminList.length; i += 50) {
      const part = adminList.slice(i, i + 50);
      const r = await db.prepare(
        `SELECT COUNT(*) AS n FROM community_memberships
          WHERE community_id = ? AND status = 'active'
            AND user_id IN (${part.map(() => "?").join(",")})`,
      ).bind(COMMUNITY_ID, ...part).first<{ n: number }>();
      n += r?.n ?? 0;
    }
    return n;
  })();
  const [counts, avatars, admins, members] = await Promise.all([
    db.prepare(
      `SELECT COUNT(*) AS courses FROM community_courses
        WHERE community_id = ? AND status = 'published'`,
    ).bind(COMMUNITY_ID)
      .first<{ courses: number }>(),
    db.prepare(
      `SELECT COALESCE(p.display_name, '') AS display_name,
              COALESCE(p.avatar_url, '') AS avatar_url
       FROM community_memberships m LEFT JOIN community_profiles p ON p.user_id = m.user_id
       WHERE m.community_id = ? AND m.status = 'active' ORDER BY m.joined_at DESC LIMIT 8`,
    ).bind(COMMUNITY_ID).all<{ display_name: string; avatar_url: string }>(),
    adminsP,
    // One count, one definition (members.ts via countMembers):
    // the rail never bakes a page prop or its own SQL copy, so
    // rail = About = Manage default total.
    countMembers(COMMUNITY_ID),
  ]);
  return {
    members,
    courses: counts?.courses ?? 0,
    team: admins,
    avatars: avatars.results ?? [],
  };
}

export async function overviewStats() {
  const db = await getDb();
  const one = async (sql: string, ...binds: unknown[]) =>
    (await db.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0;
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  // All independent: one parallel wave instead of 9 sequential round trips.
  const [tierRows, recent, log, memberCount, pendingPosts, pendingComments, reportedTargets, courses, activeInvites, joined30d, coursesPublished, visRow] =
    await Promise.all([
      db.prepare(`SELECT ${effectiveTierSql("m.community_id", "m.user_id")} AS tier, COUNT(*) AS n
        FROM community_memberships m WHERE m.community_id = ? AND m.status = 'active' GROUP BY tier`)
        .bind(COMMUNITY_ID).all<{ tier: string; n: number }>(),
      db.prepare(
        `SELECT m.user_id, COALESCE(p.display_name, '') AS display_name,
                COALESCE(p.avatar_url, '') AS avatar_url, m.email, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier, m.joined_at
         FROM community_memberships m LEFT JOIN community_profiles p ON p.user_id = m.user_id
         WHERE m.community_id = ? ORDER BY m.joined_at DESC LIMIT 5`,
      ).bind(COMMUNITY_ID).all<{ user_id: string; display_name: string; avatar_url: string; email: string; tier: string; joined_at: string }>(),
      adminLogPage(1, ""),
      countMembers(COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_posts WHERE community_id = ? AND status = 'pending' AND deleted_at IS NULL", COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_comments WHERE community_id = ? AND status = 'pending' AND deleted_at IS NULL", COMMUNITY_ID),
      one(`SELECT COUNT(*) AS n FROM (
             SELECT target_type, target_id FROM community_reports
             WHERE community_id = ? AND status = 'open'
               AND NOT (target_type = 'post' AND target_id IN
                 (SELECT id FROM community_posts WHERE status = 'pending'))
               AND NOT (target_type = 'comment' AND target_id IN
                 (SELECT id FROM community_comments WHERE status = 'pending'))
             GROUP BY target_type, target_id)`, COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_courses WHERE community_id = ?", COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_invites WHERE community_id = ? AND status = 'active'", COMMUNITY_ID),
      one("SELECT COUNT(*) AS n FROM community_memberships WHERE community_id = ? AND joined_at >= ?", COMMUNITY_ID, since),
      one("SELECT COUNT(*) AS n FROM community_courses WHERE community_id = ? AND status = 'published'", COMMUNITY_ID),
      db.prepare("SELECT visibility FROM community WHERE id = ?").bind(COMMUNITY_ID).first<{ visibility: string }>(),
    ]);
  return {
    member_count: memberCount,
    waiting: pendingPosts + pendingComments + reportedTargets,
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
    `SELECT l.actor, l.action, l.target, l.detail, l.reason, l.created_at,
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

// Explicit owner (v14): community.owner_user_id, earliest active
// member only as NULL fallback. Same rule as the feed crown.
export async function communityOwner(): Promise<{ user_id: string; display_name: string; avatar_url: string; points_total: number } | null> {
  const db = await getDb();
  return db.prepare(
    `SELECT m.user_id, COALESCE(p.display_name, '') AS display_name,
            COALESCE(p.avatar_url, '') AS avatar_url,
            COALESCE(m.points_total, 0) AS points_total
     FROM community_memberships m LEFT JOIN community_profiles p ON p.user_id = m.user_id
     WHERE m.community_id = ? AND m.user_id = ${ownerUserIdSql("m.community_id")}`,
  ).bind(COMMUNITY_ID).first<{ user_id: string; display_name: string; avatar_url: string; points_total: number }>();
}

/** Authority owner (B2 amendment): the EXPLICIT community.owner_user_id
 *  only, no earliest-admin fallback. Every authority check (MCP owner
 *  gate, transfer, settings confirm) goes through here, so an unclaimed
 *  community has NO owner instead of silently crowning the earliest
 *  admin. Display surfaces (feed crown, member list is_owner) keep the
 *  ownerUserIdSql fallback — a crown icon is not an authority grant. */
export async function currentOwnerId(db?: D1DatabaseLike): Promise<string | null> {
  const database = db ?? (await getDb());
  const row = await database.prepare(
    "SELECT owner_user_id FROM community WHERE id = ?",
  ).bind(COMMUNITY_ID).first<{ owner_user_id: string | null }>();
  return row?.owner_user_id ?? null;
}

/** Transfer ownership. Only the current owner may do this, and only
 *  to an active member. Audited in the admin log. */
export async function transferOwnership(
  actorId: string, newOwnerId: string,
): Promise<{ ok: boolean; error?: string; owner_user_id?: string }> {
  const ownerId = await currentOwnerId();
  if (!ownerId || actorId !== ownerId)
    return { ok: false, error: "Only the current community owner can transfer ownership" };
  if (newOwnerId === ownerId) return { ok: true, owner_user_id: ownerId };
  const db = await getDb();
  // Both parties in one read: target status check plus the
  // name/email the transfer notices below need.
  const parties = await db.prepare(
    `SELECT m.user_id, m.status, m.email,
            COALESCE(p.display_name, '') AS name
       FROM community_memberships m
       LEFT JOIN community_profiles p ON p.user_id = m.user_id
      WHERE m.community_id = ? AND m.user_id IN (?, ?)`,
  ).bind(COMMUNITY_ID, actorId, newOwnerId)
    .all<{ user_id: string; status: string; email: string; name: string }>();
  const partyById = new Map((parties.results ?? []).map((r) => [r.user_id, r]));
  const target = partyById.get(newOwnerId);
  if (!target || target.status !== "active")
    return { ok: false, error: "New owner must be an active member" };
  // Live team check: transfer candidates are editors + owner
  // (listAdmins, admin-team.ts), so the target must already be
  // an editor. The old member.exportPii (owner-only) check made
  // transfer impossible for every non-owner target — dead for
  // humans and agents alike (Fase 6, 2026-12-25).
  // Dynamic import: identity imports store (cycle).
  const { membershipRoleNumber } = await import("./identity");
  if (!canRoleNumber(await membershipRoleNumber(newOwnerId, db), "classroom.manage"))
    return { ok: false, error: "New owner must be an editor first" };
  // Guard on the owner we checked, so a concurrent transfer cannot be
  // silently overwritten by a stale actor.
  const res = await db.prepare(
    `UPDATE community SET owner_user_id = ?, updated_at = ?
     WHERE id = ? AND ${ownerUserIdSql("community.id")} = ?`,
  ).bind(newOwnerId, new Date().toISOString(), COMMUNITY_ID, ownerId).run() as { meta?: { changes?: number } };
  if (!res.meta?.changes) return { ok: false, error: "Ownership changed concurrently; try again" };
  await purgeShared([communityCachePart()]).catch(() => {});
  await audit(actorId, "community.transfer-owner", newOwnerId);
  const day = new Date().toISOString().slice(0, 10);
  const when = fullDateTime(new Date().toISOString());
  const nameOf = (userId: string) =>
    partyById.get(userId)?.name?.trim() || partyById.get(userId)?.email || "a member";
  const fromName = nameOf(actorId);
  const toName = nameOf(newOwnerId);
  await Promise.all([
    notifyEvent({
      kind: "moderation", actorId: "system",
      recipients: [{ user_id: newOwnerId, email: partyById.get(newOwnerId)?.email ?? "" }],
      text: `You are now the community owner — ownership was transferred to you by ${fromName} on ${when}.`,
      href: `${COMMUNITY_PATH}/manage#overview`,
      email: { subject: "You are now the community owner",
        body: `${fromName} transferred ownership of the community to you on ${when}. You now hold the owner role, including business settings and member management.`,
        ctaLabel: "Open Manage", ctaPath: `${COMMUNITY_PATH}/manage#overview` },
      emailKind: "ownership_received",
      dedupeKey: `ownership-received:${newOwnerId}:${actorId}:${day}`,
    }),
    notifyEvent({
      kind: "moderation", actorId: "system",
      recipients: [{ user_id: actorId, email: partyById.get(actorId)?.email ?? "" }],
      text: `Community ownership transferred to ${toName} on ${when}.`,
      href: COMMUNITY_PATH,
      email: { subject: `Community ownership transferred to ${toName}`,
        body: `You transferred community ownership to ${toName} on ${when}. This is a security record — if you did not do this, contact support immediately.` },
      emailKind: "ownership_transferred",
      dedupeKey: `ownership-transferred:${actorId}:${newOwnerId}:${day}`,
    }),
  ]).catch(() => {});
  return { ok: true, owner_user_id: newOwnerId };
}

export async function viewerMembership(userId: string) {
  const db = await getDb();
  return db.prepare(
    `SELECT (CASE WHEN status = 'active'
         THEN ${effectiveTierSql("community_memberships.community_id", "community_memberships.user_id")}
         ELSE 'standard' END) AS tier,
       (CASE WHEN status = 'active'
         THEN ${effectiveTierExpirySql("community_memberships.community_id", "community_memberships.user_id")}
         ELSE NULL END) AS tier_expires_at,
       joined_at, status, onboarded_at,
       (user_id = ${ownerUserIdSql("community_memberships.community_id")}) AS is_owner
     FROM community_memberships WHERE community_id = ? AND user_id = ?`,
  ).bind(COMMUNITY_ID, userId).first<{ tier: string; tier_expires_at: string|null; joined_at: string; status: string; onboarded_at: string|null; is_owner: number }>();
}

/** Kontrak B viewer bundle: membership + plan row + points + unread
 *  + moderator categories + owner flag in ONE statement. The shell
 *  previously paid gateContext (plan load) + viewerMembership +
 *  unreadCount + actorContext (moderators) as separate queries on
 *  every member render, and pages repeated several of them.
 *  Always returns a row (signed-in non-member included: status null,
 *  unread/moderator still real). Plan fields are the raw membership
 *  plan row; tiers.gateContext/memberEntitlement resolve +
 *  materialize from it without re-loading. */
export interface ViewerBundle {
  status: string | null;
  joined_at: string | null;
  onboarded_at: string | null;
  is_owner: number;
  tier: string;
  tier_expires_at: string | null;
  points: number;
  unread: number;
  // Fase 3A: the member's stored profile photo + source, so the
  // shell account avatar shows the chosen photo, not only Google.
  avatar_url: string;
  avatar_source: string;
  moderatorCategories: string[];
  plan: {
    status: string | null; tier: string | null;
    expires_at: string | null; pending_tier: string | null;
    pending_duration_days: number | null;
    pending_starts_at: string | null;
    pending_price_idr: number | null;
    price_idr: number | null; duration_days: number | null;
    points_total: number;
  };
}
export async function viewerBundle(
  userId: string, dbOverride?: D1DatabaseLike,
): Promise<ViewerBundle> {
  const db = dbOverride ?? (await getDb());
  const row = await db.prepare(
    `SELECT m.status AS status, m.joined_at AS joined_at,
            m.onboarded_at AS onboarded_at,
            (m.user_id = ${ownerUserIdSql("m.community_id")}) AS is_owner,
            (CASE WHEN m.status = 'active'
               THEN ${effectiveTierSql("m.community_id", "m.user_id")}
               ELSE 'standard' END) AS tier,
            (CASE WHEN m.status = 'active'
               THEN ${effectiveTierExpirySql("m.community_id", "m.user_id")}
               ELSE NULL END) AS tier_expires_at,
            COALESCE(m.points_total, 0) AS points,
            m.tier AS plan_tier, m.tier_expires_at AS plan_expires_at,
            m.pending_tier AS pending_tier,
            m.pending_duration_days AS pending_duration_days,
            m.pending_starts_at AS pending_starts_at,
            m.pending_price_idr AS pending_price_idr,
            m.plan_price_idr AS plan_price_idr,
            m.plan_duration_days AS plan_duration_days,
            (SELECT COUNT(*) FROM community_notifications n
              WHERE n.community_id = ? AND n.user_id = ?
                AND n.read_at IS NULL) AS unread,
            (SELECT p.avatar_url FROM community_profiles p
              WHERE p.user_id = ?) AS profile_avatar_url,
            (SELECT p.avatar_source FROM community_profiles p
              WHERE p.user_id = ?) AS profile_avatar_source,
            (SELECT GROUP_CONCAT(category_id, char(31))
               FROM community_moderators
              WHERE community_id = ? AND user_id = ?) AS moderator_categories
       FROM (SELECT ? AS user_id) v
       LEFT JOIN community_memberships m
         ON m.community_id = ? AND m.user_id = v.user_id`,
  ).bind(COMMUNITY_ID, userId, userId, userId, COMMUNITY_ID, userId, userId, COMMUNITY_ID)
    .first<Record<string, unknown>>();
  const categories = typeof row?.moderator_categories === "string"
    && row.moderator_categories
    ? row.moderator_categories.split("\u001f")
    : [];
  return {
    status: (row?.status as string | null) ?? null,
    joined_at: (row?.joined_at as string | null) ?? null,
    onboarded_at: (row?.onboarded_at as string | null) ?? null,
    is_owner: Number(row?.is_owner ?? 0),
    tier: (row?.tier as string) ?? "standard",
    tier_expires_at: (row?.tier_expires_at as string | null) ?? null,
    points: Number(row?.points ?? 0),
    unread: Number(row?.unread ?? 0),
    avatar_url: typeof row?.profile_avatar_url === "string" ? row.profile_avatar_url : "",
    avatar_source: row?.profile_avatar_source === "custom" ? "custom" : "provider",
    moderatorCategories: categories,
    plan: {
      status: (row?.status as string | null) ?? null,
      tier: (row?.plan_tier as string | null) ?? null,
      expires_at: (row?.plan_expires_at as string | null) ?? null,
      pending_tier: (row?.pending_tier as string | null) ?? null,
      pending_duration_days: (row?.pending_duration_days as number | null) ?? null,
      pending_starts_at: (row?.pending_starts_at as string | null) ?? null,
      pending_price_idr: (row?.pending_price_idr as number | null) ?? null,
      price_idr: (row?.plan_price_idr as number | null) ?? null,
      duration_days: (row?.plan_duration_days as number | null) ?? null,
      points_total: Number(row?.points ?? 0),
    },
  };
}

// Leave group (Settings modal): status='left' sticks because
// joinCommunity never reactivates an existing row; posts/progress are kept, tier resets.
// Owner cannot leave their own community. Rejoin is explicit via /join.
export async function leaveCommunity(userId: string): Promise<{ ok: boolean; error?: string }> {
  const me = await viewerMembership(userId);
  if (!me || me.status !== "active") return { ok: false, error: "Not a member" };
  if (me.is_owner === 1) return { ok: false, error: "The owner cannot leave their own community" };
  const db = await getDb();
  // Leaving ends paid access: revoke every grant, mirror back to Standard.
  await db.prepare(
    "UPDATE community_entitlement_grants SET revoked_at = ? WHERE community_id = ? AND user_id = ? AND revoked_at IS NULL",
  ).bind(new Date().toISOString(), COMMUNITY_ID, userId).run();
  await db.prepare(
    `UPDATE community_memberships SET status = 'left', tier = 'standard', tier_expires_at = NULL,
       pending_tier = NULL, pending_duration_days = NULL, pending_starts_at = NULL,
       pending_price_idr = NULL, plan_price_idr = NULL, plan_duration_days = NULL
     WHERE community_id = ? AND user_id = ?`,
  ).bind(COMMUNITY_ID, userId).run();
  await purgeMemberCountCaches(COMMUNITY_ID).catch(() => {});
  return { ok: true };
}

// Explicit rejoin from the join page reactivates a 'left' row only —
// banned memberships are never reactivated here. Stage 9 slice 1:
// reactivation also refuses (returns false, row stays 'left') when
// another person's active/banned row owns this email — the v41
// index would reject the active flip, and a banned twin must not
// be escaped by rejoining through the left row. The guard lives
// in the UPDATE itself so check-and-flip cannot race.
export async function reactivateIfLeft(
  userId: string, dbOverride?: D1DatabaseLike,
): Promise<boolean> {
  const db = dbOverride ?? (await getDb());
  const res = await db.prepare(
    `UPDATE community_memberships SET status = 'active', joined_at = ?,
       evasion_review = CASE WHEN EXISTS (SELECT 1 FROM community_review_signals
         WHERE community_id = ? AND user_id = ? AND status = 'open') THEN 1 ELSE evasion_review END
     WHERE community_id = ? AND user_id = ? AND status = 'left'
       AND NOT EXISTS (SELECT 1 FROM community_memberships other
         WHERE other.community_id = community_memberships.community_id
           AND other.user_id <> community_memberships.user_id
           AND other.email <> '' AND community_memberships.email <> ''
           AND lower(other.email) = lower(community_memberships.email)
           AND other.status IN ('active', 'banned'))`,
  ).bind(new Date().toISOString(), COMMUNITY_ID, userId, COMMUNITY_ID, userId)
    .run() as { meta?: { changes?: number } };
  const reactivated = (res.meta?.changes ?? 0) > 0;
  if (reactivated && !dbOverride)
    await purgeMemberCountCaches(COMMUNITY_ID).catch(() => {});
  return reactivated;
}

// --- Critical settings guard (visibility / join mode) ---
// Only Admin (role 50) may request; change applies only after the emailed
// single-use link is confirmed (POST) within 30 minutes. Token stored hashed.

async function audit(actor: string, action: string, target: string, reason = "") {
  await logAdmin(actor, action, target, "", reason);
}

export async function createSettingConfirmation(
  changes: Record<string, string>, requestedBy: string, email: string,
): Promise<string> {
  const db = await getDb();
  const token = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const now = new Date();
  await db.prepare(
    `INSERT INTO community_setting_confirmations
       (id, community_id, changes, token_hash, requested_by, email, expires_at, used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, JSON.stringify(changes), await sha256(token),
    requestedBy, email, new Date(now.getTime() + 30 * 60 * 1000).toISOString(), now.toISOString()).run();
  await audit(requestedBy, "settings.confirmation_requested", JSON.stringify(changes));
  return token;
}

export async function peekSettingConfirmation(token: string) {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT changes, requested_by, email, expires_at, used_at
     FROM community_setting_confirmations WHERE community_id = ? AND token_hash = ?`,
  ).bind(COMMUNITY_ID, await sha256(token))
    .first<{ changes: string; requested_by: string; email: string; expires_at: string; used_at: string | null }>();
  if (!row || row.used_at || row.expires_at <= new Date().toISOString()) return null;
  return { ...row, changes: JSON.parse(row.changes) as Record<string, string> };
}

export async function applySettingConfirmation(token: string, actor: string): Promise<Record<string, string> | null> {
  const db = await getDb();
  const hash = await sha256(token);
  const pending = await peekSettingConfirmation(token);
  if (!pending) return null;
  // Bound to the requester, who must still be the community owner:
  // any other admin holding the emailed link cannot apply it, and a
  // request made before an ownership transfer dies with the transfer.
  if (!actor || pending.requested_by !== actor) return null;
  if (actor !== (await currentOwnerId())) return null;
  // Atomic single-use claim: only the request that flips used_at applies.
  const claim = await db.prepare(
    `UPDATE community_setting_confirmations SET used_at = ?
     WHERE community_id = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ?`,
  ).bind(new Date().toISOString(), COMMUNITY_ID, hash, new Date().toISOString()).run() as { meta?: { changes?: number } };
  if (!claim.meta?.changes) return null;
  const sets: string[] = []; const binds: unknown[] = [];
  if (pending.changes.visibility) { sets.push("visibility = ?"); binds.push(pending.changes.visibility); }
  if (pending.changes.join_mode) { sets.push("join_mode = ?"); binds.push(pending.changes.join_mode); }
  if (!sets.length) return null;
  await db.prepare(`UPDATE community SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`)
    .bind(...binds, new Date().toISOString(), COMMUNITY_ID).run();
  await purgeShared([communityCachePart()]).catch(() => {});
  await audit(actor, "settings.confirmation_applied", JSON.stringify(pending.changes));
  return pending.changes;
}
