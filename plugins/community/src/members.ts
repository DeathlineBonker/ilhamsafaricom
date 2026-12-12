// Member management (Admin Depth A): server-side search/filter/sort/pagination
// so the dashboard stays usable at 10,000 members. One data door, like store.ts.
import { COMMUNITY_ID } from "./constants";
import { getDb } from "./store";
import type { MemberDetail, MemberListResult, MemberRow } from "./rules";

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
  if (q.tier) { clauses.push("m.tier = ?"); binds.push(q.tier); }
  if (q.status) { clauses.push("m.status = ?"); binds.push(q.status); }
  if (q.trusted !== undefined) { clauses.push("m.trusted = ?"); binds.push(q.trusted ? 1 : 0); }
  return { where: clauses.join(" AND "), binds };
}

const SELECT = `SELECT m.user_id, m.email, COALESCE(p.display_name, '') AS display_name,
  m.status, m.joined_at, m.tier, m.trusted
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
    .prepare("SELECT resource_type, resource_id FROM community_overrides WHERE community_id = ? AND user_id = ?")
    .bind(COMMUNITY_ID, userId)
    .all<{ resource_type: string; resource_id: string }>();
  return {
    ...member,
    post_count: counts?.posts ?? 0,
    comment_count: counts?.comments ?? 0,
    lessons_done: counts?.lessons_done ?? 0,
    overrides: overrides.results ?? [],
  };
}

export async function logAdmin(actor: string, action: string, target: string, detail = ""): Promise<void> {
  const db = await getDb();
  await db
    .prepare("INSERT INTO community_admin_log (id, community_id, actor, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), COMMUNITY_ID, actor, action, target, detail, new Date().toISOString())
    .run();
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
export async function setStatus(actor: string, userId: string, status: string): Promise<MemberDetail | null> {
  const db = await getDb();
  if (status === "removed") {
    await db.prepare("DELETE FROM community_overrides WHERE community_id = ? AND user_id = ?").bind(COMMUNITY_ID, userId).run();
    await db.prepare("DELETE FROM community_memberships WHERE community_id = ? AND user_id = ?").bind(COMMUNITY_ID, userId).run();
    await logAdmin(actor, "member.removed", userId);
    return null;
  }
  await db
    .prepare("UPDATE community_memberships SET status = ? WHERE community_id = ? AND user_id = ?")
    .bind(status, COMMUNITY_ID, userId)
    .run();
  await logAdmin(actor, `member.${status}`, userId);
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

export async function exportMembers(q: MemberQuery): Promise<{ csv: string; count: number }> {
  const db = await getDb();
  const { where, binds } = memberWhere(q);
  const rows = await db
    .prepare(`${SELECT} WHERE ${where} ORDER BY m.joined_at ASC LIMIT 10000`)
    .bind(...binds)
    .all<MemberRow>();
  const list = rows.results ?? [];
  return { csv: membersCsv(list), count: list.length };
}
