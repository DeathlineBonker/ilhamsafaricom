// Community identity (Henry, 2026-12-19): two doors, fully separate.
// Community = Better Auth only. EmDash CMS = internal team only.
// No bridge, no ceremony, no link table: a community role lives on
// the membership row (member|staff|editor|admin; owner is
// community.owner_user_id), and the Better Auth account that owns a
// membership is stamped on it (ba_user_id). Domain rows keep keying
// on membership.user_id (the person id), so nothing moves.
import { ADMIN_ROLE, COMMUNITY_ID, EDITOR_ROLE, MODERATOR_ROLE, SUBSCRIBER_ROLE } from "./constants";
import { canRoleNumber } from "./capability";
import type { D1DatabaseLike } from "./schema";
import { getDb } from "./store";
import { MEMBERSHIP_ROLES } from "./rules";
export { MEMBERSHIP_ROLES };

/** EmDash session user shape (locals.user). Type only: the
 *  community never resolves identity from this door. */
export interface EmDashIdentity {
  id: string;
  email?: string | null;
  name?: string | null;
  role?: number | null;
  disabled?: boolean | number | null;
  avatarUrl?: string | null;
  image?: unknown;
}

/** Better Auth session user (auth.api.getSession().user shape). */
export interface BetterAuthIdentity {
  id: string;
  email?: string | null;
  name?: string | null;
  image?: string | null;
  emailVerified?: boolean | number | null;
}

/** Derived from MEMBERSHIP_ROLES (rules.ts, the one owner;
 *  re-exported above). */
export type MembershipRole = typeof MEMBERSHIP_ROLES[number];

export const ROLE_NUMBER: Record<MembershipRole, number> = {
  member: SUBSCRIBER_ROLE,
  moderator: MODERATOR_ROLE,
  editor: EDITOR_ROLE,
};

export const membershipRoleOf = (value: unknown): MembershipRole =>
  (MEMBERSHIP_ROLES as readonly unknown[]).includes(value)
    ? value as MembershipRole : "member";

/** The one viewer shape (mirrors src/env.d.ts). */
export interface ResolvedPerson {
  personId: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  member: { baUserId: string } | null;
  staff: { role: number } | null;
  effectiveRole: number;
}

export const isActiveMember = (
  status: string | null | undefined, role: number | null | undefined,
): boolean => status === "active" || canRoleNumber(role, "gate.view");

export const normalizeEmail = (email: string | null | undefined): string =>
  (email ?? "").trim().toLowerCase();

async function dbOr(db?: D1DatabaseLike): Promise<D1DatabaseLike> {
  return db ?? (await getDb());
}

/** Append one auth audit event. Best-effort: never break sign-in. */
export async function auditAuthEvent(
  event: { event: string; personId?: string | null; actorPersonId?: string | null; detail?: string },
  db?: D1DatabaseLike,
): Promise<boolean> {
  try {
    const database = await dbOr(db);
    await database.prepare(
      `INSERT INTO community_auth_audit
         (id, person_id, actor_person_id, event, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      crypto.randomUUID(), event.personId ?? null,
      event.actorPersonId ?? null, event.event,
      (event.detail ?? "").slice(0, 500), new Date().toISOString(),
    ).run();
    return true;
  } catch {
    return false;
  }
}

interface MembershipIdentityRow {
  user_id: string;
  email: string;
  status: string;
  role: string;
  ba_user_id: string | null;
  owner_user_id: string | null;
}

/** Resolve a Better Auth session to the community person.
 *  Membership stamped with this BA account, or (first sign-in after
 *  migration) the active membership carrying this verified email.
 *  Owner/staff row wins over a plain shadow row created
 *  pre-cleanup; the stamp moves to the winner and the shadow
 *  becomes 'merged' history. A brand-new person resolves to their
 *  BA id; joinCommunity creates membership user_id = ba_user_id. */
export async function resolveBetterAuthPerson(
  baUser: BetterAuthIdentity, db?: D1DatabaseLike,
): Promise<ResolvedPerson> {
  const database = await dbOr(db);
  const email = normalizeEmail(baUser.email);
  const verified = baUser.emailVerified === true || baUser.emailVerified === 1;
  let row: MembershipIdentityRow | null = null;
  try {
    row = await database.prepare(
      `SELECT m.user_id, m.email, m.status, m.role, m.ba_user_id, c.owner_user_id
         FROM community_memberships m
         JOIN community c ON c.id = m.community_id
        WHERE m.community_id = ?
          AND (m.ba_user_id = ? OR (? = 1 AND ? <> '' AND lower(m.email) = ? AND m.status = 'active'))
        ORDER BY (m.user_id = c.owner_user_id) DESC,
                 CASE m.role WHEN 'editor' THEN 2 WHEN 'moderator' THEN 1 ELSE 0 END DESC,
                 (m.ba_user_id = ?) DESC, m.joined_at ASC
        LIMIT 1`,
    ).bind(COMMUNITY_ID, baUser.id, verified ? 1 : 0, email, email, baUser.id)
      .first<MembershipIdentityRow>();
  } catch {
    row = null;
  }
  if (!row) {
    return {
      personId: baUser.id, email, name: baUser.name ?? "",
      avatarUrl: baUser.image ?? null,
      member: { baUserId: baUser.id }, staff: null,
      effectiveRole: SUBSCRIBER_ROLE,
    };
  }
  if (row.ba_user_id !== baUser.id) {
    try {
      await database.prepare(
        `UPDATE community_memberships SET status = 'merged', ba_user_id = NULL
          WHERE community_id = ? AND ba_user_id = ? AND user_id <> ? AND email = ''`,
      ).bind(COMMUNITY_ID, baUser.id, row.user_id).run();
      await database.prepare(
        `UPDATE community_memberships SET ba_user_id = ?
          WHERE community_id = ? AND user_id = ?`,
      ).bind(baUser.id, COMMUNITY_ID, row.user_id).run();
    } catch { /* next request retries; resolution already correct */ }
  }
  const isOwner = !!row.owner_user_id && row.user_id === row.owner_user_id;
  const effectiveRole = isOwner ? ADMIN_ROLE : ROLE_NUMBER[membershipRoleOf(row.role)];
  return {
    personId: row.user_id,
    email: row.email || email,
    name: baUser.name ?? "",
    avatarUrl: baUser.image ?? null,
    member: { baUserId: baUser.id },
    staff: canRoleNumber(effectiveRole, "gate.view", { isOwner })
      ? { role: effectiveRole } : null,
    effectiveRole,
  };
}

/** Role number from membership (owner = admin number). */
export async function membershipRoleNumber(
  personId: string, db?: D1DatabaseLike,
): Promise<number | null> {
  if (!personId) return null;
  try {
    const database = await dbOr(db);
    const row = await database.prepare(
      `SELECT m.role, c.owner_user_id FROM community_memberships m
         JOIN community c ON c.id = m.community_id
        WHERE m.community_id = ? AND m.user_id = ? AND m.status = 'active'
        LIMIT 1`,
    ).bind(COMMUNITY_ID, personId)
      .first<{ role: string; owner_user_id: string | null }>();
    if (!row) return null;
    if (row.owner_user_id === personId) return ADMIN_ROLE;
    return ROLE_NUMBER[membershipRoleOf(row.role)];
  } catch {
    return null;
  }
}

/** Staff roster from memberships: personId -> role number. */
export async function membershipStaffRoles(
  db?: D1DatabaseLike, minRole: number = MODERATOR_ROLE,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const database = await dbOr(db);
    const rows = await database.prepare(
      `SELECT m.user_id, m.role, c.owner_user_id
         FROM community_memberships m
         JOIN community c ON c.id = m.community_id
        WHERE m.community_id = ? AND m.status = 'active'
          AND (m.role IN ('moderator','editor') OR m.user_id = c.owner_user_id)`,
    ).bind(COMMUNITY_ID)
      .all<{ user_id: string; role: string; owner_user_id: string | null }>();
    for (const r of rows.results ?? []) {
      const n = r.owner_user_id === r.user_id
        ? ADMIN_ROLE : ROLE_NUMBER[membershipRoleOf(r.role)];
      if (n >= minRole) out.set(r.user_id, n);
    }
  } catch { /* pre-v42: empty roster */ }
  return out;
}

export async function membershipStaffPersonIds(
  db?: D1DatabaseLike, minRole: number = MODERATOR_ROLE,
): Promise<string[]> {
  return [...(await membershipStaffRoles(db, minRole)).keys()];
}

/** Ban/remove: revoke BA sessions via stamped ba_user_id. */
export async function revokeBetterAuthSessionsForPersons(
  personIds: string[], actorPersonId?: string | null, db?: D1DatabaseLike,
): Promise<{ revoked: number }> {
  const ids = [...new Set(personIds.filter(Boolean))];
  if (ids.length === 0) return { revoked: 0 };
  const database = await dbOr(db);
  let revoked = 0;
  for (const personId of ids) {
    try {
      const row = await database.prepare(
        `SELECT ba_user_id FROM community_memberships
          WHERE community_id = ? AND user_id = ? LIMIT 1`,
      ).bind(COMMUNITY_ID, personId).first<{ ba_user_id: string | null }>();
      const res = await database.prepare(
        "DELETE FROM ba_session WHERE userId = ?",
      ).bind(row?.ba_user_id ?? personId).run() as { meta?: { changes?: number } };
      revoked += res.meta?.changes ?? 0;
    } catch { /* ba tables absent */ }
  }
  if (revoked > 0)
    await auditAuthEvent(
      { event: "ba-sessions-revoked", actorPersonId, detail: String(revoked) },
      database).catch(() => false);
  return { revoked };
}

export const revokeBetterAuthSessionsForPerson = (
  personId: string, actorPersonId?: string | null, db?: D1DatabaseLike,
): Promise<{ revoked: number }> =>
  revokeBetterAuthSessionsForPersons([personId], actorPersonId, db);
