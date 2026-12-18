// Stage 5: personal MCP access tokens — the community-token door.
//
// Why this exists (host proof, verified in node_modules): the
// EmDash MCP host (/_emdash/api/mcp) authenticates only EmDash
// users — locals.user from an EmDash session or an EmDash API/OAuth
// token tied to a row in the EmDash `users` table
// (emdash/src/astro/routes/api/mcp.ts + middleware/auth.ts). A
// Better-Auth-only member has no EmDash user, so no plugin
// permission or scope can ever let them connect through that door;
// creating shadow EmDash users for members would mix the two user
// systems Henry separated (2026-12-17). Decision: members connect
// to the community's own MCP endpoint (/api/community/mcp) with a
// personal token issued from their signed-in session (either
// door). Same tool handlers, same capability table; only caller
// resolution differs.
//
// Token rules: shown once, stored as SHA-256 hash only, scope
// read|write (write still bounded by the person's capability),
// expiry required (default 90d, max 365d), revocable, capped per
// person. Authority is resolved LIVE on every call: membership
// status, moderator categories, owner identity, and — for staff —
// the trusted-link rule from identity.ts (both-sessions /
// owner-approved link + live EmDash role; email/provisioning alone
// never lifts staff rights). A banned/left/removed person is
// refused at the door even with a valid token.
import { ADMIN_ROLE, COMMUNITY_ID, COMMUNITY_SLUG, SUBSCRIBER_ROLE } from "../constants";
import { canRoleNumber, isOwnerPerson } from "../capability";
import type { D1DatabaseLike } from "../schema";
import { getCommunityBySlug, getDb, membershipStatus } from "../store";
import type { Community } from "../rules";
import { gateContext } from "../tiers";
import { liveEmDashRoleForPerson } from "../identity";
import { fail, moderatorCategoriesFor, type Caller } from "./guard";

export type McpTokenScope = "read" | "write";
export const MCP_TOKEN_PREFIX = "sdq_mcp_";
export const MCP_TOKEN_MAX_PER_PERSON = 10;
export const MCP_TOKEN_DEFAULT_DAYS = 90;
export const MCP_TOKEN_MAX_DAYS = 365;

export interface McpTokenRow {
  id: string;
  person_id: string;
  label: string;
  scope: McpTokenScope;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

const sha256 = async (text: string) => {
  const digest = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
};

async function dbOr(db?: D1DatabaseLike): Promise<D1DatabaseLike> {
  return db ?? (await getDb());
}

export function normalizeTokenScope(value: unknown): McpTokenScope {
  return value === "write" ? "write" : "read";
}

export function normalizeTokenDays(value: unknown): number {
  const days = Math.floor(Number(value));
  if (!Number.isFinite(days) || days < 1) return MCP_TOKEN_DEFAULT_DAYS;
  return Math.min(days, MCP_TOKEN_MAX_DAYS);
}

/** Issue a token for a person. The plaintext is returned once and
 *  never stored; only its hash lands in community_mcp_tokens. */
export async function createMcpToken(
  personId: string,
  input: { label?: unknown; scope?: unknown; expiresDays?: unknown },
  db?: D1DatabaseLike,
): Promise<{ token: string; row: McpTokenRow }> {
  const database = await dbOr(db);
  const active = await database.prepare(
    `SELECT COUNT(*) AS n FROM community_mcp_tokens
      WHERE community_id = ? AND person_id = ? AND revoked_at IS NULL
        AND expires_at > ?`,
  ).bind(COMMUNITY_ID, personId, new Date().toISOString())
    .first<{ n: number }>();
  if ((active?.n ?? 0) >= MCP_TOKEN_MAX_PER_PERSON)
    fail("CONFLICT",
      `You already have ${MCP_TOKEN_MAX_PER_PERSON} active MCP tokens. Revoke one first.`);
  const secret = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const token = `${MCP_TOKEN_PREFIX}${secret}`;
  const now = new Date();
  const row: McpTokenRow = {
    id: crypto.randomUUID(),
    person_id: personId,
    label: String(input.label ?? "").trim().slice(0, 80) || "MCP connection",
    scope: normalizeTokenScope(input.scope),
    expires_at: new Date(
      now.getTime() + normalizeTokenDays(input.expiresDays) * 86400000,
    ).toISOString(),
    revoked_at: null,
    last_used_at: null,
    created_at: now.toISOString(),
  };
  await database.prepare(
    `INSERT INTO community_mcp_tokens
       (id, community_id, person_id, label, token_hash, scope,
        expires_at, revoked_at, last_used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
  ).bind(row.id, COMMUNITY_ID, row.person_id, row.label,
    await sha256(token), row.scope, row.expires_at, row.created_at).run();
  return { token, row };
}

/** Own tokens, newest first. Hashes never leave the server. */
export async function listMcpTokens(
  personId: string, db?: D1DatabaseLike,
): Promise<McpTokenRow[]> {
  const database = await dbOr(db);
  const rows = await database.prepare(
    `SELECT id, person_id, label, scope, expires_at, revoked_at,
            last_used_at, created_at
       FROM community_mcp_tokens
      WHERE community_id = ? AND person_id = ?
      ORDER BY created_at DESC LIMIT 50`,
  ).bind(COMMUNITY_ID, personId).all<McpTokenRow>();
  return rows.results ?? [];
}

/** Revoke one of the person's own tokens. False = not theirs /
 *  already revoked (same answer either way). */
export async function revokeMcpToken(
  personId: string, tokenId: string, db?: D1DatabaseLike,
): Promise<boolean> {
  const database = await dbOr(db);
  const res = await database.prepare(
    `UPDATE community_mcp_tokens SET revoked_at = ?
      WHERE id = ? AND community_id = ? AND person_id = ?
        AND revoked_at IS NULL`,
  ).bind(new Date().toISOString(), tokenId, COMMUNITY_ID, personId)
    .run() as { meta?: { changes?: number } };
  return !!res.meta?.changes;
}

/** Trusted staff role for a person, identity.ts rule: an EmDash
 *  link plus a both-sessions / owner-approved link on the person,
 *  role read live from EmDash users (disable/demote applies at
 *  once). Anything else — verified email, provisioning, a Better
 *  Auth session alone — is a member, never staff. */
export async function trustedStaffRoleForPerson(
  personId: string, db: D1DatabaseLike,
): Promise<{ emdashUserId: string; role: number } | null> {
  try {
    const link = await databaseLink(personId, db);
    if (!link) return null;
    // Live role through the identity seam (A0: the named by-id
    // core read lives in identity.ts only).
    const role = await liveEmDashRoleForPerson(personId, db);
    return role !== null && canRoleNumber(role, "gate.view")
      ? { emdashUserId: link.emdashUserId, role } : null;
  } catch { return null; }
}

async function databaseLink(
  personId: string, db: D1DatabaseLike,
): Promise<{ emdashUserId: string } | null> {
  const row = await db.prepare(
    `SELECT el.provider_user_id AS emdash_id,
            EXISTS (SELECT 1 FROM community_identity_links t
                     WHERE t.person_id = ?
                       AND t.link_method IN ('both-sessions', 'owner-approved'))
              AS trusted
       FROM community_identity_links el
      WHERE el.person_id = ? AND el.provider = 'emdash' LIMIT 1`,
  ).bind(personId, personId)
    .first<{ emdash_id: string; trusted: number }>();
  return row?.trusted ? { emdashUserId: row.emdash_id } : null;
}

/** Caller for a person on the community-token door. Role: owner
 *  person = ADMIN_ROLE (capability owner), trusted staff = live
 *  EmDash role, everyone else = Subscriber (member; moderator
 *  authority rides moderatorCategories, not the number). */
export async function resolveTokenCaller(
  personId: string, db?: D1DatabaseLike,
  deps: {
    community?: Community;
    gateContextFn?: typeof gateContext;
  } = {},
): Promise<Caller> {
  const database = await dbOr(db);
  const community = deps.community ?? await getCommunityBySlug(COMMUNITY_SLUG);
  if (!community) fail("NOT_FOUND", "Community not found.");
  const [status, gate, moderatorCategories, staffLink] = await Promise.all([
    membershipStatus(community!.id, personId, database),
    (deps.gateContextFn ?? gateContext)(personId),
    moderatorCategoriesFor(personId, database),
    trustedStaffRoleForPerson(personId, database),
  ]);
  const owner = isOwnerPerson(personId, community!.owner_user_id);
  const role = owner ? ADMIN_ROLE : staffLink?.role ?? SUBSCRIBER_ROLE;
  const staff = canRoleNumber(role, "gate.view", { isOwner: owner });
  return {
    userId: personId,
    personId,
    emdashUserId: staffLink?.emdashUserId ?? "",
    role,
    staff,
    moderatorCategories,
    door: "community-token",
    community: community!,
    status,
    activeMember: status === "active" || staff,
    gate,
  };
}

export interface AuthenticatedMcpToken {
  caller: Caller;
  scope: McpTokenScope;
  tokenId: string;
}

/** Authenticate a bearer personal token. Every failure is the
 *  same UNAUTHENTICATED (no oracle for which part failed), except
 *  a suspended membership, which is named so the member knows to
 *  contact the admin instead of re-issuing tokens. */
export async function authenticateMcpToken(
  token: string, db?: D1DatabaseLike,
  deps: Parameters<typeof resolveTokenCaller>[2] = {},
): Promise<AuthenticatedMcpToken> {
  if (!token.startsWith(MCP_TOKEN_PREFIX) || token.length < 40)
    fail("UNAUTHENTICATED", "Invalid MCP token.");
  const database = await dbOr(db);
  const row = await database.prepare(
    `SELECT id, person_id, label, scope, expires_at, revoked_at,
            last_used_at, created_at
       FROM community_mcp_tokens
      WHERE community_id = ? AND token_hash = ?`,
  ).bind(COMMUNITY_ID, await sha256(token)).first<McpTokenRow>();
  const now = new Date().toISOString();
  if (!row || row!.revoked_at || row!.expires_at <= now)
    fail("UNAUTHENTICATED", "Invalid, expired, or revoked MCP token.");
  const caller = await resolveTokenCaller(row!.person_id, database, deps);
  if (caller.status === "banned" || caller.status === "left"
    || caller.status === "removed")
    fail("FORBIDDEN",
      "Your membership is not active, so MCP access is off. Contact the admin if you think this is a mistake.");
  // last_used_at at most hourly: a write per tool call would
  // contend with the member's own writes on single-writer D1.
  if (!row!.last_used_at
    || Date.now() - Date.parse(row!.last_used_at) > 3600000) {
    await database.prepare(
      "UPDATE community_mcp_tokens SET last_used_at = ? WHERE id = ?",
    ).bind(now, row!.id).run().catch(() => {});
  }
  return { caller, scope: row!.scope, tokenId: row!.id };
}
