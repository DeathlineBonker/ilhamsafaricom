// Tier data door (Slice 3). Fixed Skool slots: standard, premium, vip.
import { COMMUNITY_ID } from "./constants";
import {
  TIER_SLOTS, canAccess, effectiveEntitlement, entitlementTimeline, grantExpiry, levelForPoints,
  requireExplicitDuration, tierRank,
  type EffectiveEntitlement, type EntitlementGrant, type OfferRow, type TierRow, type TierSlot,
} from "./rules";
import { effectiveTierExpirySql, effectiveTierSql } from "./schema";
import { getDb, logAdmin } from "./store";

export async function listTiers(): Promise<TierRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT t.slot, t.price_label, t.price_idr, t.benefits, t.active,
            (SELECT COUNT(*) FROM community_memberships m
              WHERE m.community_id = t.community_id AND m.status='active'
                AND ${effectiveTierSql("m.community_id", "m.user_id")} = t.slot) AS member_count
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

/** Admin assign: explicit duration required for a paid slot (null =
 *  lifetime, chosen — never defaulted). Grants through the one
 *  entitlement door, so assigning a lower tier records fallback cover
 *  without downgrading higher active access; assigning Standard is an
 *  explicit reset (revoke). */
export async function assignTier(
  userId: string, slot: TierSlot, durationDays: number | null, actor = "admin",
): Promise<TierRow[]> {
  if (slot === "standard") return revokeTier(userId, actor);
  await grantEntitlement(userId, slot, requireExplicitDuration(durationDays), actor, "assign");
  return listTiers();
}

export async function listOffers(activeOnly=false): Promise<OfferRow[]> {
  const db=await getDb();
  const r=await db.prepare(`SELECT id,tier,duration_days,price_idr,active,sort_order FROM community_tier_offers WHERE community_id=? ${activeOnly?"AND active=1":""} ORDER BY tier,sort_order,duration_days`).bind(COMMUNITY_ID).all<OfferRow>();
  return r.results??[];
}
export async function upsertOffer(o:{id?:string;tier:TierSlot;duration_days:number|null;price_idr:number;active?:boolean},actor="admin"){
  const db=await getDb(); const id=o.id||`${COMMUNITY_ID}:${o.tier}:${o.duration_days??"lifetime"}:${crypto.randomUUID().slice(0,8)}`;
  await db.prepare(`INSERT INTO community_tier_offers (id,community_id,tier,duration_days,price_idr,active) VALUES (?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET tier=excluded.tier,duration_days=excluded.duration_days,price_idr=excluded.price_idr,active=excluded.active`)
   .bind(id,COMMUNITY_ID,o.tier,o.duration_days,o.price_idr,o.active===false?0:1).run();
  await logAdmin(actor,"offer.upsert",id); return listOffers();
}
export async function deleteOffer(id:string,actor="admin"){const db=await getDb();
  await db.prepare("UPDATE community_tier_offers SET active=0 WHERE community_id=? AND id=?").bind(COMMUNITY_ID,id).run();
  await logAdmin(actor,"offer.deactivate",id); return listOffers();}
export interface GrantResult extends EffectiveEntitlement {
  /** Expiry of the grant just recorded (null = lifetime grant). */
  grant_expires_at: string | null;
  /** True when sourceRef already had a grant (idempotent retry). */
  duplicate: boolean;
}

async function loadGrants(userId: string): Promise<EntitlementGrant[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT tier, expires_at, revoked_at FROM community_entitlement_grants
     WHERE community_id = ? AND user_id = ?`,
  ).bind(COMMUNITY_ID, userId).all<EntitlementGrant>();
  return rows.results ?? [];
}

/** Mirror the effective entitlement onto the membership row. The grants
 *  table is authoritative; the mirror keeps legacy reads/display honest
 *  at grant time (reads that matter resolve through grants). */
async function syncMembershipMirror(userId: string, eff: EffectiveEntitlement): Promise<void> {
  const db = await getDb();
  await db.prepare(
    "UPDATE community_memberships SET tier = ?, tier_expires_at = ? WHERE community_id = ? AND user_id = ?",
  ).bind(eff.tier, eff.expires_at, COMMUNITY_ID, userId).run();
}

/**
 * THE one grant door (A2). Every path that gives paid access — payment
 * fulfillment, invite redeem, admin assign, bulk tier, trial — goes
 * through here with an explicit duration (days, or null = lifetime
 * chosen on purpose). Same-tier renewals stack; a lower grant recorded
 * under a higher active tier becomes fallback cover and never
 * downgrades; a timed higher grant expiring falls back to a lifetime
 * lower grant. sourceRef (e.g. payment order id) makes retries
 * idempotent: one grant per source reference, forever.
 */
export async function grantEntitlement(
  userId: string, slot: TierSlot, durationDays: number | null,
  actor = "admin", source = "admin",
  opts: { sourceRef?: string | null; log?: boolean; now?: Date } = {},
): Promise<GrantResult> {
  const duration = requireExplicitDuration(durationDays);
  if (tierRank(slot) === 0) throw new Error("Standard is free — no grant needed.");
  const db = await getDb();
  const member = await db.prepare(
    "SELECT status FROM community_memberships WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).first<{ status: string }>();
  if (!member || member.status !== "active") throw new Error("That member is not active.");
  const now = opts.now ?? new Date();
  if (opts.sourceRef) {
    const existing = await db.prepare(
      "SELECT expires_at FROM community_entitlement_grants WHERE source = ? AND source_ref = ?",
    ).bind(source, opts.sourceRef).first<{ expires_at: string | null }>();
    if (existing) {
      const eff = effectiveEntitlement(await loadGrants(userId), now);
      await syncMembershipMirror(userId, eff);
      return { ...eff, grant_expires_at: existing.expires_at, duplicate: true };
    }
  }
  const grants = await loadGrants(userId);
  const expiresAt = grantExpiry(grants, slot, duration, now);
  const inserted = await db.prepare(
    `INSERT OR IGNORE INTO community_entitlement_grants
       (id, community_id, user_id, tier, duration_days, expires_at, source, source_ref, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, userId, slot, duration, expiresAt,
    source, opts.sourceRef ?? null, actor, now.toISOString()).run() as { meta?: { changes?: number } };
  const duplicate = !(inserted.meta?.changes ?? 0);
  const eff = effectiveEntitlement(
    duplicate ? await loadGrants(userId)
      : [...grants, { tier: slot, expires_at: expiresAt }],
    now,
  );
  await syncMembershipMirror(userId, eff);
  if (!duplicate && opts.log !== false)
    await logAdmin(actor, `member.tier.grant.${slot}`,
      `${userId} ${duration === null ? "lifetime" : `${duration}d`} via ${source}`);
  return { ...eff, grant_expires_at: expiresAt, duplicate };
}

/** Explicit reset to Standard: revoke every grant (refund/admin path). */
export async function revokeTier(userId: string, actor = "admin", opts: { log?: boolean } = {}) {
  const db = await getDb();
  await db.prepare(
    "UPDATE community_entitlement_grants SET revoked_at = ? WHERE community_id = ? AND user_id = ? AND revoked_at IS NULL",
  ).bind(new Date().toISOString(), COMMUNITY_ID, userId).run();
  await db.prepare(
    "UPDATE community_memberships SET tier = 'standard', tier_expires_at = NULL WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).run();
  if (opts.log !== false) await logAdmin(actor, "member.tier.revoke", userId);
  return listTiers();
}

export async function trialClaimed(userId: string) {
  const db = await getDb();
  return !!(await db.prepare("SELECT 1 AS x FROM community_trial_claims WHERE user_id = ?").bind(userId).first());
}

export async function claimTrial(userId: string, slot: TierSlot = "premium", days = 7) {
  if ((await memberTier(userId)) !== "standard") throw new Error("Trial is for Standard members");
  const db = await getDb();
  const r: any = await db.prepare(
    "INSERT OR IGNORE INTO community_trial_claims (user_id, tier, claimed_at) VALUES (?, ?, ?)",
  ).bind(userId, slot, new Date().toISOString()).run();
  if (!(r?.meta?.changes ?? r?.changes)) throw new Error("Trial already used");
  try {
    const grant = await grantEntitlement(userId, slot, days, "trial", "trial", { sourceRef: `trial:${userId}` });
    return grant.grant_expires_at;
  } catch (e) {
    // Grant failed: do not burn the one trial.
    await db.prepare("DELETE FROM community_trial_claims WHERE user_id = ?").bind(userId).run();
    throw e;
  }
}

/** Effective entitlement for an active member (grants-resolved). */
export async function memberEntitlement(userId: string): Promise<EffectiveEntitlement & { active: boolean }> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT status,
       ${effectiveTierSql("community_memberships.community_id", "community_memberships.user_id")} AS tier,
       ${effectiveTierExpirySql("community_memberships.community_id", "community_memberships.user_id")} AS tier_expires_at
     FROM community_memberships WHERE community_id = ? AND user_id = ?`,
  ).bind(COMMUNITY_ID, userId).first<{ status: string; tier: string; tier_expires_at: string | null }>();
  if (!row || row.status !== "active")
    return { tier: "standard", expires_at: null, active: false };
  const tier = (TIER_SLOTS as readonly string[]).includes(row.tier) ? row.tier as TierSlot : "standard";
  return { tier, expires_at: tier === "standard" ? null : row.tier_expires_at, active: true };
}

/** Access segments for display: current tier, then fallback tiers. */
export async function memberEntitlementTimeline(userId: string): Promise<EffectiveEntitlement[]> {
  return entitlementTimeline(await loadGrants(userId));
}

export async function memberTier(userId: string): Promise<TierSlot> {
  return (await memberEntitlement(userId)).tier;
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
      `SELECT ${effectiveTierSql("m.community_id", "m.user_id")} AS tier,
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
  return canAccess(row.tier, requiredTier, !!row.has_override);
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
  activeMember: boolean; tier: TierSlot; tier_expires_at: string | null;
  points: number; level: number;
  overrides: Set<string>; // "type:id"
}
export async function gateContext(userId: string | null): Promise<GateContext> {
  const empty: GateContext = { activeMember: false, tier: "standard", tier_expires_at: null, points: 0, level: 1, overrides: new Set() };
  if (!userId) return empty;
  const db = await getDb();
  const [row, ov] = await Promise.all([
    db.prepare(
      `SELECT ${effectiveTierSql("m.community_id", "m.user_id")} AS tier,
              ${effectiveTierExpirySql("m.community_id", "m.user_id")} AS tier_expires_at,
              m.points_total
       FROM community_memberships m
       WHERE m.community_id = ? AND m.user_id = ? AND m.status = 'active'`,
    ).bind(COMMUNITY_ID, userId).first<{ tier: string; tier_expires_at: string | null; points_total: number }>(),
    db.prepare("SELECT resource_type, resource_id FROM community_overrides WHERE user_id = ?")
      .bind(userId).all<{ resource_type: string; resource_id: string }>(),
  ]);
  if (!row) return empty;
  const points = row.points_total ?? 0;
  const tier = (TIER_SLOTS as readonly string[]).includes(row.tier) ? row.tier as TierSlot : "standard";
  return {
    activeMember: true,
    tier,
    tier_expires_at: tier === "standard" ? null : row.tier_expires_at,
    points, level: levelForPoints(points),
    overrides: new Set((ov.results ?? []).map((r) => `${r.resource_type}:${r.resource_id}`)),
  };
}
