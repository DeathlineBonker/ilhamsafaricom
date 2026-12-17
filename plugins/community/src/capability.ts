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
  /** Setting a free/public gate. Parity: the explicit gate.set /
   *  resource-gate routes are owner-only today (canSetGate), so this
   *  stays owner-only. Known divergence NOT fixed here: category
   *  creation and the MCP gate step let staff set a free gate
   *  directly. Loosening this row is Henry's §6 decision. */
  | "gate.free"
  /** Viewing/searching gates: staff work today (canViewGates). */
  | "gate.view"
  /** Moderator row is category-scoped; can() is the boolean gate,
   *  the caller still checks categoryScopes for the target. */
  | "moderation.queue"
  /** Parity: staff+ and assigned moderators; non-admin ban is capped
   *  at MODERATOR_BAN_MAX_DAYS by banLimitDays (admin-team.ts). */
  | "member.ban"
  /** Parity: same actors as ban (warn/mute/timeout issue + lift). */
  | "member.mute"
  /** Parity: web broadcast is staff+ (feed.ts email_members requires
   *  staff role). Known divergence NOT fixed here: MCP broadcast is
   *  owner-confirmed / staff approval-request today. */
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
