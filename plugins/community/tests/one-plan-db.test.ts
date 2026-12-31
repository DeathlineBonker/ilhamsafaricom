// v17 migration against a real SQLite database (bun:sqlite as D1):
// stacked grants -> one plan, offer retirement, gate backfills, and
// the effective-plan SQL fragment. History rows must survive.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  __resetSchemaReadyForTests, effectiveTierExpirySql, effectiveTierSql,
  ensureSchema, type D1DatabaseLike,
} from "../src/schema";
import { assertPendingPaidPlanKept, planTransition } from "../src/rules";

function d1(db: any): D1DatabaseLike {
  return {
    prepare(query: string) {
      let binds: unknown[] = [];
      const stmt: any = {
        bind: (...v: unknown[]) => { binds = v; return stmt; },
        first: async () => db.query(query).get(...binds) ?? null,
        all: async () => ({ results: db.query(query).all(...binds) }),
        run: async () => {
          const r = db.query(query).run(...binds);
          return { meta: { changes: r.changes } };
        },
      };
      return stmt;
    },
  };
}
const iso = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

describe("v17 migration (real SQLite)", () => {
  test("stacked VIP+Premium -> one VIP plan with credit; history kept", async () => {
    const raw = new Database(":memory:");
    const db = d1(raw);
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    const now = new Date().toISOString();
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, tier, tier_expires_at)
      VALUES ('sdq:member1', 'sdq', 'member1', 'm@example.com', 'active', ?, 'vip', ?)`)
      .run(now, iso(30));
    raw.query(`INSERT INTO community_tier_offers (id, community_id, tier, duration_days, price_idr, active)
      VALUES ('p30', 'sdq', 'premium', 30, 100000, 1), ('v30', 'sdq', 'vip', 30, 250000, 1),
             ('p90', 'sdq', 'premium', 90, 270000, 1)`).run();
    raw.query(`INSERT INTO community_entitlement_grants
      (id, community_id, user_id, tier, duration_days, expires_at, source, source_ref, actor, created_at)
      VALUES ('g1', 'sdq', 'member1', 'vip', 30, ?, 'payment', 'order1', 'admin', ?),
             ('g2', 'sdq', 'member1', 'premium', 365, ?, 'payment', 'order2', 'admin', ?)`)
      .run(iso(30), now, iso(37), now);
    raw.query(`INSERT INTO community_quests
      (id, community_id, title, gate_tier, status, created_at, updated_at)
      VALUES ('q1', 'sdq', 'Quest', 'premium', 'published', ?, ?)`).run(now, now);
    // Roll back to v16 and re-run: the v17 migration must convert.
    raw.query("UPDATE community_schema_meta SET value = '16' WHERE key = 'schema_version'").run();
    __resetSchemaReadyForTests();
    await ensureSchema(db);

    const member = raw.query(
      "SELECT tier, tier_expires_at, pending_tier FROM community_memberships WHERE user_id = 'member1'",
    ).get() as any;
    expect(member.tier).toBe("vip");
    expect(member.pending_tier).toBeNull();
    // Premium 37d remaining -> 14.8 VIP credit days beyond VIP expiry.
    const expiryDays = (new Date(member.tier_expires_at).getTime() - Date.now()) / 86400000;
    expect(expiryDays).toBeGreaterThan(44);
    expect(expiryDays).toBeLessThan(45.5);
    // History preserved + one migration ledger row.
    const grants = raw.query(
      "SELECT source FROM community_entitlement_grants WHERE user_id = 'member1' ORDER BY created_at, id",
    ).all() as any[];
    expect(grants.map((g) => g.source)).toContain("payment");
    expect(grants.map((g) => g.source)).toContain("migration-one-plan");
    // Non-standard offer retired; standard periods stay.
    const offers = raw.query("SELECT id, active FROM community_tier_offers ORDER BY id").all() as any[];
    expect(offers.find((o) => o.id === "p90").active).toBe(0);
    expect(offers.find((o) => o.id === "p30").active).toBe(1);
    // Gate backfills.
    const quest = raw.query("SELECT gate_tier, gate_level FROM community_quests WHERE id = 'q1'").get() as any;
    expect(quest).toEqual({ gate_tier: "premium", gate_level: 0 });
    const cats = raw.query("SELECT DISTINCT gate_tier FROM community_categories").all() as any[];
    expect(cats).toEqual([{ gate_tier: "free" }]);
    // Effective SQL reads the one plan (no grants).
    const eff = raw.query(
      `SELECT ${effectiveTierSql("'sdq'", "'member1'")} AS tier,
              ${effectiveTierExpirySql("'sdq'", "'member1'")} AS expires_at`,
    ).get() as any;
    expect(eff.tier).toBe("vip");
    expect(eff.expires_at).toBe(member.tier_expires_at);
    __resetSchemaReadyForTests();
  });

  test("pending due + grace resolve in SQL before materialization", async () => {
    const raw = new Database(":memory:");
    const db = d1(raw);
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    const now = new Date().toISOString();
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, tier, tier_expires_at,
       pending_tier, pending_duration_days, pending_starts_at)
      VALUES ('sdq:due', 'sdq', 'due', '', 'active', ?, 'vip', ?, 'premium', 30, ?),
             ('sdq:grace', 'sdq', 'grace', '', 'active', ?, 'premium', ?, NULL, NULL, NULL),
             ('sdq:gone', 'sdq', 'gone', '', 'active', ?, 'premium', ?, NULL, NULL, NULL)`)
      .run(now, iso(-1), iso(-1), now, iso(-1), now, iso(-10));
    const tierOf = (u: string) => (raw.query(
      `SELECT ${effectiveTierSql("'sdq'", `'${u}'`)} AS tier`,
    ).get() as any).tier;
    expect(tierOf("due")).toBe("premium");
    expect(tierOf("grace")).toBe("premium"); // read-only grace still reads as plan
    expect(tierOf("gone")).toBe("standard");
    __resetSchemaReadyForTests();
  });
  test("P0-A: scheduled paid plan row survives rejected grants, shifts on extend", async () => {
    const raw = new Database(":memory:");
    const db = d1(raw);
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    const now = new Date();
    const vipExpiry = iso(30);
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, tier, tier_expires_at,
       pending_tier, pending_duration_days, pending_starts_at, pending_price_idr,
       plan_price_idr, plan_duration_days)
      VALUES ('sdq:pending', 'sdq', 'pending', '', 'active', ?, 'vip', ?,
              'premium', 365, ?, 1000000, 250000, 30)`)
      .run(now.toISOString(), vipExpiry, vipExpiry);
    const row = () => raw.query(
      `SELECT tier, tier_expires_at, pending_tier, pending_duration_days,
              pending_starts_at, pending_price_idr
         FROM community_memberships WHERE user_id = 'pending'`).get() as any;
    const before = row();
    const plan = { tier: before.tier, expires_at: before.tier_expires_at,
      pending_tier: before.pending_tier,
      pending_duration_days: before.pending_duration_days,
      pending_starts_at: before.pending_starts_at,
      pending_price_idr: before.pending_price_idr,
      price_idr: 250000, duration_days: 30 };
    // Referral-shaped Premium grant, assign-Standard-scheduled and an
    // immediate paid downgrade all reject before any write: the row
    // (and the paid scheduled year) is untouched.
    for (const incoming of [
      { tier: "premium" as const, duration_days: 30, price_idr: 0 },
      { tier: "standard" as const, duration_days: null },
      { tier: "premium" as const, duration_days: 30, price_idr: 100000, mode: "immediate" as const },
    ])
      expect(() => planTransition(plan, incoming, now)).toThrow("scheduled Premium plan");
    expect(row()).toEqual(before);
    // Same-plan extend keeps the scheduled Premium year, shifted to
    // the new VIP expiry; writing that transition (the writePlan
    // columns) leaves pending_* intact in the row.
    const t = planTransition(plan, { tier: "vip", duration_days: 365, price_idr: 2500000 }, now);
    raw.query(`UPDATE community_memberships SET tier = ?, tier_expires_at = ?,
        pending_tier = ?, pending_duration_days = ?, pending_starts_at = ?,
        pending_price_idr = ?, plan_price_idr = ?, plan_duration_days = ?
      WHERE community_id = 'sdq' AND user_id = 'pending'`)
      .run(t.tier, t.expires_at, t.pending_tier, t.pending_duration_days,
        t.pending_starts_at, t.pending_price_idr, t.price_idr, t.duration_days);
    const after = row();
    expect(after.pending_tier).toBe("premium");
    expect(after.pending_duration_days).toBe(365);
    expect(after.pending_price_idr).toBe(1000000);
    expect(after.pending_starts_at).toBe(after.tier_expires_at);
    expect(new Date(after.tier_expires_at).getTime())
      .toBeGreaterThan(new Date(vipExpiry).getTime());
    // A checkout snapshot that would drop it is rejected at the
    // fulfillment guard, row still intact.
    const dropping = { ...t, action: "downgrade-immediate" as const, tier: "premium" as const,
      pending_tier: null, pending_duration_days: null, pending_starts_at: null,
      pending_price_idr: null };
    expect(() => assertPendingPaidPlanKept(
      { ...plan, expires_at: after.tier_expires_at, pending_starts_at: after.pending_starts_at },
      dropping, { now })).toThrow("scheduled Premium plan");
    expect(row()).toEqual(after);
    __resetSchemaReadyForTests();
  });
  test("v58 event ledger: grants backfill as grant events, seq order", async () => {
    const raw = new Database(":memory:");
    const db = d1(raw);
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    const now = new Date().toISOString();
    raw.query(`INSERT INTO community_entitlement_grants
      (id, community_id, user_id, tier, duration_days, expires_at, source, source_ref, actor, created_at, amount_idr, credit_days)
      VALUES ('g-old', 'sdq', 'member9', 'premium', 30, ?, 'payment', 'order-old', 'payment', ?, 100000, 0)`)
      .run(iso(30), now);
    // Roll back to v57: migration must create + backfill the ledger.
    raw.query("DROP TABLE community_entitlement_events").run();
    raw.query("UPDATE community_schema_meta SET value = '57' WHERE key = 'schema_version'").run();
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    const version = raw.query(
      "SELECT value FROM community_schema_meta WHERE key = 'schema_version'").get() as any;
    expect(version.value).toBe("58");
    const events = raw.query(
      `SELECT kind, tier, source, source_ref, grant_id, actor, reason
         FROM community_entitlement_events WHERE user_id = 'member9'`).all() as any[];
    expect(events).toEqual([{ kind: "grant", tier: "premium", source: "payment",
      source_ref: "order-old", grant_id: "g-old", actor: "payment", reason: "" }]);
    // Re-running migration never duplicates the backfilled event.
    raw.query("UPDATE community_schema_meta SET value = '57' WHERE key = 'schema_version'").run();
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    const count = raw.query(
      "SELECT COUNT(*) AS n FROM community_entitlement_events WHERE user_id = 'member9'").get() as any;
    expect(count.n).toBe(1);
    __resetSchemaReadyForTests();
  });
});
