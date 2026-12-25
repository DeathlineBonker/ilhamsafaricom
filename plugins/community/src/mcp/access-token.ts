// Community MCP caller resolution (Fase 2, 2026-12-25).
//
// Transport + OAuth token issuance belong to Cloudflare (Agents SDK
// createMcpHandler + Workers OAuth Provider, endpoint.ts/authorize.ts);
// login belongs to Better Auth. The OAuth props carry ONLY person_id.
// Authority is resolved LIVE from D1 on every request here: membership
// status, moderator categories, owner identity, staff role. Role/tier/ban
// are never snapshotted into a token, so revoking a role kills access
// immediately even while a grant is still valid. The old personal-token
// door (sdq_mcp_…) is dead: no issuance, no acceptance, one MCP door.
import { ADMIN_ROLE, COMMUNITY_SLUG, SUBSCRIBER_ROLE } from "../constants";
import { canRoleNumber, isOwnerPerson } from "../capability";
import type { D1DatabaseLike } from "../schema";
import { getCommunityBySlug, getDb, membershipStatus } from "../store";
import type { Community } from "../rules";
import { gateContext } from "../tiers";
import { membershipRoleNumber } from "../identity";
import { fail, moderatorCategoriesFor, type Caller } from "./guard";

export type McpScope = "read" | "write";

async function dbOr(db?: D1DatabaseLike): Promise<D1DatabaseLike> {
  return db ?? (await getDb());
}

/** Staff role from the membership row (owner/admin/editor/staff
 *  live in the community now; no EmDash door involved). */
export async function membershipStaffRoleForPerson(
  personId: string, db: D1DatabaseLike,
): Promise<{ role: number } | null> {
  const role = await membershipRoleNumber(personId, db);
  return role !== null && canRoleNumber(role, "gate.view") ? { role } : null;
}

/** Caller on the personal-token door. Role from membership:
 *  owner = ADMIN_ROLE, staff/editor/admin as stamped, everyone
 *  else Subscriber (moderator rides moderatorCategories). */
export async function resolveMcpCaller(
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
    membershipStaffRoleForPerson(personId, database),
  ]);
  const owner = isOwnerPerson(personId, community!.owner_user_id);
  const role = owner ? ADMIN_ROLE : staffLink?.role ?? SUBSCRIBER_ROLE;
  const staff = canRoleNumber(role, "gate.view", { isOwner: owner });
  return {
    userId: personId,
    personId,
    role,
    staff,
    moderatorCategories,
    door: "community-oauth",
    community: community!,
    status,
    activeMember: status === "active" || staff,
    gate,
  };
}

