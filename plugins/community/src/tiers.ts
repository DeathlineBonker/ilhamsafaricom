// Tier data door (Slice 3). Fixed Skool slots: standard, premium, vip.
import { COMMUNITY_ID } from "./constants";
import { TIER_SLOTS, canAccess, effectiveTier, levelForPoints, stackedExpiry, type OfferRow, type TierRow, type TierSlot } from "./rules";
import { getDb } from "./store";
import { logAdmin } from "./members";

export async function listTiers(): Promise<TierRow[]> {
  const db = await getDb();
  const rows = await db
    .prepare(
      `SELECT t.slot, t.price_label, t.price_idr, t.benefits, t.active,
            (SELECT COUNT(*) FROM community_memberships m
              WHERE m.community_id = t.community_id AND m.status='active' AND (CASE WHEN m.tier_expires_at IS NOT NULL AND m.tier_expires_at <= datetime('now') THEN 'standard' ELSE m.tier END) = t.slot) AS member_count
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
      "UPDATE community_memberships SET tier = ?, tier_expires_at = NULL WHERE community_id = ? AND user_id = ?",
    )
    .bind(slot, COMMUNITY_ID, userId)
    .run();
  await logAdmin(actor, `member.tier.${slot}`, userId);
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
export async function grantTier(userId:string,slot:TierSlot,durationDays:number|null,actor="payment"){
  const db=await getDb();
  const cur=await db.prepare("SELECT tier,tier_expires_at FROM community_memberships WHERE community_id=? AND user_id=? AND status='active'").bind(COMMUNITY_ID,userId).first<{tier:string;tier_expires_at:string|null}>();
  if(!cur) throw new Error("Active member required");
  const expiry=stackedExpiry(cur.tier,cur.tier_expires_at,slot,durationDays);
  await db.prepare("UPDATE community_memberships SET tier=?,tier_expires_at=? WHERE community_id=? AND user_id=?").bind(slot,expiry,COMMUNITY_ID,userId).run();
  await logAdmin(actor,`member.tier.grant.${slot}`,`${userId} ${durationDays??"lifetime"}`); return expiry;
}
export async function revokeTier(userId:string,actor="admin"){const db=await getDb();
  await db.prepare("UPDATE community_memberships SET tier='standard',tier_expires_at=NULL WHERE community_id=? AND user_id=?").bind(COMMUNITY_ID,userId).run();
  await logAdmin(actor,"member.tier.revoke",userId); return listTiers();}
export async function trialClaimed(userId:string){const db=await getDb();
  return !!(await db.prepare("SELECT 1 AS x FROM community_trial_claims WHERE user_id=?").bind(userId).first());}
export async function claimTrial(userId:string,slot:TierSlot="premium",days=7){
  if(await memberTier(userId)!=="standard") throw new Error("Trial is for Standard members");
  const db=await getDb();
  const r:any=await db.prepare("INSERT OR IGNORE INTO community_trial_claims (user_id,tier,claimed_at) VALUES (?,?,?)").bind(userId,slot,new Date().toISOString()).run();
  if(!(r?.meta?.changes??r?.changes)) throw new Error("Trial already used");
  return grantTier(userId,slot,days,"trial");
}
export async function memberTier(userId: string): Promise<TierSlot> {
  const db = await getDb();
  const row = await db
    .prepare(
      "SELECT tier, tier_expires_at FROM community_memberships WHERE community_id = ? AND user_id = ? AND status = 'active'",
    )
    .bind(COMMUNITY_ID, userId)
    .first<{ tier: string; tier_expires_at: string | null }>();
  return row ? effectiveTier(row.tier, row.tier_expires_at) : "standard";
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
      `SELECT m.tier AS tier, m.tier_expires_at AS tier_expires_at,
              EXISTS(SELECT 1 FROM community_overrides o
                     WHERE o.user_id = ? AND o.resource_type = ? AND o.resource_id = ?) AS has_override
       FROM community_memberships m
       WHERE m.community_id = ? AND m.user_id = ? AND m.status = 'active'`,
    )
    .bind(userId, resourceType, resourceId, COMMUNITY_ID, userId)
    .first<{ tier: string; tier_expires_at: string|null; has_override: number }>();
  // P0: no active membership row = no access at all (was: defaulted to
  // standard, so banned/left/non-members opened standard resources).
  if (!row) return false;
  const tier = effectiveTier(row.tier, row.tier_expires_at);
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
      "SELECT tier, tier_expires_at, points_total FROM community_memberships WHERE community_id = ? AND user_id = ? AND status = 'active'",
    ).bind(COMMUNITY_ID, userId).first<{ tier: string; tier_expires_at: string|null; points_total: number }>(),
    db.prepare("SELECT resource_type, resource_id FROM community_overrides WHERE user_id = ?")
      .bind(userId).all<{ resource_type: string; resource_id: string }>(),
  ]);
  if (!row) return empty;
  const points = row.points_total ?? 0;
  return {
    activeMember: true,
    tier: effectiveTier(row.tier, row.tier_expires_at),
    points, level: levelForPoints(points),
    overrides: new Set((ov.results ?? []).map((r) => `${r.resource_type}:${r.resource_id}`)),
  };
}
