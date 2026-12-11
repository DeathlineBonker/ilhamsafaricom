// The one entitlement check for the whole community. Pure: no I/O.
//
// Team-as-member: staff (EmDash role >= 20) hold a membership and tier like
// everyone else and feel the same gating. There is deliberately no staff
// bypass here; staff role only adds admin/moderation surfaces elsewhere.
import { MEMBERSHIP_STATUS_ACTIVE } from "./constants";

export interface EntitlementMember {
  tierRank: number;
  level: number;
  status: string;
}

export interface EntitlementResource {
  minTierRank?: number;
  minLevel?: number;
  targetType?: string;
  targetId?: string;
}

export interface EntitlementOverride {
  targetType: string;
  targetId: string;
}

/**
 * True when an active member meets the resource's tier rank and level, or
 * holds an admin-granted override for that exact target (tab/course/event).
 */
export function canAccess(
  member: EntitlementMember | null | undefined,
  resource: EntitlementResource,
  overrides: readonly EntitlementOverride[] = [],
): boolean {
  if (!member || member.status !== MEMBERSHIP_STATUS_ACTIVE) return false;
  if (
    resource.targetType &&
    resource.targetId &&
    overrides.some(
      (override) =>
        override.targetType === resource.targetType && override.targetId === resource.targetId,
    )
  ) {
    return true;
  }
  const minTierRank = resource.minTierRank ?? 0;
  const minLevel = resource.minLevel ?? 0;
  return member.tierRank >= minTierRank && member.level >= minLevel;
}
