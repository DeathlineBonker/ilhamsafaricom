// Kontrak B behavior: viewer bundle = 1 statement agreeing with the
// snapshot fields, identity resolve = 1 joined query, ensureSchema
// steady state writes nothing, planBenefits per-kind counts equal
// the Manage matrix derivation, level distribution buckets in SQL,
// buyer payment settings = 5 keys.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import {
  __resetSchemaReadyForTests, ensureSchema, type D1DatabaseLike,
} from "../src/schema";
import { viewerBundle } from "../src/store";
import { resolveBetterAuthPerson } from "../src/identity";
import { listResources, planBenefits } from "../src/resources";
import { levelDistribution } from "../src/gamification";

function d1(db: any, counter?: { prepares: number; writes: number }): D1DatabaseLike {
  return {
    prepare(query: string) {
      if (counter) counter.prepares++;
      let binds: unknown[] = [];
      const stmt: any = {
        bind: (...v: unknown[]) => { binds = v; return stmt; },
        first: async () => db.query(query).get(...binds) ?? null,
        all: async () => ({ results: db.query(query).all(...binds) }),
        run: async () => {
          if (counter) counter.writes++;
          const r = db.query(query).run(...binds);
          return { meta: { changes: r.changes } };
        },
      };
      return stmt;
    },
  };
}
const now = () => new Date().toISOString();
const iso = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

async function freshDb() {
  const raw = new Database(":memory:");
  const db = d1(raw);
  __resetSchemaReadyForTests();
  await ensureSchema(db);
  raw.query(`CREATE TABLE users (
    id TEXT PRIMARY KEY, email TEXT, name TEXT,
    role INTEGER NOT NULL DEFAULT 10, disabled INTEGER)`).run();
  return { raw, db };
}

describe("viewer bundle: one statement, snapshot-agreeing fields", () => {
  test("membership+plan+points+unread+moderator+owner in 1 query", async () => {
    const { raw, db } = await freshDb();
    raw.query("UPDATE community SET owner_user_id = 'person1' WHERE id = 'sdq'").run();
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, tier, tier_expires_at, points_total)
      VALUES ('sdq:person1', 'sdq', 'person1', 'p@example.com', 'active', ?, 'premium', ?, 42)`)
      .run(now(), iso(30));
    // Heal trigger recomputes points_total on INSERT; set it after.
    raw.query("UPDATE community_memberships SET points_total = 42 WHERE user_id = 'person1'").run();
    raw.query(`INSERT INTO community_notifications
      (id, community_id, user_id, actor_id, kind, text, href, read_at, created_at)
      VALUES ('n1', 'sdq', 'person1', 'x', 'like', 'hi', '', NULL, ?),
             ('n2', 'sdq', 'person1', 'x', 'like', 'hi', '', ?, ?)`).run(now(), now(), now());
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'person1', '', 'owner', ?), ('sdq', 'person1', 'cat1', 'owner', ?)`)
      .run(now(), now());
    const counter = { prepares: 0, writes: 0 };
    const bundle = await viewerBundle("person1", d1(raw, counter));
    expect(counter.prepares).toBe(1);
    expect(counter.writes).toBe(0);
    expect(bundle.status).toBe("active");
    expect(bundle.tier).toBe("premium");
    expect(bundle.points).toBe(42);
    expect(bundle.unread).toBe(1);
    expect(bundle.is_owner).toBe(1);
    expect(bundle.moderatorCategories.sort()).toEqual(["", "cat1"]);
    expect(bundle.plan.tier).toBe("premium");
    void db;
  });
  test("signed-in non-member still gets a row (status null)", async () => {
    const { raw } = await freshDb();
    const bundle = await viewerBundle("ghost", d1(raw));
    expect(bundle.status).toBeNull();
    expect(bundle.tier).toBe("standard");
    expect(bundle.unread).toBe(0);
    expect(bundle.moderatorCategories).toEqual([]);
  });
});

describe("identity resolve: one joined query", () => {
  test("editor membership stamped with BA id resolves in 1 statement", async () => {
    const { raw } = await freshDb();
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, role, ba_user_id)
      VALUES ('sdq:person1', 'sdq', 'person1', 's@example.com', 'active', ?, 'editor', 'ba1')`)
      .run(now());
    const counter = { prepares: 0, writes: 0 };
    const person = await resolveBetterAuthPerson(
      { id: "ba1", email: "s@example.com", name: "S", emailVerified: true },
      d1(raw, counter));
    expect(counter.prepares).toBe(1);
    expect(counter.writes).toBe(0);
    expect(person.personId).toBe("person1");
    expect(person.staff).toEqual({ role: 40 });
    expect(person.effectiveRole).toBe(40);
  });
  test("EmDash admin row never elevates a plain membership", async () => {
    const { raw } = await freshDb();
    // Same email is an EmDash admin — the CMS door grants no
    // community rights; membership role 'member' decides.
    raw.query("INSERT INTO users (id, email, name, role, disabled) VALUES ('ed1', 's@example.com', 'S', 50, NULL)").run();
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, role, ba_user_id)
      VALUES ('sdq:person1', 'sdq', 'person1', 's@example.com', 'active', ?, 'member', 'ba1')`)
      .run(now());
    const person = await resolveBetterAuthPerson(
      { id: "ba1", email: "s@example.com", emailVerified: true }, d1(raw));
    expect(person.personId).toBe("person1");
    expect(person.staff).toBeNull();
    expect(person.effectiveRole).toBe(10);
  });
});

describe("ensureSchema steady state writes nothing", () => {
  test("current version: one SELECT, zero writes on cold isolate", async () => {
    const { raw } = await freshDb();
    __resetSchemaReadyForTests();
    const counter = { prepares: 0, writes: 0 };
    await ensureSchema(d1(raw, counter));
    expect(counter.writes).toBe(0);
    expect(counter.prepares).toBe(1);
  });
});

describe("planBenefits per-kind queries equal matrix derivation", () => {
  test("no compound SELECT: D1 rejects the old 7-branch form live", () => {
    // Proven 2026-12-20: D1 staging rejects the former single
    // compound benefits statement ("too many terms in compound
    // SELECT") while local SQLite accepts it, so the equality test
    // below cannot catch a regression to that shape. Guard the
    // source: benefits stay per-kind small queries, no compound
    // branches anywhere in the resources door.
    const src = readFileSync(new URL("../src/resources.ts", import.meta.url), "utf8");
    expect(src).not.toContain("UNION ALL");
    expect(src).not.toContain("WITH buckets");
  });
  test("counts + levelGated agree across kinds/gates", async () => {
    const { raw, db } = await freshDb();
    const ins = (sql: string, ...binds: unknown[]) => raw.query(sql).run(...binds);
    ins(`INSERT INTO community_courses (id, community_id, title, status, created_at, gate_tier, gate_level, gate_mode)
         VALUES ('c1','sdq','Free course','published',?,'free',0,'custom'),
                ('c2','sdq','Premium course','published',?,'premium',3,'custom'),
                ('c3','sdq','Draft VIP','draft',?,'vip',0,'custom')`, now(), now(), now());
    ins(`INSERT INTO community_modules (id, community_id, course_id, title, created_at, gate_tier, gate_level, gate_mode)
         VALUES ('m1','sdq','c2','Inherit module',?,NULL,0,'inherit'),
                ('m2','sdq','c1','VIP module',?,'vip',0,'custom'),
                ('m3','sdq','c2','Premium module same as parent',?,'premium',0,'custom')`, now(), now(), now());
    ins(`INSERT INTO community_lessons (id, community_id, course_id, module_id, title, created_at, gate_tier, gate_level, gate_mode)
         VALUES ('l1','sdq','c1',NULL,'Member lesson',?,'member',2,'custom'),
                ('l2','sdq','c2','m1','Inherit lesson',?,NULL,0,'inherit')`, now(), now());
    ins(`INSERT INTO community_quests (id, community_id, title, status, created_at, updated_at, gate_tier, gate_level)
         VALUES ('q1','sdq','Quest','published',?,?,NULL,0),
                ('q2','sdq','VIP quest','published',?,?,'vip',5)`, now(), now(), now(), now());
    ins(`INSERT INTO community_events (id, community_id, title, starts_at, ends_at, status, created_at, updated_at, gate_tier, gate_level)
         VALUES ('e1','sdq','Future','2999-01-01T00:00:00Z','2999-01-02T00:00:00Z','published',?,?,'premium',0),
                ('e2','sdq','Past','2020-01-01T00:00:00Z','2020-01-02T00:00:00Z','published',?,?,'free',0)`, now(), now(), now(), now());
    ins(`INSERT INTO community_categories (id, community_id, slug, label, gate_tier, gate_level)
         VALUES ('cat1','sdq','general','General','free',0),
                ('cat2','sdq','vip-room','VIP room','vip',0)`);
    ins(`INSERT INTO community_posts (id, community_id, author_id, category_id, title, status, created_at, updated_at, gate_tier, gate_level)
         VALUES ('p1','sdq','a1','cat1','Free post','published',?,?, 'free',0),
                ('p2','sdq','a1','cat2','Inherit post','published',?,?,NULL,0),
                ('p3','sdq','a1','cat1','Premium post','published',?,?,'premium',0)`,
      now(), now(), now(), now(), now(), now());
    const [benefits, matrix] = await Promise.all([
      planBenefits(db), listResources(db).then((r) => r.benefits),
    ]);
    for (const slot of ["standard", "premium", "vip"] as const) {
      expect(benefits[slot].counts).toEqual(matrix[slot].counts);
      expect(benefits[slot].levelGated).toEqual(matrix[slot].levelGated);
      expect(benefits[slot].experience).toEqual(matrix[slot].experience);
    }
  });
});

describe("level distribution buckets in SQL", () => {
  test("percentages by threshold", async () => {
    const { raw, db } = await freshDb();
    const member = (id: string, points: number) => {
      raw.query(
        `INSERT INTO community_memberships (id, community_id, user_id, email, status, joined_at, points_total)
         VALUES (?, 'sdq', ?, '', 'active', ?, 0)`).run(`sdq:${id}`, id, now());
      // Heal trigger recomputes points_total on INSERT; set it after.
      raw.query("UPDATE community_memberships SET points_total = ? WHERE user_id = ?").run(points, id);
    };
    member("a", 0); member("b", 4); member("c", 5); member("d", 33015);
    const dist = await levelDistribution(db);
    expect(dist[0]).toBe(50);
    expect(dist[1]).toBe(25);
    expect(dist[8]).toBe(25);
    expect(dist.reduce((x, y) => x + y, 0)).toBe(100);
  });
});

describe("buyer payment settings: 5 keys, buyer doors use it", () => {
  test("orders + PayPage source", () => {
    const orders = readFileSync(
      new URL("../../payment/src/orders.ts", import.meta.url), "utf8");
    const keys = orders.match(/BUYER_SETTING_KEYS = \[([\s\S]*?)\] as const/)?.[1] ?? "";
    expect(keys.match(/"/g)?.length).toBe(10); // 5 quoted keys
    expect(keys).not.toContain("xendit");
    expect(keys).not.toContain("stripe");
    const pay = readFileSync(
      new URL("../../payment/src/PayPage.astro", import.meta.url), "utf8");
    expect(pay).toContain("buyerPaymentSettings()");
    expect(pay).not.toContain("paymentSettings()");
  });
});
