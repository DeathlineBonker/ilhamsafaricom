// Member management (Admin Depth A): server-side search/filter/sort/pagination
// so the dashboard stays usable at 10,000 members. One data door, like store.ts.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { clampLimit, pageMeta } from "../../../src/lib/pagination";
import { assertActivatableEmail, currentOwnerId, getDb, logAdmin } from "./store";
import { effectiveTierExpirySql, effectiveTierSql, ownerUserIdSql } from "./schema";
import { requireExplicitDuration, type MemberDetail, type MemberListResult, type MemberRow, type TierSlot } from "./rules";
import { assignTier } from "./tiers";
import { activeSanctions, assertMemberActionAllowed, banLimitDays, isModeratorActor, isStaffActor, protectedMemberIds, type ActorContext } from "./admin-team";
import { membershipRoleOf, membershipStaffRoles, revokeBetterAuthSessionsForPerson, revokeBetterAuthSessionsForPersons } from "./identity";
import { canRoleNumber } from "./capability";
import { notifyEvent } from "./email";
import { purgeMemberCountCaches } from "./shared-cache";
import { fullDateTime } from "../../../src/lib/format";

/** THE active-member definition (Batch D): a member counts iff
 *  their membership status is active. Manage Members (default
 *  list), the rail, About and every count surface read this one
 *  definition — Manage used to default to ALL statuses (banned/
 *  left included) while the rail counted active only, so the
 *  same community showed 9 in Manage and 7 in the rail. */
export const ACTIVE_MEMBER_STATUS = "active";

/** Pure: the one active-member count SQL. `communityExpr` is the
 *  SQL expression for the community id (a bind placeholder or a
 *  column); callers bind the id themselves. store.ts railData/
 *  countMembers build on this instead of copying the WHERE. */
export function activeMemberCountSql(communityExpr = "?"): string {
  return `SELECT COUNT(*) AS n FROM community_memberships
    WHERE community_id = ${communityExpr} AND status = '${ACTIVE_MEMBER_STATUS}'`;
}

// Re-exported for existing importers; implementation lives in store.ts
// (tiers.ts logs grants through it without an import cycle).
export { logAdmin };

export interface MemberQuery {
  search?: string;
  /** Staff-only: also match email. Default name-only — member-facing
   *  search must never be an email oracle. */
  search_email?: boolean;
  tier?: string;
  status?: string;
  trusted?: boolean;
  sort?: string;
  page?: number;
  page_size?: number;
}

// Pagination phase 2: every sort ends in the unique m.user_id
// tie-breaker, so equal join times/names never swap between pages.
const SORTS: Record<string, string> = {
  newest: "m.joined_at DESC, m.user_id DESC",
  oldest: "m.joined_at ASC, m.user_id ASC",
  name: "p.display_name ASC, m.joined_at ASC, m.user_id ASC",
};

// Pure: builds the WHERE clause + binds for a member query. Unit-tested.
export function memberWhere(q: MemberQuery): { where: string; binds: unknown[] } {
  const clauses = ["m.community_id = ?"];
  const binds: unknown[] = [COMMUNITY_ID];
  const search = (q.search ?? "").trim().toLowerCase();
  if (search) {
    if (q.search_email) {
      clauses.push("(LOWER(m.email) LIKE ? OR LOWER(COALESCE(p.display_name, '')) LIKE ?)");
      binds.push(`%${search}%`, `%${search}%`);
    } else {
      clauses.push("LOWER(COALESCE(p.display_name, '')) LIKE ?");
      binds.push(`%${search}%`);
    }
  }
  // Tier filter is plan-honest: the one active plan (pending due and
  // grace included), never a fallback grant.
  if (q.tier) { clauses.push(`${effectiveTierSql("m.community_id", "m.user_id")} = ?`); binds.push(q.tier); }
  // Default = the one active-member definition, so the Manage
  // total matches the rail count. An explicit status filters to
  // it (banned/left stay reachable for unban/reinstate);
  // status "all" is the explicit every-status door (export/audit).
  if (q.status === "all") { /* every status, asked for by name */ }
  else if (q.status) { clauses.push("m.status = ?"); binds.push(q.status); }
  else { clauses.push("m.status = ?"); binds.push(ACTIVE_MEMBER_STATUS); }
  if (q.trusted !== undefined) { clauses.push("m.trusted = ?"); binds.push(q.trusted ? 1 : 0); }
  return { where: clauses.join(" AND "), binds };
}

const SELECT = `SELECT m.user_id, m.email, COALESCE(p.display_name, '') AS display_name,
  COALESCE(p.avatar_url, '') AS avatar_url,
  m.status, m.joined_at, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier,
  ${effectiveTierExpirySql("m.community_id", "m.user_id")} AS tier_expires_at,
  m.pending_tier, m.pending_starts_at, m.role, (m.user_id = ${ownerUserIdSql("m.community_id")}) AS is_owner, m.trusted
  FROM community_memberships m
  LEFT JOIN community_profiles p ON p.user_id = m.user_id`;

/** Label + is_admin from the membership role. */
async function annotateLiveRoles(db: Awaited<ReturnType<typeof getDb>>, rows: MemberRow[]) {
  const roles = await membershipStaffRoles(db).catch(() => new Map<string, number>());
  for (const m of rows) {
    m.live_role = roles.get(m.user_id) ?? 0;
    m.is_admin = m.is_owner || canRoleNumber(m.live_role, "classroom.manage") ? 1 : 0;
  }
}

// The one member search/list door (directory search, Manage
// Members, search Members tab all land here; there is no separate
// searchMembers). Page is clamped by the shared helper: page 999
// of 3 is page 3, never an empty list.
export async function listMembers(q: MemberQuery & { countOnly?: boolean }): Promise<MemberListResult> {
  const db = await getDb();
  const { where, binds } = memberWhere(q);
  const pageSize = clampLimit(q.page_size, { default: 25, max: 100 });
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM community_memberships m
      LEFT JOIN community_profiles p ON p.user_id = m.user_id WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const total = totalRow?.n ?? 0;
  const meta = pageMeta(total, q.page ?? 1, pageSize);
  if (q.countOnly) return { members: [], total, page: meta.page, page_size: pageSize };
  const rows = await db
    .prepare(`${SELECT} WHERE ${where} ORDER BY ${SORTS[q.sort ?? "newest"] ?? SORTS.newest} LIMIT ? OFFSET ?`)
    .bind(...binds, pageSize, meta.offset)
    .all<MemberRow>();
  const members = rows.results ?? [];
  await annotateLiveRoles(db, members);
  return { members, total, page: meta.page, page_size: pageSize };
}

/** Search-cache hydration: active-only re-check in D1 (emails are read
 *  fresh here, never stored in KV), order kept. */
export async function hydrateSearchMembers(userIds: string[]): Promise<MemberRow[]> {
  if (!userIds.length) return [];
  const db = await getDb();
  const rows = await db.prepare(
    `${SELECT} WHERE m.community_id = ? AND m.status = 'active'
       AND m.user_id IN (${userIds.map(() => "?").join(",")})`,
  ).bind(COMMUNITY_ID, ...userIds).all<MemberRow>();
  const found = rows.results ?? [];
  await annotateLiveRoles(db, found);
  const byId = new Map(found.map((r) => [r.user_id, r]));
  return userIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}

export async function memberDetail(userId: string): Promise<MemberDetail | null> {
  const db = await getDb();
  const member = await db
    .prepare(`${SELECT} WHERE m.community_id = ? AND m.user_id = ?`)
    .bind(COMMUNITY_ID, userId)
    .first<MemberRow>();
  if (!member) return null;
  await annotateLiveRoles(db, [member]);
  const counts = await db
    .prepare(
      `SELECT
        COALESCE((SELECT post_count FROM community_memberships WHERE community_id = ? AND user_id = ?), 0) AS posts,
        COALESCE((SELECT comment_count FROM community_memberships WHERE community_id = ? AND user_id = ?), 0) AS comments,
        (SELECT COUNT(*) FROM community_progress WHERE user_id = ?) AS lessons_done`,
    )
    .bind(COMMUNITY_ID, userId, COMMUNITY_ID, userId, userId)
    .first<{ posts: number; comments: number; lessons_done: number }>();
  const overrides = await db
    .prepare(
      `SELECT o.resource_type, o.resource_id, COALESCE(c.title, '') AS resource_title
       FROM community_overrides o
       LEFT JOIN community_courses c ON o.resource_type = 'course' AND c.id = o.resource_id
       WHERE o.community_id = ? AND o.user_id = ? ORDER BY o.created_at`,
    )
    .bind(COMMUNITY_ID, userId)
    .all<{ resource_type: string; resource_id: string; resource_title: string }>();
  const [history, sanctions, mods] = await Promise.all([
    db.prepare(
      `SELECT
        (SELECT COUNT(*) FROM community_posts WHERE community_id = ? AND author_id = ? AND status = 'published' AND deleted_at IS NULL) AS posts_published,
        (SELECT COUNT(*) FROM community_posts WHERE community_id = ? AND author_id = ? AND status = 'hidden') AS posts_hidden,
        (SELECT COUNT(*) FROM community_comments WHERE community_id = ? AND author_id = ? AND status = 'published' AND deleted_at IS NULL) AS comments_published,
        (SELECT COUNT(*) FROM community_comments WHERE community_id = ? AND author_id = ? AND status = 'hidden') AS comments_hidden,
        (SELECT COUNT(*) FROM community_reports r WHERE r.community_id = ? AND (
           (r.target_type = 'post' AND r.target_id IN (SELECT id FROM community_posts WHERE author_id = ?)) OR
           (r.target_type = 'comment' AND r.target_id IN (SELECT id FROM community_comments WHERE author_id = ?)))) AS reports_received,
        (SELECT COUNT(*) FROM community_reports r WHERE r.community_id = ? AND r.status = 'open' AND (
           (r.target_type = 'post' AND r.target_id IN (SELECT id FROM community_posts WHERE author_id = ?)) OR
           (r.target_type = 'comment' AND r.target_id IN (SELECT id FROM community_comments WHERE author_id = ?)))) AS reports_open,
        (SELECT COUNT(*) FROM community_member_sanctions WHERE community_id = ? AND user_id = ?) AS sanctions,
        (SELECT COUNT(*) FROM community_member_sanctions WHERE community_id = ? AND user_id = ? AND kind = 'warn') AS warnings,
        COALESCE((SELECT approved_count FROM community_memberships WHERE community_id = ? AND user_id = ?), 0) AS approved_count`,
    ).bind(COMMUNITY_ID,userId, COMMUNITY_ID,userId, COMMUNITY_ID,userId, COMMUNITY_ID,userId, COMMUNITY_ID,userId,userId, COMMUNITY_ID,userId,userId, COMMUNITY_ID,userId, COMMUNITY_ID,userId, COMMUNITY_ID,userId)
      .first<NonNullable<import("./rules").MemberDetail["author_history"]>>().catch(() => null),
    activeSanctions(userId).catch(() => []),
    db.prepare("SELECT category_id FROM community_moderators WHERE community_id = ? AND user_id = ?")
      .bind(COMMUNITY_ID, userId).all<{ category_id: string }>().catch(() => ({ results: [] as { category_id: string }[] })),
  ]);
  return {
    ...member,
    post_count: counts?.posts ?? 0,
    comment_count: counts?.comments ?? 0,
    lessons_done: counts?.lessons_done ?? 0,
    overrides: overrides.results ?? [],
    sanctions,
    moderator_categories: (mods.results ?? []).map((r) => r.category_id),
    author_history: history ? { ...history, trusted: member.trusted } : undefined,
  };
}


/** Hide (or purge) a banned member's published content. Hide is
 *  reversible by unban+approve; purge soft-deletes. */
export async function hideMemberContent(userId: string, purge = false): Promise<{ posts: number; comments: number }> {
  const db = await getDb();
  const now = new Date().toISOString();
  const postSql = purge
    ? "UPDATE community_posts SET status = 'hidden', deleted_at = ?, hold_reason = 'author_banned' WHERE community_id = ? AND author_id = ? AND deleted_at IS NULL"
    : "UPDATE community_posts SET status = 'hidden', hold_reason = 'author_banned' WHERE community_id = ? AND author_id = ? AND status IN ('published', 'pending') AND deleted_at IS NULL";
  const commentSql = purge
    ? "UPDATE community_comments SET status = 'hidden', deleted_at = ?, hold_reason = 'author_banned' WHERE community_id = ? AND author_id = ? AND deleted_at IS NULL"
    : "UPDATE community_comments SET status = 'hidden', hold_reason = 'author_banned' WHERE community_id = ? AND author_id = ? AND status IN ('published', 'pending') AND deleted_at IS NULL";
  const binds = purge ? [now, COMMUNITY_ID, userId] : [COMMUNITY_ID, userId];
  const p = await db.prepare(postSql).bind(...binds).run() as { meta?: { changes?: number } };
  const c = await db.prepare(commentSql).bind(...binds).run() as { meta?: { changes?: number } };
  return { posts: p.meta?.changes ?? 0, comments: c.meta?.changes ?? 0 };
}

/** Writes the tombstone; returns the created_at written (the ban
 *  event identity for the notification dedupe key). */
async function writeTombstone(actor: string, userId: string, kind: "ban" | "removed", hideContent: boolean, reason = "", expiresAt: string | null = null): Promise<string> {
  const db = await getDb();
  // Contract 4: capture hashed email/IP on the tombstone so a rejoin
  // with the same identity surfaces as a review signal (never auto-ban).
  const hashes = kind === "ban"
    ? await (await import("./evasion")).banHashesFor(userId).catch(() => ({ email_hash: "", ip_hash: "" }))
    : { email_hash: "", ip_hash: "" };
  const createdAt = new Date().toISOString();
  await db.prepare(
    `INSERT INTO community_bans (community_id, user_id, kind, banned_by, reason, hide_content, expires_at, created_at, email_hash, ip_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(community_id, user_id) DO UPDATE SET kind = excluded.kind,
       banned_by = excluded.banned_by, reason = excluded.reason,
       hide_content = excluded.hide_content, expires_at = excluded.expires_at,
       created_at = excluded.created_at,
       email_hash = CASE WHEN excluded.email_hash != '' THEN excluded.email_hash ELSE community_bans.email_hash END,
       ip_hash = CASE WHEN excluded.ip_hash != '' THEN excluded.ip_hash ELSE community_bans.ip_hash END`,
  ).bind(COMMUNITY_ID, userId, kind, actor, reason, hideContent ? 1 : 0, expiresAt, createdAt,
    hashes.email_hash, hashes.ip_hash).run();
  return createdAt;
}

/** Pure: the mandatory member-status email. ONE copy for single
 *  setStatus and bulkMembers (Stage 7 — bulk ban/remove used to send
 *  nothing). banDays is the EFFECTIVE duration (moderator default
 *  already applied), so the email never understates the tombstone.
 *  Unit-tested. */
export function memberStatusEmail(
  status: "banned" | "removed" | "active",
  opts: { reason?: string; banDays?: number | null; expiresAt?: string | null } = {},
): { kind: string; subject: string; body: string } {
  if (status === "removed")
    return { kind: "member_removed", subject: "You were removed from the community",
      body: `Your membership was removed.${opts.reason ? ` Reason: ${opts.reason}` : ""} You may join again later as a new Standard member.` };
  if (status === "banned") {
    const duration = opts.banDays
      ? ` for ${opts.banDays} ${opts.banDays === 1 ? "day" : "days"}`
      : " with no end date";
    const ends = opts.expiresAt
      ? ` The ban ends on ${fullDateTime(opts.expiresAt)}.` : "";
    return { kind: "member_banned", subject: "You were banned from the community",
      body: `Your account was banned${duration}.${opts.reason ? ` Reason: ${opts.reason}` : ""}${ends} You cannot post or use paid access while banned.` };
  }
  return { kind: "member_reinstated", subject: "Your membership is active again",
    body: `Your ban was lifted and your membership is active again.${opts.reason ? ` Reason: ${opts.reason}` : ""}` };
}

/** Bell + mandatory email for a member-status change (one door).
 *  Dedupe per status+user+day, except a ban: the caller passes the
 *  tombstone's created_at as the event identity, so a second real
 *  ban the same day (after a reinstate) is not swallowed by the
 *  first ban's daily dedupe key. */
async function notifyMemberStatus(
  actor: string, userId: string, email: string,
  status: "banned" | "removed" | "active",
  opts: { reason?: string; banDays?: number | null;
    expiresAt?: string | null; eventAt?: string } = {},
): Promise<void> {
  const mail = memberStatusEmail(status, opts);
  await notifyEvent({
    kind: "moderation", actorId: actor === userId ? "system" : actor,
    recipients: [{ user_id: userId, email }],
    text: mail.body, href: COMMUNITY_PATH,
    email: { subject: mail.subject, body: mail.body },
    emailKind: mail.kind,
    dedupeKey: status === "banned" && opts.eventAt
      ? `member-status:banned:${userId}:${opts.eventAt}`
      : `member-status:${status}:${userId}:${new Date().toISOString().slice(0, 10)}`,
  }).catch(() => {});
}

// active | banned | removed. Banned/removed members cannot post or comment
// (feed.ts checks status) and lose tier access (tiers.ts checks status).
// Ban vs Remove semantics (audit C4):
// - banned: membership kept with status='banned'; cannot post/comment/use tier,
//   cannot rejoin (join door refuses a banned email, Stage 9 slice 1) until unbanned.
// - removed: membership + overrides deleted; the person may join again later
//   as a fresh Standard member. Posts/comments/progress history are kept.
/** Owner sets a member's community role (team role is a role
 *  inside the group, granted by the owner). Owner row itself is
 *  never demoted here; transfer-owner moves ownership. */
export async function setMemberRole(
  actor: string, userId: string, role: string, reason = "",
): Promise<MemberDetail | null> {
  const next = membershipRoleOf(role);
  if (role !== next) throw new Error("Unknown role.");
  const db = await getDb();
  const ownerId = await currentOwnerId(db);
  if (ownerId === userId)
    throw new Error("The owner role cannot be changed here; transfer ownership instead.");
  const before = await memberDetail(userId).catch(() => null);
  const res = await db.prepare(
    `UPDATE community_memberships SET role = ?
      WHERE community_id = ? AND user_id = ? AND status = 'active'`,
  ).bind(next, COMMUNITY_ID, userId).run() as { meta?: { changes?: number } };
  if (!res.meta?.changes) throw new Error("Active member not found.");
  await logAdmin(actor, "member.role", userId, next, reason).catch(() => {});
  if (before && before.role !== next) {
    const roleLabel = (r: string) => r === "editor" ? "Editor"
      : r === "moderator" ? "Moderator" : r === "member" ? "Member"
      : r.charAt(0).toUpperCase() + r.slice(1);
    const roleBody = `Your community role changed from ${roleLabel(before.role ?? "member")} to ${roleLabel(next)}.${reason ? ` Reason: ${reason}` : ""}`;
    await notifyEvent({
      kind: "moderation", actorId: actor === userId ? "system" : actor,
      recipients: [{ user_id: userId, email: before.email ?? "" }],
      text: roleBody, href: COMMUNITY_PATH,
      email: {
        subject: `Your community role is now ${roleLabel(next)}`,
        body: roleBody,
      },
      emailKind: "member_role",
      dedupeKey: `member-role:${userId}:${next}:${new Date().toISOString().slice(0, 10)}`,
    }).catch(() => {});
  }
  return memberDetail(userId);
}

export async function setStatus(actor: string, userId: string, status: string, opts: { hideContent?: boolean; purgeContent?: boolean; reason?: string; banDays?: number | null; actorContext?: ActorContext } = {}): Promise<MemberDetail | null> {
  const db = await getDb();
  const targetEmail = (await db.prepare("SELECT email FROM community_memberships WHERE community_id = ? AND user_id = ?")
    .bind(COMMUNITY_ID, userId).first<{ email: string }>().catch(() => null))?.email ?? "";
  // The explicit owner can never be banned/removed out from under the
  // community; transfer ownership first.
  if (status !== "active" && actor === userId)
    throw new Error("You cannot ban or remove yourself.");
  if (status !== "active" && userId === (await currentOwnerId()))
    throw new Error("The community owner cannot be banned or removed; transfer ownership first");
  if (status !== "active" && opts.actorContext) {
    // Kontrak D §9.3, by live role:
    // staff+ ban/remove members (permanent allowed) but never team;
    // moderators only short-ban members — never remove, never staff
    // or other moderators, reason required. Owner may act on team.
    const actor = opts.actorContext;
    if (!isStaffActor(actor)) {
      if (!isModeratorActor(actor)) throw new Error("Only moderators can ban members.");
      if (status === "removed") throw new Error("Moderators cannot remove members; ask an editor or the owner.");
      if (!opts.reason?.trim()) throw new Error("A reason is required for a moderator ban.");
    }
    await assertMemberActionAllowed(actor, userId, status === "removed" ? "remove" : "ban");
  }
  if (status === "removed") {
    await writeTombstone(actor, userId, "removed", !!opts.hideContent, opts.reason ?? "");
    if (opts.hideContent || opts.purgeContent) await hideMemberContent(userId, !!opts.purgeContent);
    // Tahap 3 §3.5: removal kills the member-door sessions at once
    // (ba_session rows of the linked ba_user; unban/rejoin signs in
    // fresh). EmDash staff session is the internal door, untouched.
    await revokeBetterAuthSessionsForPerson(userId, actor);
    await db.prepare("DELETE FROM community_overrides WHERE community_id = ? AND user_id = ?").bind(COMMUNITY_ID, userId).run();
    await db.prepare("DELETE FROM community_entitlement_grants WHERE community_id = ? AND user_id = ?").bind(COMMUNITY_ID, userId).run();
    await db.prepare("DELETE FROM community_memberships WHERE community_id = ? AND user_id = ?").bind(COMMUNITY_ID, userId).run();
    await logAdmin(actor, "member.removed", userId, opts.hideContent ? "content hidden" : "", opts.reason ?? "");
    await notifyMemberStatus(actor, userId, targetEmail, "removed", opts);
    await purgeMemberCountCaches(COMMUNITY_ID).catch(() => {});
    return null;
  }
  let banExpiresAt: string | null = null;
  let banEventAt = "";
  if (status === "banned") {
    const days = opts.actorContext ? banLimitDays(opts.actorContext, opts.banDays) : (opts.banDays ?? null);
    banExpiresAt = days ? new Date(Date.now() + days * 86400000).toISOString() : null;
    banEventAt = await writeTombstone(actor, userId, "ban", !!opts.hideContent, opts.reason ?? "", banExpiresAt);
    if (opts.hideContent || opts.purgeContent) await hideMemberContent(userId, !!opts.purgeContent);
    // Tahap 3 §3.5: ban revokes Better Auth sessions immediately;
    // the next request with that cookie is anonymous. Unban does
    // not resurrect them.
    await revokeBetterAuthSessionsForPerson(userId, actor);
  }
  // Stage 9 slice 1: activating (unban/reinstate) refuses BEFORE
  // any side effect when another active/banned row owns this
  // email — the v41 index would otherwise throw mid-flow, and
  // unbanning a shadow row must not escape the banned twin.
  if (status === "active")
    await assertActivatableEmail(db, COMMUNITY_ID, userId, targetEmail);
  await db
    .prepare("UPDATE community_memberships SET status = ? WHERE community_id = ? AND user_id = ?")
    .bind(status, COMMUNITY_ID, userId)
    .run();
  if (status === "active") {
    // Tombstone dies only after the status flip landed: a failed
    // flip must never leave the ban silently lifted.
    await db.prepare("DELETE FROM community_bans WHERE community_id = ? AND user_id = ?")
      .bind(COMMUNITY_ID, userId).run();
  }
  const effectiveBanDays = status === "banned"
    ? (opts.actorContext ? banLimitDays(opts.actorContext, opts.banDays) : (opts.banDays ?? null))
    : null;
  await notifyMemberStatus(actor, userId, targetEmail,
    status === "banned" ? "banned" : "active",
    { reason: opts.reason, banDays: effectiveBanDays,
      expiresAt: banExpiresAt, eventAt: banEventAt });
  await logAdmin(actor, `member.${status}`, userId,
    [opts.hideContent ? "content hidden" : opts.purgeContent ? "content purged" : "",
     opts.banDays ? `${opts.banDays}d` : ""].filter(Boolean).join("; "), opts.reason ?? "");
  // Ban/reinstate changes the active count: rail + member-count
  // caches drop together (Batch D), TTL is only the backstop.
  await purgeMemberCountCaches(COMMUNITY_ID).catch(() => {});
  return memberDetail(userId);
}

// Pure CSV builder. Unit-tested.
export function membersCsv(rows: MemberRow[]): string {
  // Neutralize spreadsheet formula injection (=, +, -, @, tab/CR led).
  const esc = (v: string) => {
    const raw = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = ["name,email,tier,status,trusted,joined_at"];
  for (const r of rows) {
    lines.push([esc(r.display_name), esc(r.email), r.tier, r.status, r.trusted ? "yes" : "no", r.joined_at].join(","));
  }
  return lines.join("\n");
}

// Honest export (audit M12): every filtered member, fetched in chunks.
// No silent cap; count returned equals rows in the CSV.
export async function exportMembers(q: MemberQuery, actor = "admin", reason = ""): Promise<{ csv: string; count: number }> {
  const db = await getDb();
  const { where, binds } = memberWhere({ ...q, search_email: true }); // export is owner/admin-gated at the route
  const list: MemberRow[] = [];
  const chunk = 5000;
  for (let offset = 0; ; offset += chunk) {
    const rows = await db
      .prepare(`${SELECT} WHERE ${where} ORDER BY m.joined_at ASC, m.user_id ASC LIMIT ? OFFSET ?`)
      .bind(...binds, chunk, offset)
      .all<MemberRow>();
    const batch = rows.results ?? [];
    list.push(...batch);
    if (batch.length < chunk) break;
  }
  await logAdmin(actor, "members.export", COMMUNITY_ID,
    `${list.length} members; filters=${JSON.stringify({ search: q.search ?? "", tier: q.tier ?? "", status: q.status ?? "" })}`, reason);
  return { csv: membersCsv(list), count: list.length };
}

// Pure: chunk an id list for IN(...) binds. Unit-tested.
export function chunks<T>(items: T[], size = 89): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export type BulkMemberAction = "tier" | "trust" | "untrust" | "ban" | "remove";

/** Per-id bulk outcome (Fase 2): every requested id answers for
 *  itself — applied with the server's explanation, or refused with
 *  the reason. No silent skips, no count that lies. */
export interface BulkMemberResult {
  user_id: string;
  ok: boolean;
  action?: string;
  explanation?: string;
  error?: string;
}
export interface BulkMembersOutcome {
  count: number;
  failed: number;
  results: BulkMemberResult[];
}

// Bulk member actions (audit C8). Targets: explicit ids, or every
// member matching the filter when allFiltered. Tier and trust ride
// the SAME single-member doors as Manage/MCP/self-service
// (assignTier / setMemberTrust) per id; ban/remove keep the fast
// batch write with the same tombstone/email semantics as single
// setStatus. One summary admin-log entry, reason in the reason
// column.
export async function bulkMembers(
  actor: string,
  opts: { ids?: string[]; allFiltered?: boolean; query: MemberQuery; action: BulkMemberAction; slot?: string; durationDays?: number | null; mode?: "scheduled" | "immediate"; hideContent?: boolean; reason?: string; banDays?: number | null; actorContext?: ActorContext },
): Promise<BulkMembersOutcome> {
  const db = await getDb();
  let ids = [...new Set(opts.ids ?? [])];
  if (opts.allFiltered) {
    const { where, binds } = memberWhere(opts.query);
    const rows = await db
      .prepare(`SELECT m.user_id FROM community_memberships m
        LEFT JOIN community_profiles p ON p.user_id = m.user_id WHERE ${where}`)
      .bind(...binds)
      .all<{ user_id: string }>();
    ids = (rows.results ?? []).map((r) => r.user_id);
  }
  const results: BulkMemberResult[] = [];
  const finish = async (logAction: string, detail: string): Promise<BulkMembersOutcome> => {
    const count = results.filter((r) => r.ok).length;
    await logAdmin(actor, logAction, `${count} members`,
      `${detail}; failed=${results.length - count}; ids=${ids.slice(0, 100).join(",")}`,
      opts.reason ?? "");
    return { count, failed: results.length - count, results };
  };
  if (!ids.length) return { count: 0, failed: 0, results };
  if (opts.action === "tier") {
    // Bulk tier = the single assign door per id, same semantics:
    // paid needs an explicit duration, Standard needs an explicit
    // mode (scheduled at expiry vs end paid access now) — refused
    // up front, before anyone is touched, never a silent immediate
    // revoke like the old bulk path.
    const slot = (opts.slot ?? "standard") as TierSlot;
    if (slot === "standard" && opts.mode === undefined)
      throw new Error("Choose when Standard starts: mode \"scheduled\" (at expiry) or \"immediate\" (end paid access now). Nothing was saved.");
    const duration = slot === "standard" ? null : requireExplicitDuration(opts.durationDays);
    for (const id of ids) {
      try {
        const out = await assignTier(id, slot, duration, actor,
          opts.mode ?? "scheduled", opts.reason ?? "");
        results.push({ user_id: id, ok: true, action: out.action, explanation: out.explanation });
      } catch (e) {
        results.push({ user_id: id, ok: false,
          error: e instanceof Error ? e.message : "Tier change failed." });
      }
    }
    return finish(`member.bulk-tier.${slot}`,
      `${slot} ${opts.mode ?? ""} ${duration === null ? "lifetime" : `${duration}d`}`.trim());
  }
  if (opts.action === "trust" || opts.action === "untrust") {
    // One trust door (feed.ts): flag + approved floor + queued
    // approval + notice + audit, identical to single trust.
    const { setMemberTrust } = await import("./feed");
    for (const id of ids) {
      try {
        await setMemberTrust(actor, id, opts.action === "trust",
          { reason: opts.reason, actorContext: opts.actorContext });
        results.push({ user_id: id, ok: true });
      } catch (e) {
        results.push({ user_id: id, ok: false,
          error: e instanceof Error ? e.message : "Trust change failed." });
      }
    }
    return finish(`member.bulk-${opts.action}`, opts.action);
  }
  // ban / remove. Owner + protected targets are refused per id in
  // the results, never silently filtered out of the count.
  const refused = new Map<string, string>();
  const ownerId = await currentOwnerId();
  if (ownerId && ids.includes(ownerId))
    refused.set(ownerId, "The community owner cannot be banned or removed; transfer ownership first.");
  if (opts.actorContext) {
    // Kontrak D §9.3 in bulk, live roles only. Moderator limits
    // (no remove, reason, <=7d, <=50) still throw for the batch.
    const actorCtx = opts.actorContext;
    if (!isStaffActor(actorCtx)) {
      if (opts.action === "remove") throw new Error("Moderators cannot remove members; ask an editor or the owner.");
      if (!isModeratorActor(actorCtx)) throw new Error("Only moderators can ban members.");
      if (!opts.reason?.trim()) throw new Error("A reason is required for a moderator ban.");
      banLimitDays(actorCtx, opts.banDays);
      if (ids.length > 50) throw new Error("Moderator bulk ban is limited to 50 members.");
    }
    const protectedIds = await protectedMemberIds(actorCtx, ids);
    for (const id of protectedIds)
      if (!refused.has(id))
        refused.set(id, "Team members can only be banned or removed by the owner.");
  }
  // Existence per id: a stale id is a failed result, not a counted
  // success. Emails are read here, before any delete (Stage 7).
  const bulkEmails = new Map<string, string>();
  const existing = new Set<string>();
  for (const part of chunks(ids)) {
    const rows = await db.prepare(
      `SELECT user_id, email FROM community_memberships
        WHERE community_id = ? AND user_id IN (${part.map(() => "?").join(",")})`,
    ).bind(COMMUNITY_ID, ...part).all<{ user_id: string; email: string }>()
      .catch(() => ({ results: [] as { user_id: string; email: string }[] }));
    for (const r of rows.results ?? []) {
      existing.add(r.user_id);
      if (r.email) bulkEmails.set(r.user_id, r.email);
    }
  }
  const eligible = ids.filter((id) => {
    if (refused.has(id)) {
      results.push({ user_id: id, ok: false, error: refused.get(id) });
      return false;
    }
    if (!existing.has(id)) {
      results.push({ user_id: id, ok: false, error: "Member not found." });
      return false;
    }
    return true;
  });
  // Stage 7: bulk ban/remove emails each target exactly like single
  // setStatus; banDays is the effective duration — a moderator bulk
  // ban without days is 7d like single, never a silent permanent
  // tombstone the email would contradict.
  const bulkBanDays = opts.action === "ban"
    ? (opts.actorContext ? banLimitDays(opts.actorContext, opts.banDays) : (opts.banDays ?? null))
    : null;
  const bulkExpiresAt = bulkBanDays
    ? new Date(Date.now() + bulkBanDays * 86400000).toISOString() : null;
  const banEventAt = new Map<string, string>();
  for (const id of eligible) {
    banEventAt.set(id, await writeTombstone(actor, id,
      opts.action === "ban" ? "ban" : "removed", !!opts.hideContent,
      opts.reason ?? "", bulkExpiresAt));
    if (opts.hideContent) await hideMemberContent(id);
  }
  // Same session revoke as single ban/remove (Tahap 3 §3.5).
  if (eligible.length) await revokeBetterAuthSessionsForPersons(eligible, actor);
  for (const part of chunks(eligible)) {
    const ph = part.map(() => "?").join(",");
    if (opts.action === "remove") {
      await db.prepare(`DELETE FROM community_overrides WHERE community_id = ? AND user_id IN (${ph})`).bind(COMMUNITY_ID, ...part).run();
      await db.prepare(`DELETE FROM community_entitlement_grants WHERE community_id = ? AND user_id IN (${ph})`).bind(COMMUNITY_ID, ...part).run();
      await db.prepare(`DELETE FROM community_memberships WHERE community_id = ? AND user_id IN (${ph})`).bind(COMMUNITY_ID, ...part).run();
    } else {
      await db.prepare(
        `UPDATE community_memberships SET status = 'banned' WHERE community_id = ? AND user_id IN (${ph})`,
      ).bind(COMMUNITY_ID, ...part).run();
    }
  }
  // Awaited (chunked) so the outbox rows exist before the response —
  // a void promise can die with the isolate. Per-recipient failure
  // never fails the bulk action, same best-effort as single.
  for (const part of chunks(eligible, 50))
    await Promise.all(part.map((id) =>
      notifyMemberStatus(actor, id, bulkEmails.get(id) ?? "",
        opts.action === "ban" ? "banned" : "removed",
        { reason: opts.reason, banDays: bulkBanDays,
          expiresAt: bulkExpiresAt, eventAt: banEventAt.get(id) })));
  for (const id of eligible) results.push({ user_id: id, ok: true });
  const out = await finish(`member.bulk-${opts.action}`, opts.action);
  await purgeMemberCountCaches(COMMUNITY_ID).catch(() => {});
  return out;
}
