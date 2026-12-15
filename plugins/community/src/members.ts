// Member management (Admin Depth A): server-side search/filter/sort/pagination
// so the dashboard stays usable at 10,000 members. One data door, like store.ts.
import { COMMUNITY_ID } from "./constants";
import { currentOwnerId, getDb, logAdmin } from "./store";
import { effectiveTierExpirySql, effectiveTierSql, ownerUserIdSql } from "./schema";
import { requireExplicitDuration, type MemberDetail, type MemberListResult, type MemberRow, type TierSlot } from "./rules";
import { grantEntitlement, revokeTier } from "./tiers";

// Re-exported for existing importers; implementation lives in store.ts
// (tiers.ts logs grants through it without an import cycle).
export { logAdmin };

export interface MemberQuery {
  search?: string;
  tier?: string;
  status?: string;
  trusted?: boolean;
  sort?: string;
  page?: number;
  page_size?: number;
}

const SORTS: Record<string, string> = {
  newest: "m.joined_at DESC",
  oldest: "m.joined_at ASC",
  name: "p.display_name ASC, m.joined_at ASC",
};

// Pure: builds the WHERE clause + binds for a member query. Unit-tested.
export function memberWhere(q: MemberQuery): { where: string; binds: unknown[] } {
  const clauses = ["m.community_id = ?"];
  const binds: unknown[] = [COMMUNITY_ID];
  const search = (q.search ?? "").trim().toLowerCase();
  if (search) {
    clauses.push("(LOWER(m.email) LIKE ? OR LOWER(COALESCE(p.display_name, '')) LIKE ?)");
    binds.push(`%${search}%`, `%${search}%`);
  }
  // Tier filter is plan-honest: the one active plan (pending due and
  // grace included), never a fallback grant.
  if (q.tier) { clauses.push(`${effectiveTierSql("m.community_id", "m.user_id")} = ?`); binds.push(q.tier); }
  if (q.status) { clauses.push("m.status = ?"); binds.push(q.status); }
  if (q.trusted !== undefined) { clauses.push("m.trusted = ?"); binds.push(q.trusted ? 1 : 0); }
  return { where: clauses.join(" AND "), binds };
}

const SELECT = `SELECT m.user_id, m.email, COALESCE(p.display_name, '') AS display_name,
  COALESCE(p.avatar_url, '') AS avatar_url,
  m.status, m.joined_at, ${effectiveTierSql("m.community_id", "m.user_id")} AS tier,
  ${effectiveTierExpirySql("m.community_id", "m.user_id")} AS tier_expires_at,
  m.pending_tier, m.pending_starts_at, m.staff_role, (m.user_id = ${ownerUserIdSql("m.community_id")}) AS is_owner, m.trusted
  FROM community_memberships m
  LEFT JOIN community_profiles p ON p.user_id = m.user_id`;

export async function listMembers(q: MemberQuery): Promise<MemberListResult> {
  const db = await getDb();
  const { where, binds } = memberWhere(q);
  const pageSize = Math.min(100, Math.max(1, q.page_size ?? 25));
  const page = Math.max(1, q.page ?? 1);
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM community_memberships m
      LEFT JOIN community_profiles p ON p.user_id = m.user_id WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const rows = await db
    .prepare(`${SELECT} WHERE ${where} ORDER BY ${SORTS[q.sort ?? "newest"] ?? SORTS.newest} LIMIT ? OFFSET ?`)
    .bind(...binds, pageSize, (page - 1) * pageSize)
    .all<MemberRow>();
  return { members: rows.results ?? [], total: totalRow?.n ?? 0, page, page_size: pageSize };
}

export async function memberDetail(userId: string): Promise<MemberDetail | null> {
  const db = await getDb();
  const member = await db
    .prepare(`${SELECT} WHERE m.community_id = ? AND m.user_id = ?`)
    .bind(COMMUNITY_ID, userId)
    .first<MemberRow>();
  if (!member) return null;
  const counts = await db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM community_posts WHERE community_id = ? AND author_id = ? AND deleted_at IS NULL) AS posts,
        (SELECT COUNT(*) FROM community_comments WHERE community_id = ? AND author_id = ? AND deleted_at IS NULL) AS comments,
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
  return {
    ...member,
    post_count: counts?.posts ?? 0,
    comment_count: counts?.comments ?? 0,
    lessons_done: counts?.lessons_done ?? 0,
    overrides: overrides.results ?? [],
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

async function writeTombstone(actor: string, userId: string, kind: "ban" | "removed", hideContent: boolean) {
  const db = await getDb();
  await db.prepare(
    `INSERT INTO community_bans (community_id, user_id, kind, banned_by, hide_content, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(community_id, user_id) DO UPDATE SET kind = excluded.kind,
       banned_by = excluded.banned_by, hide_content = excluded.hide_content,
       created_at = excluded.created_at`,
  ).bind(COMMUNITY_ID, userId, kind, actor, hideContent ? 1 : 0, new Date().toISOString()).run();
}

export async function setTrusted(actor: string, userId: string, trusted: boolean): Promise<MemberDetail | null> {
  const db = await getDb();
  await db
    .prepare("UPDATE community_memberships SET trusted = ? WHERE community_id = ? AND user_id = ?")
    .bind(trusted ? 1 : 0, COMMUNITY_ID, userId)
    .run();
  await logAdmin(actor, trusted ? "member.trust" : "member.untrust", userId);
  return memberDetail(userId);
}

// active | banned | removed. Banned/removed members cannot post or comment
// (feed.ts checks status) and lose tier access (tiers.ts checks status).
// Ban vs Remove semantics (audit C4):
// - banned: membership kept with status='banned'; cannot post/comment/use tier,
//   cannot rejoin (ensureMember INSERT OR IGNORE keeps the ban) until unbanned.
// - removed: membership + overrides deleted; the person may sign up again later
//   as a fresh Standard member. Posts/comments/progress history are kept.
export async function setStatus(actor: string, userId: string, status: string, opts: { hideContent?: boolean; purgeContent?: boolean } = {}): Promise<MemberDetail | null> {
  const db = await getDb();
  // The explicit owner can never be banned/removed out from under the
  // community; transfer ownership first.
  if (status !== "active" && userId === (await currentOwnerId()))
    throw new Error("The community owner cannot be banned or removed; transfer ownership first");
  if (status === "removed") {
    await db.prepare("DELETE FROM community_overrides WHERE community_id = ? AND user_id = ?").bind(COMMUNITY_ID, userId).run();
    await db.prepare("DELETE FROM community_entitlement_grants WHERE community_id = ? AND user_id = ?").bind(COMMUNITY_ID, userId).run();
    await db.prepare("DELETE FROM community_memberships WHERE community_id = ? AND user_id = ?").bind(COMMUNITY_ID, userId).run();
    await logAdmin(actor, "member.removed", userId);
    return null;
  }
  if (status === "banned") {
    await writeTombstone(actor, userId, "ban", !!opts.hideContent);
    if (opts.hideContent || opts.purgeContent) await hideMemberContent(userId, !!opts.purgeContent);
  }
  if (status === "active") {
    await db.prepare("DELETE FROM community_bans WHERE community_id = ? AND user_id = ?")
      .bind(COMMUNITY_ID, userId).run();
  }
  await db
    .prepare("UPDATE community_memberships SET status = ? WHERE community_id = ? AND user_id = ?")
    .bind(status, COMMUNITY_ID, userId)
    .run();
  await logAdmin(actor, `member.${status}`, userId,
    opts.hideContent ? "content hidden" : opts.purgeContent ? "content purged" : "");
  return memberDetail(userId);
}

// Pure CSV builder. Unit-tested.
export function membersCsv(rows: MemberRow[]): string {
  const esc = (v: string) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = ["name,email,tier,status,trusted,joined_at"];
  for (const r of rows) {
    lines.push([esc(r.display_name), esc(r.email), r.tier, r.status, r.trusted ? "yes" : "no", r.joined_at].join(","));
  }
  return lines.join("\n");
}

// Honest export (audit M12): every filtered member, fetched in chunks.
// No silent cap; count returned equals rows in the CSV.
export async function exportMembers(q: MemberQuery): Promise<{ csv: string; count: number }> {
  const db = await getDb();
  const { where, binds } = memberWhere(q);
  const list: MemberRow[] = [];
  const chunk = 5000;
  for (let offset = 0; ; offset += chunk) {
    const rows = await db
      .prepare(`${SELECT} WHERE ${where} ORDER BY m.joined_at ASC LIMIT ? OFFSET ?`)
      .bind(...binds, chunk, offset)
      .all<MemberRow>();
    const batch = rows.results ?? [];
    list.push(...batch);
    if (batch.length < chunk) break;
  }
  return { csv: membersCsv(list), count: list.length };
}

// Pure: chunk an id list for IN(...) binds. Unit-tested.
export function chunks<T>(items: T[], size = 400): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export type BulkMemberAction = "tier" | "trust" | "untrust" | "ban" | "remove";

// Bulk member actions (audit C8). Targets: explicit ids, or every member
// matching the filter when allFiltered. One admin-log entry with the count.
export async function bulkMembers(
  actor: string,
  opts: { ids?: string[]; allFiltered?: boolean; query: MemberQuery; action: BulkMemberAction; slot?: string; durationDays?: number | null; hideContent?: boolean },
): Promise<{ count: number }> {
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
  // Bulk ban/remove never touches the explicit owner.
  if (opts.action === "ban" || opts.action === "remove") {
    const ownerId = await currentOwnerId();
    if (ownerId) ids = ids.filter((id) => id !== ownerId);
  }
  if (!ids.length) return { count: 0 };
  if (opts.action === "tier") {
    // Bulk tier is a grant, not a silent lifetime set: explicit duration
    // required for a paid slot (null = lifetime, chosen). Standard is an
    // explicit reset. Only active members can be granted; others skip.
    const slot = (opts.slot ?? "standard") as TierSlot;
    const duration = slot === "standard" ? null : requireExplicitDuration(opts.durationDays);
    let count = 0;
    for (const id of ids) {
      try {
        if (slot === "standard") await revokeTier(id, actor, { log: false });
        else await grantEntitlement(id, slot, duration, actor, "bulk", { log: false });
        count++;
      } catch { /* non-active member: skipped, not counted */ }
    }
    await logAdmin(actor, `member.bulk-tier.${slot}`,
      `${count} members ${duration === null ? "lifetime" : `${duration}d`}`);
    return { count };
  }
  if (opts.action === "ban" || opts.action === "remove") {
    for (const id of ids) {
      await writeTombstone(actor, id, opts.action === "ban" ? "ban" : "removed", !!opts.hideContent);
      if (opts.hideContent) await hideMemberContent(id);
    }
  }
  for (const part of chunks(ids)) {
    const ph = part.map(() => "?").join(",");
    if (opts.action === "remove") {
      await db.prepare(`DELETE FROM community_overrides WHERE community_id = ? AND user_id IN (${ph})`).bind(COMMUNITY_ID, ...part).run();
      await db.prepare(`DELETE FROM community_entitlement_grants WHERE community_id = ? AND user_id IN (${ph})`).bind(COMMUNITY_ID, ...part).run();
      await db.prepare(`DELETE FROM community_memberships WHERE community_id = ? AND user_id IN (${ph})`).bind(COMMUNITY_ID, ...part).run();
    } else {
      const set =
        opts.action === "ban" ? "status = 'banned'" :
        `trusted = ${opts.action === "trust" ? 1 : 0}`;
      await db.prepare(`UPDATE community_memberships SET ${set} WHERE community_id = ? AND user_id IN (${ph})`).bind(COMMUNITY_ID, ...part).run();
    }
  }
  await logAdmin(actor, `member.bulk-${opts.action}`, `${ids.length} members`);
  return { count: ids.length };
}
