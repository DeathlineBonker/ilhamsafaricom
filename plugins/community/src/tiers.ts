// Tier data door (Slice 3). Fixed Skool slots: standard, premium, vip.
import { COMMUNITY_ID } from "./constants";
import { TIER_SLOTS, canAccess, type TierRow, type TierSlot } from "./rules";
import { getDb } from "./store";
import { logAdmin } from "./members";

export async function listTiers(): Promise<TierRow[]> {
  const db = await getDb();
  for (const slot of TIER_SLOTS) {
    await db
      .prepare(
        "INSERT OR IGNORE INTO community_tiers (community_id, slot) VALUES (?, ?)",
      )
      .bind(COMMUNITY_ID, slot)
      .run();
  }
  const rows = await db
    .prepare(
      `SELECT t.slot, t.price_label, t.benefits, t.active,
            (SELECT COUNT(*) FROM community_memberships m
              WHERE m.community_id = t.community_id AND m.tier = t.slot AND m.status = 'active') AS member_count
     FROM community_tiers t WHERE t.community_id = ?`,
    )
    .bind(COMMUNITY_ID)
    .all<TierRow>();
  const bySlot = new Map((rows.results ?? []).map((r) => [r.slot, r]));
  return TIER_SLOTS.map(
    (slot) => bySlot.get(slot) ?? { slot, price_label: "", benefits: "", active: 1, member_count: 0 },
  );
}

export async function updateTier(
  slot: TierSlot,
  fields: { price_label?: string; benefits?: string; active?: boolean },
): Promise<TierRow[]> {
  const db = await getDb();
  await listTiers();
  await db
    .prepare(
      `UPDATE community_tiers SET
         price_label = COALESCE(?, price_label),
         benefits = COALESCE(?, benefits),
         active = COALESCE(?, active)
       WHERE community_id = ? AND slot = ?`,
    )
    .bind(
      fields.price_label ?? null,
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
export async function checkAccess(
  userId: string,
  requiredTier: TierSlot,
  resourceType: string,
  resourceId: string,
): Promise<boolean> {
  const db = await getDb();
  const override = await db
    .prepare(
      "SELECT 1 AS x FROM community_overrides WHERE user_id = ? AND resource_type = ? AND resource_id = ?",
    )
    .bind(userId, resourceType, resourceId)
    .first<{ x: number }>();
  return canAccess(await memberTier(userId), requiredTier, !!override);
}
