// Identity link + resolver (Better Auth contract B2, §3–§5; audit
// amendment §4 "wajib sebelum B2"). One person, two auth doors:
// Better Auth (member, all tiers) and EmDash (internal team). Each
// door's user id is an alias in community_identity_links pointing at
// the canonical person_id the community domain already keys on
// (memberships, tiers, gates, payment buyer). Existing people keep
// person_id = their EmDash user id, so no domain row ever moves.
//
// Linking rules are contract §4, not improvisation:
// - verified-email auto-link only on an exact case-insensitive match
//   against the membership email with exactly ONE candidate person;
// - Henry 2026-12-17: two user systems, never mixed by email.
//   Better Auth = community member; EmDash auth = internal team.
//   A verified email may link a Better Auth user to an existing
//   NON-STAFF membership only. Staff/owner rights NEVER come from
//   email: they need the both-sessions ceremony or owner approval.
//   A staff email with no membership (hello@) is simply a new
//   community member on the Better Auth door (sign-in auto-join,
//   Standard) and keeps staff rights only on the EmDash door;
// - links are written only from server-side authenticated sessions,
//   never from client input; a client-supplied person_id is ignored
//   by construction (no function here accepts one from a request).
import { COMMUNITY_ID, STAFF_ROLE, SUBSCRIBER_ROLE, staffRoleSql } from "./constants";
import { canRoleNumber } from "./capability";
import { avatarUrlFromIdentity } from "./rules";
import type { D1DatabaseLike } from "./schema";
import { currentOwnerId, getDb } from "./store";

export type IdentityProvider = "better-auth" | "emdash";
export type LinkMethod =
  | "verified-email" | "both-sessions" | "owner-approved" | "created";

export interface IdentityLink {
  person_id: string;
  provider: IdentityProvider;
  provider_user_id: string;
  email_at_link: string;
  link_method: LinkMethod;
  created_at: string;
}

/** EmDash session user (locals.user / ctx.user shape). */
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

/** The one viewer shape (contract §3, mirrors src/env.d.ts). */
export interface ResolvedPerson {
  personId: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  /** Better Auth session present (member door). */
  member: { baUserId: string } | null;
  /** Staff identity: live EmDash staff session, or a ceremony /
   *  owner-approved door link whose EmDash row still carries a
   *  staff role. Never from verified email alone. */
  staff: { emdashUserId: string; role: number } | null;
  /** Existing role semantics (constants predicates): admin / staff / member / anon. */
  effectiveRole: number;
}

/** Placeholder person id for an unlinked Better Auth user whose
 *  provisioning has not landed yet (Stage 2). It may READ as a
 *  signed-in visitor; it must never write domain rows. */
export const isPlaceholderPersonId = (id: string | null | undefined): boolean =>
  !!id && id.startsWith("better-auth:");

/** The one member-status formula (Stage 2): every surface asks
 *  here instead of re-deriving `status === "active" || staff`. */
export const isActiveMember = (
  status: string | null | undefined, role: number | null | undefined,
): boolean => status === "active" || canRoleNumber(role, "gate.view");

export class IdentityLinkError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const nowIso = () => new Date().toISOString();
export const normalizeEmail = (email: string | null | undefined): string =>
  (email ?? "").trim().toLowerCase();

async function dbOr(db?: D1DatabaseLike): Promise<D1DatabaseLike> {
  return db ?? (await getDb());
}

const isMissingTable = (e: unknown): boolean =>
  e instanceof Error && /no such table/i.test(e.message);

// ---------- Audit (community_auth_audit, starts at B2) ----------

/** Append one auth audit event. Best-effort by design: an audit write
 *  failure (e.g. table not yet migrated on a parallel deploy) must
 *  never break sign-in or linking, but it is logged by category so a
 *  silently dead audit trail is visible in Worker logs. Detail must
 *  never carry emails, tokens, or cookie values — reasons only. */
export async function auditAuthEvent(
  event: {
    event: string;
    personId?: string | null;
    actorPersonId?: string | null;
    detail?: string;
  },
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
      (event.detail ?? "").slice(0, 500), nowIso(),
    ).run();
    return true;
  } catch (e) {
    console.error(
      `[identity] auth audit write failed: ${e instanceof Error ? e.name : "unknown"}`,
    );
    return false;
  }
}

// ---------- Link lookup ----------

/** One link by door + door user id. A missing table (pre-v37 database
 *  during a parallel deploy) reads as "no link", never a crash: the
 *  legacy EmDash path must keep working exactly as before B2. */
export async function findIdentityLink(
  provider: IdentityProvider, providerUserId: string, db?: D1DatabaseLike,
): Promise<IdentityLink | null> {
  if (!providerUserId) return null;
  try {
    const database = await dbOr(db);
    const row = await database.prepare(
      `SELECT person_id, provider, provider_user_id, email_at_link,
              link_method, created_at
         FROM community_identity_links
        WHERE provider = ? AND provider_user_id = ?`,
    ).bind(provider, providerUserId).first<IdentityLink>();
    return row ?? null;
  } catch (e) {
    if (isMissingTable(e)) return null;
    throw e;
  }
}

export async function linksForPerson(
  personId: string, db?: D1DatabaseLike,
): Promise<IdentityLink[]> {
  if (!personId) return [];
  try {
    const database = await dbOr(db);
    const rows = await database.prepare(
      `SELECT person_id, provider, provider_user_id, email_at_link,
              link_method, created_at
         FROM community_identity_links WHERE person_id = ?`,
    ).bind(personId).all<IdentityLink>();
    return rows.results ?? [];
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

export const personIdForProvider = async (
  provider: IdentityProvider, providerUserId: string, db?: D1DatabaseLike,
): Promise<string | null> =>
  (await findIdentityLink(provider, providerUserId, db))?.person_id ?? null;

export const personIdForEmDash = (
  emdashUserId: string, db?: D1DatabaseLike,
): Promise<string | null> => personIdForProvider("emdash", emdashUserId, db);

export const personIdForBetterAuth = (
  baUserId: string, db?: D1DatabaseLike,
): Promise<string | null> => personIdForProvider("better-auth", baUserId, db);

/** Insert one link, idempotently. Returns the resulting link, or null
 *  when a conflicting link already exists (this door id belongs to a
 *  different person, or the person already has a different id on this
 *  door) — conflicts are never overwritten, they are merge-manual
 *  territory (contract §8). */
async function insertLink(
  link: {
    personId: string; provider: IdentityProvider; providerUserId: string;
    email: string; method: LinkMethod;
  },
  db: D1DatabaseLike,
): Promise<IdentityLink | null> {
  await db.prepare(
    `INSERT OR IGNORE INTO community_identity_links
       (person_id, provider, provider_user_id, email_at_link, link_method, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(
    link.personId, link.provider, link.providerUserId,
    normalizeEmail(link.email), link.method, nowIso(),
  ).run();
  const row = await findIdentityLink(link.provider, link.providerUserId, db);
  return row && row.person_id === link.personId ? row : null;
}

// ---------- Provisioning existing people ----------

/** Provision EmDash links for everyone who already exists: every
 *  membership (any status — identity exists even when banned/left;
 *  the membership gate still decides access) plus the explicit owner,
 *  with person_id = EmDash user id. Any existing staff account gets
 *  its identity mapping this way before cutover: its membership row
 *  provisions it, no mailbox or Better Auth login needed. MCP is
 *  agent-agnostic and EmDash-first; it never depends on an email
 *  account for a specific AI agent.
 *  Idempotent (INSERT OR IGNORE); returns how many links were new. */
export async function provisionExistingEmDashLinks(
  db?: D1DatabaseLike,
): Promise<number> {
  const database = await dbOr(db);
  const now = nowIso();
  const fromMemberships = await database.prepare(
    `INSERT OR IGNORE INTO community_identity_links
       (person_id, provider, provider_user_id, email_at_link, link_method, created_at)
     SELECT user_id, 'emdash', user_id, lower(email), 'created', ?
       FROM community_memberships WHERE community_id = ?`,
  ).bind(now, COMMUNITY_ID).run() as { meta?: { changes?: number } };
  const ownerId = await currentOwnerId(database);
  let ownerInserted = 0;
  if (ownerId) {
    const res = await database.prepare(
      `INSERT OR IGNORE INTO community_identity_links
         (person_id, provider, provider_user_id, email_at_link, link_method, created_at)
       VALUES (?, 'emdash', ?, COALESCE(
         (SELECT lower(email) FROM community_memberships
           WHERE community_id = ? AND user_id = ?), ''), 'created', ?)`,
    ).bind(ownerId, ownerId, COMMUNITY_ID, ownerId, now).run() as
      { meta?: { changes?: number } };
    ownerInserted = res.meta?.changes ?? 0;
  }
  // Staff EmDash users without a membership yet (invited team who
  // never reached the feed — hello@) are existing people too:
  // provision their EmDash link so MCP/Manage resolve them instead
  // of failing closed. Read-only on the EmDash users table; a
  // missing table (parallel/test database) provisions nobody.
  let staffInserted = 0;
  try {
    const res = await database.prepare(
      `INSERT OR IGNORE INTO community_identity_links
         (person_id, provider, provider_user_id, email_at_link, link_method, created_at)
       SELECT id, 'emdash', id, lower(email), 'created', ?
         FROM users WHERE ${staffRoleSql("role")} AND COALESCE(disabled, 0) = 0`,
    ).bind(now).run() as { meta?: { changes?: number } };
    staffInserted = res.meta?.changes ?? 0;
  } catch { /* users table absent: memberships+owner above still stand */ }
  const inserted = (fromMemberships.meta?.changes ?? 0) + ownerInserted + staffInserted;
  if (inserted > 0)
    await auditAuthEvent({
      event: "identity.provision-existing",
      detail: `links=${inserted}`,
    }, database);
  return inserted;
}

// ---------- Verified-email auto-link (existing member, §4.2) ----------

export type VerifiedEmailLinkResult =
  | { linked: true; personId: string; alreadyLinked: boolean }
  | {
      linked: false;
      reason:
        | "unverified-email" | "no-candidate" | "ambiguous"
        | "staff-requires-ceremony" | "conflict";
    };

/** The existing NON-STAFF member a verified email belongs to, if
 *  exactly one. Membership rows only — EmDash user rows are the
 *  internal-team system and are never candidates by email. A
 *  candidate who is staff by LIVE EmDash role (never the mirrored
 *  staff_role — a stale mirror must not refuse, Kontrak D) or the
 *  explicit owner is refused: staff rights need the
 *  ceremony / owner approval, never email (Henry 2026-12-17). */
async function verifiedEmailCandidate(
  email: string, db: D1DatabaseLike,
): Promise<{ personId: string } | "ambiguous" | "staff" | null> {
  const memberships = await db.prepare(
    `SELECT user_id FROM community_memberships
      WHERE community_id = ? AND email <> '' AND lower(email) = ?`,
  ).bind(COMMUNITY_ID, email).all<{ user_id: string }>();
  const rows = memberships.results ?? [];
  const personIds = new Set(rows.map((r) => r.user_id));
  if (personIds.size === 0) return null;
  if (personIds.size > 1) return "ambiguous";
  const personId = [...personIds][0];
  if ((await currentOwnerId(db)) === personId) return "staff";
  // Live EmDash role only (read-only, by id via the identity link —
  // never an email lookup into the internal-team system, and never
  // the staff_role mirror).
  const liveRole = await liveEmDashRoleForPerson(personId, db);
  if (canRoleNumber(liveRole, "gate.view")) return "staff";
  return { personId };
}

/** Link a Better Auth user to an existing NON-STAFF member when
 *  the BA email is verified and matches exactly one membership.
 *  Staff/owner candidates are refused (staff-requires-ceremony):
 *  email never lifts internal-team rights. Unverified, no match,
 *  or ambiguous creates NO link; the person enters as a new
 *  community member (sign-in auto-join). */
export async function linkBetterAuthVerifiedEmail(
  baUser: BetterAuthIdentity, db?: D1DatabaseLike,
): Promise<VerifiedEmailLinkResult> {
  const database = await dbOr(db);
  const existing = await findIdentityLink("better-auth", baUser.id, database);
  if (existing)
    return { linked: true, personId: existing.person_id, alreadyLinked: true };
  const email = normalizeEmail(baUser.email);
  if (!email || !(baUser.emailVerified === true || baUser.emailVerified === 1)) {
    await auditAuthEvent({
      event: "identity.link-refused", detail: "verified-email:unverified-email",
    }, database);
    return { linked: false, reason: "unverified-email" };
  }
  const candidate = await verifiedEmailCandidate(email, database);
  if (candidate === null) {
    await auditAuthEvent({
      event: "identity.link-refused", detail: "verified-email:no-candidate",
    }, database);
    return { linked: false, reason: "no-candidate" };
  }
  if (candidate === "ambiguous") {
    await auditAuthEvent({
      event: "identity.link-refused", detail: "verified-email:ambiguous",
    }, database);
    return { linked: false, reason: "ambiguous" };
  }
  if (candidate === "staff") {
    await auditAuthEvent({
      event: "identity.link-refused",
      detail: "verified-email:staff-requires-ceremony",
    }, database);
    return { linked: false, reason: "staff-requires-ceremony" };
  }
  const { personId } = candidate;
  const link = await insertLink({
    personId, provider: "better-auth", providerUserId: baUser.id,
    email, method: "verified-email",
  }, database);
  if (!link) {
    await auditAuthEvent({
      event: "identity.link-refused", personId,
      detail: "verified-email:conflict",
    }, database);
    return { linked: false, reason: "conflict" };
  }
  await auditAuthEvent({
    event: "identity.linked", personId, actorPersonId: personId,
    detail: "better-auth:verified-email",
  }, database);
  return { linked: true, personId, alreadyLinked: false };
}

/** Reassign a door link from a placeholder person to the real one.
 *  Only when the placeholder owns NO membership (nothing domain-keyed
 *  would be orphaned); a placeholder with a membership is a manual
 *  merge and returns false. Audited as identity.merged. */
async function mergePlaceholderPerson(
  input: { fromPersonId: string; toPersonId: string; provider: IdentityProvider;
           providerUserId: string; email: string; method: LinkMethod;
           actorPersonId?: string | null },
  db: D1DatabaseLike,
): Promise<boolean> {
  if (input.fromPersonId === input.toPersonId) return true;
  const membership = await db.prepare(
    `SELECT 1 AS x FROM community_memberships
      WHERE community_id = ? AND user_id = ? LIMIT 1`,
  ).bind(COMMUNITY_ID, input.fromPersonId).first<{ x: number }>();
  if (membership) return false;
  await db.prepare(
    `UPDATE community_identity_links
        SET person_id = ?, link_method = ?, email_at_link = ?
      WHERE provider = ? AND provider_user_id = ? AND person_id = ?`,
  ).bind(input.toPersonId, input.method, normalizeEmail(input.email),
    input.provider, input.providerUserId, input.fromPersonId).run();
  const row = await findIdentityLink(input.provider, input.providerUserId, db);
  if (!row || row.person_id !== input.toPersonId) return false;
  await auditAuthEvent({
    event: "identity.merged", personId: input.toPersonId,
    actorPersonId: input.actorPersonId ?? input.toPersonId,
    detail: `${input.provider}:${input.method}`,
  }, db);
  return true;
}

/** Ensure a Better Auth user has a person (contract §4.1/§4.2): the
 *  existing link if any, else the verified-email link to an existing
 *  member, else a brand-new person_id with link_method='created'.
 *  Membership itself is NOT created here — sign-in auto-join lives
 *  in store.joinCommunity (public, open community). A staff email
 *  does NOT link here: that person is a new Standard member on
 *  this door; team rights stay on the EmDash door until the
 *  ceremony / owner approval links them. */
export async function ensureBetterAuthPerson(
  baUser: BetterAuthIdentity, db?: D1DatabaseLike,
): Promise<{ personId: string; created: boolean }> {
  const database = await dbOr(db);
  const existingLink = await findIdentityLink("better-auth", baUser.id, database);
  if (existingLink) return { personId: existingLink.person_id, created: false };
  const verified = await linkBetterAuthVerifiedEmail(baUser, database);
  if (verified.linked) return { personId: verified.personId, created: false };
  const personId = crypto.randomUUID();
  const link = await insertLink({
    personId, provider: "better-auth", providerUserId: baUser.id,
    email: baUser.email ?? "", method: "created",
  }, database);
  if (!link) {
    // Lost a race with a concurrent first sign-in: use the winner.
    const winner = await personIdForBetterAuth(baUser.id, database);
    if (winner) return { personId: winner, created: false };
    throw new IdentityLinkError(
      "IDENTITY_LINK_CONFLICT",
      "This account could not be linked. Contact the community owner.",
    );
  }
  await auditAuthEvent({
    event: "identity.person-created", personId, actorPersonId: personId,
    detail: "better-auth:created",
  }, database);
  return { personId, created: true };
}

// ---------- Staff ceremony + owner approval (§5) ----------

/** Both-sessions ceremony: the same browser holds an EmDash staff
 *  session AND a Better Auth session, and the server verifies both
 *  emails are the same. Writes whichever link is missing with
 *  link_method='both-sessions'. Different emails are refused (the
 *  owner-approved path exists for that), and two links already
 *  pointing at different people are a manual merge, never an
 *  overwrite. Returns the canonical person_id. */
export async function linkBothSessions(
  input: { emdashUser: EmDashIdentity; baUser: BetterAuthIdentity },
  db?: D1DatabaseLike,
): Promise<{ personId: string }> {
  const database = await dbOr(db);
  const emdashEmail = normalizeEmail(input.emdashUser.email);
  const baEmail = normalizeEmail(input.baUser.email);
  if (!emdashEmail || !baEmail || emdashEmail !== baEmail)
    throw new IdentityLinkError(
      "IDENTITY_EMAIL_MISMATCH",
      "Both sessions must use the same email to link team access.",
    );
  const [emdashLink, baLink] = await Promise.all([
    findIdentityLink("emdash", input.emdashUser.id, database),
    findIdentityLink("better-auth", input.baUser.id, database),
  ]);
  if (emdashLink && baLink && emdashLink.person_id !== baLink.person_id) {
    // BA-first staff: sign-in auto-join created a member person on
    // the BA door while provisioning created an EmDash-door person
    // with no membership. Both sessions are proven here (that is
    // the ceremony, not email), so the empty provisioned person
    // folds into the member person. Symmetric case folds the
    // empty BA placeholder into the EmDash person. Two people who
    // both own memberships stay a manual owner merge.
    const folded =
      (emdashLink.link_method === "created"
        && normalizeEmail(emdashLink.email_at_link) === emdashEmail
        && await mergePlaceholderPerson({
        fromPersonId: emdashLink.person_id, toPersonId: baLink.person_id,
        provider: "emdash", providerUserId: input.emdashUser.id,
        email: emdashEmail, method: "both-sessions",
        actorPersonId: baLink.person_id,
      }, database))
      || (baLink.link_method === "created"
        && normalizeEmail(baLink.email_at_link) === baEmail
        && await mergePlaceholderPerson({
        fromPersonId: baLink.person_id, toPersonId: emdashLink.person_id,
        provider: "better-auth", providerUserId: input.baUser.id,
        email: baEmail, method: "both-sessions",
        actorPersonId: emdashLink.person_id,
      }, database));
    if (!folded)
      throw new IdentityLinkError(
        "IDENTITY_PERSON_CONFLICT",
        "These accounts belong to different people. Ask the owner to merge them.",
      );
    const personId = (await findIdentityLink("better-auth", input.baUser.id, database))!.person_id;
    await auditAuthEvent({
      event: "identity.linked", personId, actorPersonId: personId,
      detail: "both-sessions:folded-placeholder",
    }, database);
    return { personId };
  }
  const personId = emdashLink?.person_id ?? baLink?.person_id
    ?? input.emdashUser.id;
  const writes: Array<Parameters<typeof insertLink>[0]> = [];
  if (!emdashLink) writes.push({
    personId, provider: "emdash", providerUserId: input.emdashUser.id,
    email: emdashEmail, method: "both-sessions",
  });
  if (!baLink) writes.push({
    personId, provider: "better-auth", providerUserId: input.baUser.id,
    email: baEmail, method: "both-sessions",
  });
  for (const write of writes) {
    if (!(await insertLink(write, database)))
      throw new IdentityLinkError(
        "IDENTITY_LINK_CONFLICT",
        "These accounts could not be linked. Ask the owner to merge them.",
      );
  }
  if (writes.length)
    await auditAuthEvent({
      event: "identity.linked", personId, actorPersonId: personId,
      detail: `both-sessions:${writes.map((w) => w.provider).join(",")}`,
    }, database);
  return { personId };
}

/** Owner-approved link: the explicit community owner attaches a door
 *  id to a person by hand. This is the provisioning path for service
 *  accounts that cannot run the ceremony (e.g. a staff account
 *  without a membership) and for staff whose two
 *  doors use different emails. Actor must BE the explicit owner
 *  (community.owner_user_id) — admin role alone is not enough. */
export async function ownerApprovedLink(
  input: {
    actorPersonId: string; personId: string; provider: IdentityProvider;
    providerUserId: string; email?: string;
  },
  db?: D1DatabaseLike,
): Promise<{ personId: string }> {
  const database = await dbOr(db);
  const ownerId = await currentOwnerId(database);
  if (!ownerId || input.actorPersonId !== ownerId)
    throw new IdentityLinkError(
      "IDENTITY_NOT_OWNER",
      "Only the community owner can approve an identity link.",
    );
  let link = await insertLink({
    personId: input.personId, provider: input.provider,
    providerUserId: input.providerUserId, email: input.email ?? "",
    method: "owner-approved",
  }, database);
  if (!link) {
    // Escape hatch for a placeholder person minted by an early
    // sign-in: the owner can merge it into the real person when the
    // placeholder owns no membership (hello@ case).
    const existing = await findIdentityLink(input.provider, input.providerUserId, database);
    if (existing && await mergePlaceholderPerson({
      fromPersonId: existing.person_id, toPersonId: input.personId,
      provider: input.provider, providerUserId: input.providerUserId,
      email: input.email ?? existing.email_at_link, method: "owner-approved",
      actorPersonId: input.actorPersonId,
    }, database))
      link = await findIdentityLink(input.provider, input.providerUserId, database);
  }
  if (!link)
    throw new IdentityLinkError(
      "IDENTITY_LINK_CONFLICT",
      "That account is already linked to a different person.",
    );
  await auditAuthEvent({
    event: "identity.linked", personId: input.personId,
    actorPersonId: input.actorPersonId,
    detail: `${input.provider}:owner-approved`,
  }, database);
  return { personId: input.personId };
}

// ---------- Resolver (§3) ----------

/** Read the linked EmDash user row (role + disabled) read-only, so a
 *  role change or disable in EmDash applies to the community at once
 *  without an EmDash session (§5.4). Any failure — table absent in a
 *  test/parallel database, row deleted, column shape drift — fails
 *  CLOSED for staff elevation (null) while the member session itself
 *  keeps working. Writing EmDash core tables stays forbidden. */
async function emdashStaffRole(
  emdashUserId: string, db: D1DatabaseLike,
): Promise<number | null> {
  try {
    const row = await db.prepare(
      "SELECT role, disabled FROM users WHERE id = ?",
    ).bind(emdashUserId).first<{ role: number; disabled: number | null }>();
    if (!row || row.disabled) return null;
    const role = Number(row.role ?? 0) || 0;
    return canRoleNumber(role, "gate.view") ? role : null;
  } catch {
    return null;
  }
}

/** Kontrak D live authority for ANOTHER person: their EmDash role
 *  read live (identity link provider='emdash' -> users.role/disabled
 *  by id; A0 seam: separate by-id reads, never a JOIN into EmDash
 *  core). Legacy people whose person_id IS their EmDash id and who
 *  have no link row yet fall back to that id — still the live users
 *  row, never the staff_role mirror. Fail-closed: no link/user,
 *  disabled, or a missing table all return null. */
export async function liveEmDashRoleForPerson(
  personId: string, db?: D1DatabaseLike,
): Promise<number | null> {
  if (!personId) return null;
  const database = await dbOr(db);
  let emdashId = personId;
  try {
    const link = await database.prepare(
      `SELECT provider_user_id FROM community_identity_links
        WHERE person_id = ? AND provider = 'emdash' LIMIT 1`,
    ).bind(personId).first<{ provider_user_id: string }>();
    if (link?.provider_user_id) emdashId = link.provider_user_id;
  } catch { /* links table absent: legacy id fallback below */ }
  try {
    const row = await database.prepare(
      "SELECT role, disabled FROM users WHERE id = ?",
    ).bind(emdashId).first<{ role: number; disabled: number | null }>();
    if (!row || row.disabled) return null;
    return Number(row.role ?? 0) || 0;
  } catch {
    return null;
  }
}

/** Kontrak D live staff roster: personId -> live EmDash role for
 *  everyone at/above minRole. Reads the (small) live staff set from
 *  users.role first, then maps EmDash ids to person ids through the
 *  identity links (chunked IN, no JOIN into core); the EmDash id
 *  itself is included for legacy people (person_id = EmDash id).
 *  The staff_role mirror plays no part. Missing users table = []. */
export async function liveStaffRoles(
  db?: D1DatabaseLike, minRole: number = STAFF_ROLE,
): Promise<Map<string, number>> {
  const database = await dbOr(db);
  const out = new Map<string, number>();
  let staff: { id: string; role: number }[] = [];
  try {
    const rows = await database.prepare(
      `SELECT id, role FROM users
        WHERE role >= ? AND COALESCE(disabled, 0) = 0`,
    ).bind(minRole).all<{ id: string; role: number }>();
    staff = rows.results ?? [];
  } catch {
    return out;
  }
  for (const r of staff) out.set(r.id, Number(r.role) || 0);
  for (let i = 0; i < staff.length; i += 50) {
    const part = staff.slice(i, i + 50);
    try {
      const links = await database.prepare(
        `SELECT person_id, provider_user_id FROM community_identity_links
          WHERE provider = 'emdash'
            AND provider_user_id IN (${part.map(() => "?").join(",")})`,
      ).bind(...part.map((r) => r.id))
        .all<{ person_id: string; provider_user_id: string }>();
      const roleById = new Map(part.map((r) => [r.id, Number(r.role) || 0]));
      for (const l of links.results ?? [])
        out.set(l.person_id, roleById.get(l.provider_user_id) ?? minRole);
    } catch { /* links absent: legacy ids above still stand */ }
  }
  return out;
}

export async function liveStaffPersonIds(
  db?: D1DatabaseLike, minRole: number = STAFF_ROLE,
): Promise<string[]> {
  return [...(await liveStaffRoles(db, minRole)).keys()];
}

/** Resolve whichever sessions exist into one person. Read-only: it
 *  never writes links (ensureBetterAuthPerson / linkBothSessions own
 *  writes), so middleware can call it on every request.
 *
 *  Person precedence: a live EmDash session wins (legacy behavior is
 *  byte-identical in B2 parallel mode — person_id = EmDash id when
 *  unlinked); otherwise the Better Auth link's person. An unlinked
 *  Better Auth user resolves to a namespaced `better-auth:<id>`
 *  person that cannot collide with a membership user_id: B3 must run
 *  ensureBetterAuthPerson at sign-in before any domain use, and until
 *  then such a viewer simply has no membership. Returns null for a
 *  fully anonymous request. */
export async function resolvePerson(
  input: {
    emdashUser?: EmDashIdentity | null;
    baUser?: BetterAuthIdentity | null;
    /** Person already ensured this request (resolveViewer): skips
     *  re-reading the Better Auth link ensure just read/wrote. */
    knownPersonId?: string | null;
  },
  db?: D1DatabaseLike,
): Promise<ResolvedPerson | null> {
  const { emdashUser, baUser } = input;
  if (!emdashUser?.id && !baUser?.id) return null;
  const database = await dbOr(db);

  let personId: string;
  let staff: ResolvedPerson["staff"] = null;
  if (emdashUser?.id) {
    personId = (await personIdForEmDash(emdashUser.id, database))
      ?? emdashUser.id;
    const role = Number(emdashUser.role ?? 0) || 0;
    if (canRoleNumber(role, "gate.view") && !emdashUser.disabled)
      staff = { emdashUserId: emdashUser.id, role };
  } else {
    // Kontrak B: ONE joined statement replaces link lookup +
    // linksForPerson (2 sequential queries on every member
    // request; the staff-role read below runs only for the
    // trusted staff-linked minority, and stays a by-id read —
    // A0 seam: no JOIN into EmDash core tables). BA-only session:
    // staff rights only when the link between the doors was made
    // by ceremony or owner approval — never by verified email or
    // provisioning (Henry 2026-12-17). Role is read live from
    // EmDash so disable/demote applies at once.
    let row: {
      person_id: string | null; emdash_id: string | null; trusted: number;
    } | null = null;
    try {
      row = await database.prepare(
        `SELECT ba.person_id AS person_id,
                el.provider_user_id AS emdash_id,
                EXISTS (SELECT 1 FROM community_identity_links t
                         WHERE t.person_id = COALESCE(v.known_person, ba.person_id)
                           AND t.link_method IN ('both-sessions', 'owner-approved'))
                  AS trusted
           FROM (SELECT ? AS ba_id, ? AS known_person) v
           LEFT JOIN community_identity_links ba
             ON ba.provider = 'better-auth' AND ba.provider_user_id = v.ba_id
           LEFT JOIN community_identity_links el
             ON el.person_id = COALESCE(v.known_person, ba.person_id)
            AND el.provider = 'emdash'`,
      ).bind(baUser!.id, input.knownPersonId ?? null).first();
    } catch (e) {
      if (!isMissingTable(e)) throw e;
      // Missing links table (pre-v37 parallel deploy): no link,
      // exactly like findIdentityLink/linksForPerson before.
    }
    personId = input.knownPersonId ?? row?.person_id
      ?? `better-auth:${baUser!.id}`;
    if (row?.emdash_id && row.trusted) {
      const role = await emdashStaffRole(row.emdash_id, database);
      if (role !== null)
        staff = { emdashUserId: row.emdash_id, role };
    }
  }

  const email = baUser?.email ?? emdashUser?.email ?? "";
  const name = baUser?.name ?? emdashUser?.name ?? "";
  const avatar = avatarUrlFromIdentity(baUser ?? emdashUser)
    || avatarUrlFromIdentity(emdashUser);
  return {
    personId,
    email,
    name,
    avatarUrl: avatar || null,
    member: baUser?.id ? { baUserId: baUser.id } : null,
    staff,
    effectiveRole: staff
      ? staff.role
      : emdashUser?.id
        ? Math.max(Number(emdashUser.role ?? 0) || 0, baUser?.id ? SUBSCRIBER_ROLE : 0)
        : SUBSCRIBER_ROLE,
  };
}

// ---------- Ban revoke + owner conflict surface (Tahap 3 §3.2/§3.5) ----------

/** Revoke every Better Auth session of the given people (ban/remove).
 *  Better Auth has no revoke-other-user API without the admin plugin
 *  (rejected by contract: no second role system), so this deletes the
 *  `ba_session` rows of the linked `ba_user` ids directly — same D1,
 *  indexed by userId, our own data, stated plainly (contract §1).
 *  Cookie cache is 30s (Kontrak B), so session recognition can lag
 *  <=30s; the membership snapshot still blocks the banned member
 *  on every surface immediately.
 *  A missing ba_session / links table (flag dark, migration not yet
 *  applied) revokes 0 instead of failing the ban; any other error
 *  propagates so a ban never silently leaves sessions alive.
 *  Unban never resurrects these rows: the person signs in again. */
export async function revokeBetterAuthSessionsForPersons(
  personIds: string[],
  actorPersonId?: string | null,
  db?: D1DatabaseLike,
): Promise<{ revoked: number }> {
  const ids = [...new Set(personIds.filter(Boolean))];
  if (!ids.length) return { revoked: 0 };
  const database = await dbOr(db);
  let revoked = 0;
  try {
    // Chunked IN(...) stays under D1 bind limits on bulk bans.
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      const res = await database.prepare(
        `DELETE FROM ba_session WHERE "userId" IN (
           SELECT provider_user_id FROM community_identity_links
            WHERE provider = 'better-auth'
              AND person_id IN (${part.map(() => "?").join(",")}))`,
      ).bind(...part).run() as { meta?: { changes?: number } };
      revoked += res.meta?.changes ?? 0;
    }
  } catch (e) {
    if (isMissingTable(e)) return { revoked: 0 };
    throw e;
  }
  if (revoked > 0)
    await auditAuthEvent({
      event: "identity.sessions-revoked",
      personId: ids.length === 1 ? ids[0] : null,
      actorPersonId: actorPersonId ?? null,
      detail: `better-auth:sessions=${revoked};persons=${ids.length}`,
    }, database);
  return { revoked };
}

export const revokeBetterAuthSessionsForPerson = (
  personId: string,
  actorPersonId?: string | null,
  db?: D1DatabaseLike,
): Promise<{ revoked: number }> =>
  revokeBetterAuthSessionsForPersons([personId], actorPersonId, db);

export interface IdentityConflict {
  id: string;
  person_id: string | null;
  detail: string;
  created_at: string;
}

/** Owner surface for manual merges (contract §3.2): recent link
 *  refusals that need a human — ambiguous email, staff-requires-
 *  ceremony, link conflict. Routine refusals (unverified / no
 *  candidate = every new member) are excluded as noise. Detail
 *  carries reasons only, never emails (audit rule above). */
export async function listIdentityConflicts(
  limit = 50, db?: D1DatabaseLike,
): Promise<IdentityConflict[]> {
  const database = await dbOr(db);
  const capped = Math.min(200, Math.max(1, Math.floor(limit) || 50));
  try {
    const rows = await database.prepare(
      `SELECT id, person_id, detail, created_at
         FROM community_auth_audit
        WHERE event = 'identity.link-refused'
          AND (detail LIKE '%:ambiguous'
               OR detail LIKE '%:staff-requires-ceremony'
               OR detail LIKE '%:conflict')
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?`,
    ).bind(capped).all<IdentityConflict>();
    return rows.results ?? [];
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}
