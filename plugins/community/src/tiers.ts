// Tier data door (Slice 3). Fixed Skool slots: standard, premium, vip.
import { COMMUNITY_ID } from "./constants";
import { TIER_SLOTS, canAccess, levelForPoints, type TierRow, type TierSlot } from "./rules";
import { getDb } from "./store";
import { logAdmin } from "./members";

export async function listTiers(): Promise<TierRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT t.slot, t.price_label, t.price_idr, t.benefits, t.active,
            (SELECT COUNT(*) FROM community_memberships m
              WHERE m.community_id = t.community_id AND m.tier = t.slot AND m.status = 'active') AS member_count
     FROM community_tiers t WHERE t.community_id = ?`,
    )
    .bind(COMMUNITY_ID)
    .all<TierRow>();
  const bySlot = new Map((rows.results ?? []).map((r) => [r.slot, r]));
  return TIER_SLOTS.map(
    (slot) => bySlot.get(slot) ?? { slot, price_label: "", price_idr: 0, benefits: "", active: 1, member_count: 0 },
  );
}

export async function updateTier(
  slot: TierSlot,
  fields: { price_label?: string; price_idr?: number; benefits?: string; active?: boolean },
): Promise<TierRow[]> {
  const db = await getDb();
  await listTiers();
  await db
    .prepare(
      `UPDATE community_tiers SET
         price_label = COALESCE(?, price_label),
         price_idr = COALESCE(?, price_idr),
         benefits = COALESCE(?, benefits),
         active = COALESCE(?, active)
       WHERE community_id = ? AND slot = ?`,
    )
    .bind(
      fields.price_label ?? null,
      fields.price_idr ?? null,
      fields.benefits ?? null,
      fields.active === undefined ? null : fields.active ? 1 : 0,
      COMMUNITY_ID,
      slot,
    )
    .run();
  return listTiers();
}

export async function assignTier(userId: string, slot: TierSlot, actor = "admin"): Promise<TierRow[]> {
  const db = await getDb();
  await db
    .prepare(
      "UPDATE community_memberships SET tier = ? WHERE community_id = ? AND user_id = ?",
    )
    .bind(slot, COMMUNITY_ID, userId)
    .run();
  await logAdmin(actor, `member.tier.${slot}`, userId);
  return listTiers();
}

export async function memberTier(userId: string): Promise<TierSlot> {
  const db = await getDb();
  const row = await db
    .prepare(
      "SELECT tier FROM community_memberships WHERE community_id = ? AND user_id = ? AND status = 'active'",
    )
    .bind(COMMUNITY_ID, userId)
    .first<{ tier: string }>();
  return (TIER_SLOTS as readonly string[]).includes(row?.tier ?? "")
    ? (row!.tier as TierSlot)
    : "standard";
}

export async function setOverride(
  userId: string,
  resourceType: string,
  resourceId: string,
  grant: boolean,
  actor = "admin",
): Promise<TierRow[]> {
  const db = await getDb();
  if (grant) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO community_overrides
           (community_id, user_id, resource_type, resource_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(COMMUNITY_ID, userId, resourceType, resourceId, new Date().toISOString())
      .run();
  } else {
    await db
      .prepare(
        "DELETE FROM community_overrides WHERE user_id = ? AND resource_type = ? AND resource_id = ?",
      )
      .bind(userId, resourceType, resourceId)
      .run();
  }
  await logAdmin(actor, grant ? "member.override-grant" : "member.override-revoke", `${userId} ${resourceType}:${resourceId}`);
  return listTiers();
}

// The one access check every gated resource uses (courses, events, ...).
// Single query: tier + override together (was 2 sequential queries, and
// the classroom grid called it per course = N+1).
export async function checkAccess(
  userId: string,
  requiredTier: TierSlot,
  resourceType: string,
  resourceId: string,
): Promise<boolean> {
  const db = await getDb();
  const row = await db
    .prepare(
      `SELECT m.tier AS tier,
              EXISTS(SELECT 1 FROM community_overrides o
                     WHERE o.user_id = ? AND o.resource_type = ? AND o.resource_id = ?) AS has_override
       FROM community_memberships m
       WHERE m.community_id = ? AND m.user_id = ? AND m.status = 'active'`,
    )
    .bind(userId, resourceType, resourceId, COMMUNITY_ID, userId)
    .first<{ tier: string; has_override: number }>();
  // P0: no active membership row = no access at all (was: defaulted to
  // standard, so banned/left/non-members opened standard resources).
  if (!row) return false;
  const tier = (TIER_SLOTS as readonly string[]).includes(row.tier ?? "")
    ? (row.tier as TierSlot) : "standard";
  return canAccess(tier, requiredTier, !!row.has_override);
}

// Batch: all override resource ids of one type for a user (grid pages
// resolve access for N courses with this one query + memberTier).
export async function overrideIds(userId: string, resourceType: string): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db
    .prepare("SELECT resource_id FROM community_overrides WHERE user_id = ? AND resource_type = ?")
    .bind(userId, resourceType)
    .all<{ resource_id: string }>();
  return new Set((rows.results ?? []).map((r) => r.resource_id));
}

// Gate actor context in 2 queries: membership tier/points + all overrides.
export interface GateContext {
  activeMember: boolean; tier: TierSlot; points: number; level: number;
  overrides: Set<string>; // "type:id"
}
export async function gateContext(userId: string | null): Promise<GateContext> {
  const empty: GateContext = { activeMember: false, tier: "standard", points: 0, level: 1, overrides: new Set() };
  if (!userId) return empty;
  const db = await getDb();
  const [row, ov] = await Promise.all([
    db.prepare(
      "SELECT tier, points_total FROM community_memberships WHERE community_id = ? AND user_id = ? AND status = 'active'",
    ).bind(COMMUNITY_ID, userId).first<{ tier: string; points_total: number }>(),
    db.prepare("SELECT resource_type, resource_id FROM community_overrides WHERE user_id = ?")
      .bind(userId).all<{ resource_type: string; resource_id: string }>(),
  ]);
  if (!row) return empty;
  const points = row.points_total ?? 0;
  return {
    activeMember: true,
    tier: (TIER_SLOTS as readonly string[]).includes(row.tier ?? "") ? (row.tier as TierSlot) : "standard",
    points, level: levelForPoints(points),
    overrides: new Set((ov.results ?? []).map((r) => `${r.resource_type}:${r.resource_id}`)),
  };
}
