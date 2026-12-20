// Tahap 2 capability core: ONE declarative capability x role table.
// Every surface (web, Manage, MCP, payment) answers "may this actor do
// X?" by reading this table via can() — no raw role checks elsewhere.
// Contents are parity with behaviour before this table existed, except
// where the contract names a correction; role-boundary changes are
// Henry's decision and land as edits to this table only.
import { ADMIN_ROLE, EDITOR_ROLE, MODERATOR_ROLE, SUBSCRIBER_ROLE } from "./constants";

export type Role =
  | "owner" | "editor" | "moderator" | "member" | "visitor";

export type Capability =
  /** Plans/price/benefit/paid+level gate/referral: owner only. */
  | "business.decide"
  | "tier.grant"
  | "payment.refund"
  | "payment.markPaid"
  /** Classroom + quest creation = Editor/Owner (Henry 2026-12-20). */
  | "classroom.manage"
  | "quest.manage"
  /** Reviewing quest submissions: Moderator and above. */
  | "quest.review"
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
  /** Broadcast = Editor + Owner only (Henry 2026-12-20). */
  | "broadcast"
  /** Parity: Manage members route is moderator-accessible (scoped,
   *  email-redacted for non-staff); finer actions keep their own
   *  capability rows above (export, tier, ban). */
  | "member.manage"
  /** Member export contains emails: Owner only (Henry 2026-12-20;
   *  Editor does NOT export PII). */
  | "member.exportPii"
  /** Post/comment/RSVP/quest, still subject to gate+trust checks. */
  | "content.participate";

export interface CapabilityActor {
  role: Role;
  /** '' = global moderator; otherwise category ids. Only meaningful
   *  for role "moderator". A membership Moderator is global ('');
   *  a category assignment is scoped. */
  categoryScopes?: string[];
  /** False for a category/global moderator ASSIGNMENT held by a
   *  plain member: moderation yes, global-team rows no. */
  globalTeam?: boolean;
}

/** The one table. A role not listed for a capability cannot do it. */
export const CAPABILITY_TABLE: Record<Capability, readonly Role[]> = {
  "business.decide": ["owner"],
  "tier.grant": ["owner"],
  "payment.refund": ["owner"],
  // Moderator may mark paid (Henry 2026-12-20). Scoped (category)
  // moderators are excluded by the Manage route base gate, which
  // requires the global team floor for the payment desk.
  "payment.markPaid": ["owner", "editor", "moderator"],
  "classroom.manage": ["owner", "editor"],
  "quest.manage": ["owner", "editor"],
  "quest.review": ["owner", "editor", "moderator"],
  "gate.free": ["owner"],
  // Global team (owner/editor/global moderator) view gates; scoped
  // moderators are kept out by categoryScopes check in can() callers
  // via capabilityActorFromLegacy marking global moderators with ''.
  "gate.view": ["owner", "editor", "moderator"],
  "moderation.queue": ["owner", "editor", "moderator"],
  "member.ban": ["owner", "editor", "moderator"],
  "member.mute": ["owner", "editor", "moderator"],
  "broadcast": ["owner", "editor"],
  "member.manage": ["owner", "editor", "moderator"],
  "member.exportPii": ["owner"],
  "content.participate": ["owner", "editor", "moderator", "member"],
};

export function can(
  actor: CapabilityActor | Role, capability: Capability,
): boolean {
  const role = typeof actor === "string" ? actor : actor.role;
  if (!CAPABILITY_TABLE[capability].includes(role)) return false;
  // Global-team rows: a category-scoped moderator (scopes without
  // '') does not view gates or mark paid; global Moderator does.
  if (role === "moderator" && typeof actor !== "string"
    && (capability === "gate.view" || capability === "payment.markPaid")) {
    const scopes = actor.categoryScopes ?? [];
    if (actor.globalTeam === false) return false;
    if (scopes.length > 0 && !scopes.includes("")) return false;
  }
  return true;
}

/** The ONE owner definition: explicit equality with the stored
 *  owner_user_id. No earliest-admin or role fallback — an editor who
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
  const assigned = a.moderatorCategories ?? [];
  const role: Role = a.isOwner ? "owner"
    : a.role >= EDITOR_ROLE ? "editor"
    : a.role >= MODERATOR_ROLE ? "moderator"
    : assigned.length > 0 ? "moderator"
    : a.role >= SUBSCRIBER_ROLE ? "member"
    : "visitor";
  // Membership Moderator (numeric floor) is GLOBAL: mark '' scope so
  // category checks pass everywhere, unlike a scoped assignment.
  const categoryScopes = role === "moderator" && a.role >= MODERATOR_ROLE
    ? ["", ...assigned.filter((c) => c !== "")]
    : assigned;
  return { role, categoryScopes, globalTeam: a.isOwner || a.role >= MODERATOR_ROLE };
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
