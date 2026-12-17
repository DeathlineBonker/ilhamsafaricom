// Tahap 2 capability core: ONE declarative capability x role table.
// Every surface (web, Manage, MCP, payment) answers "may this actor do
// X?" by reading this table via can() — no raw role checks elsewhere.
// Contents are parity with behaviour before this table existed, except
// where the contract names a correction; role-boundary changes are
// Henry's decision and land as edits to this table only.
import { isAdminRole, isEditorRole, isStaffRole, SUBSCRIBER_ROLE } from "./constants";

export type Role =
  | "owner" | "admin" | "editor" | "staff" | "moderator" | "member" | "visitor";

export type Capability =
  /** Plans/price/benefit/paid+level gate/trial/referral: owner only. */
  | "business.decide"
  | "tier.grant"
  | "payment.refund"
  | "payment.markPaid"
  /** Classroom manager = EmDash Editor (40)+, Henry 2026-12-17.
   *  Generic staff (Contributor 20 / Author 30) do NOT manage the
   *  classroom; editor keeps every other staff capability below. */
  | "classroom.manage"
  /** Setting a free/public gate: owner only on every door
   *  (Henry 2026-12-18, Kontrak D §9.1). Staff may view gates and
   *  manage content; opening paid/member content to the public is
   *  a business decision. */
  | "gate.free"
  /** Viewing/searching gates: staff work today (canViewGates). */
  | "gate.view"
  /** Moderator row is category-scoped; can() is the boolean gate,
   *  the caller still checks categoryScopes for the target. */
  | "moderation.queue"
  /** Owner/admin/editor/staff ban members (permanent allowed);
   *  assigned moderators ban members in their category, capped at
   *  MODERATOR_BAN_MAX_DAYS. Nobody bans team except the owner;
   *  the owner can never be banned (Henry 2026-12-18, §9.3). */
  | "member.ban"
  /** Parity: same actors as ban (warn/mute/timeout issue + lift). */
  | "member.mute"
  /** Staff+ may broadcast on web and MCP under the same fixed
   *  frequency brake; moderators may not (Henry 2026-12-18, §9.2).
   *  The MCP approval mechanism itself is removed in Kontrak H. */
  | "broadcast"
  /** Parity: Manage members route is moderator-accessible (scoped,
   *  email-redacted for non-staff); finer actions keep their own
   *  capability rows above (export, tier, ban). */
  | "member.manage"
  /** Member export contains emails: owner/admin only (canExportPii). */
  | "member.exportPii"
  /** Post/comment/RSVP/quest, still subject to gate+trust checks. */
  | "content.participate";

export interface CapabilityActor {
  role: Role;
  /** '' = global moderator; otherwise category ids. Only meaningful
   *  for role "moderator"; staff+ are global by role. */
  categoryScopes?: string[];
}

/** The one table. A role not listed for a capability cannot do it. */
export const CAPABILITY_TABLE: Record<Capability, readonly Role[]> = {
  "business.decide": ["owner"],
  "tier.grant": ["owner"],
  "payment.refund": ["owner"],
  "payment.markPaid": ["owner", "admin", "editor", "staff"],
  "classroom.manage": ["owner", "admin", "editor"],
  "gate.free": ["owner"],
  "gate.view": ["owner", "admin", "editor", "staff"],
  "moderation.queue": ["owner", "admin", "editor", "staff", "moderator"],
  "member.ban": ["owner", "admin", "editor", "staff", "moderator"],
  "member.mute": ["owner", "admin", "editor", "staff", "moderator"],
  "broadcast": ["owner", "admin", "editor", "staff"],
  "member.manage": ["owner", "admin", "editor", "staff", "moderator"],
  "member.exportPii": ["owner", "admin"],
  "content.participate": ["owner", "admin", "editor", "staff", "moderator", "member"],
};

export function can(
  actor: CapabilityActor | Role, capability: Capability,
): boolean {
  const role = typeof actor === "string" ? actor : actor.role;
  return CAPABILITY_TABLE[capability].includes(role);
}

/** The ONE owner definition: explicit equality with the stored
 *  owner_user_id. No earliest-admin or role fallback — an admin who
 *  is not the explicit owner is not the owner, and a missing owner
 *  means nobody is owner. */
export function isOwnerPerson(
  personId: string | null | undefined,
  ownerUserId: string | null | undefined,
): boolean {
  return !!personId && !!ownerUserId && personId === ownerUserId;
}

/** Legacy numeric host role + owner flag + moderator assignments ->
 *  the one Role vocabulary. Thresholds stay in constants.ts. */
export function capabilityActorFromLegacy(a: {
  role: number;
  isOwner: boolean;
  moderatorCategories?: string[];
}): CapabilityActor {
  const categoryScopes = a.moderatorCategories ?? [];
  const role: Role = a.isOwner ? "owner"
    : isAdminRole(a.role) ? "admin"
    : isEditorRole(a.role) ? "editor"
    : isStaffRole(a.role) ? "staff"
    : categoryScopes.length > 0 ? "moderator"
    : a.role >= SUBSCRIBER_ROLE ? "member"
    : "visitor";
  return { role, categoryScopes };
}

/** Ask the table from a legacy numeric role (the common caller
 *  shape). This is the ONLY numeric-role -> capability bridge
 *  besides capabilityActorFromLegacy; surfaces must not compare
 *  raw role numbers or call role predicates themselves. */
export function canRoleNumber(
  role: number | null | undefined,
  capability: Capability,
  opts: { isOwner?: boolean; moderatorCategories?: string[] } = {},
): boolean {
  return can(capabilityActorFromLegacy({
    role: role ?? 0,
    isOwner: opts.isOwner ?? false,
    moderatorCategories: opts.moderatorCategories,
  }), capability);
}
