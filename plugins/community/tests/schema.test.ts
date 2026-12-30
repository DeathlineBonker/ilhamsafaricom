// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { ensureSchema, __resetSchemaReadyForTests, SCHEMA_VERSION, type D1DatabaseLike } from "../src/schema";

// Regression (Slice 6): ensureSchema fired all DDL in one Promise.all.
// CREATE INDEX on the brand-new community_events/community_rsvps tables
// raced ahead of CREATE TABLE, D1 rejected ("no such table"), and the
// rejected promise stayed cached in `ready`, 404ing every community
// route. Fake D1: table creation is slow, index creation is instant and
// throws if its table does not exist yet — the old code fails this.
function fakeDb(): D1DatabaseLike {
  const tables = new Set<string>();
  const cols = ["tier", "trusted", "cover_url", "join_mode", "moderation_default", "module_id", "body_pt"]
    .map((name) => ({ name }));
  return {
    prepare(query: string) {
      const stmt = {
        bind: () => stmt,
        first: async () => null,
        all: async <T = Record<string, unknown>>() => ({ results: cols as T[] }),
        run: async () => {
          const table = query.match(/CREATE TABLE IF NOT EXISTS (\w+)/i)?.[1];
          if (table) {
            await new Promise((r) => setTimeout(r, 5));
            tables.add(table);
          }
          const indexOn = query.match(/CREATE INDEX IF NOT EXISTS \w+\s+ON (\w+)/i)?.[1];
          if (indexOn && !tables.has(indexOn)) {
            throw new Error(`no such table: ${indexOn}`);
          }
          return {};
        },
      };
      return stmt;
    },
  };
}

describe("ensureSchema", () => {
  test("creates tables before indexes (no DDL race on new tables)", async () => {
    await expect(ensureSchema(fakeDb())).resolves.toBeUndefined();
  });

  // Regression (production bootstrap): tier/category seeds reference
  // community(id) by foreign key, but the community row was seeded last.
  // On a fresh database D1 rejected the tier insert (INSERT OR IGNORE
  // does not bypass FK failures), ensureSchema threw on every request,
  // and /community/sdq 404'd. Fake D1 enforces that FK order.
  test("seeds community before tier/category rows on a fresh database", async () => {
    __resetSchemaReadyForTests();
    let communitySeeded = false;
    const base = fakeDb();
    const db: D1DatabaseLike = {
      prepare(query: string) {
        const stmt = base.prepare(query) as never as {
          bind: (...v: unknown[]) => unknown;
          first: () => Promise<unknown>;
          all: () => Promise<unknown>;
          run: () => Promise<unknown>;
        };
        const wrapped = {
          bind: (...v: unknown[]) => { stmt.bind(...v); return wrapped; },
          first: () => stmt.first(),
          all: () => stmt.all(),
          run: async () => {
            if (/INSERT OR IGNORE INTO community \(/i.test(query)) communitySeeded = true;
            if (/INSERT OR IGNORE INTO community_(tiers|categories)/i.test(query) && !communitySeeded) {
              throw new Error("FOREIGN KEY constraint failed");
            }
            return stmt.run();
          },
        };
        return wrapped as never;
      },
    };
    await expect(ensureSchema(db)).resolves.toBeUndefined();
    expect(communitySeeded).toBe(true);
    __resetSchemaReadyForTests();
  });
});

describe("schema_version gate", () => {
  test("current version skips DDL + backfill entirely", async () => {
    __resetSchemaReadyForTests();
    const statements: string[] = [];
    const db: D1DatabaseLike = {
      prepare(query: string) {
        statements.push(query);
        const stmt = {
          bind: () => stmt,
          first: async () => ({ value: String(SCHEMA_VERSION) }),
          all: async () => ({ results: [] }),
          run: async () => ({}),
        };
        return stmt as never;
      },
    };
    await ensureSchema(db);
    // Kontrak B: current version = ONE version SELECT, zero writes.
    // Seed/DDL run only when the schema is behind (boot/migration),
    // never on the steady-state read path.
    expect(statements.length).toBe(1);
    expect(statements[0]).toContain("SELECT value FROM community_schema_meta");
    expect(statements.some((q) => q.includes("community_point_events"))).toBe(false);
    __resetSchemaReadyForTests();
  });

  test("likes target index is part of schema DDL", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/schema.ts", import.meta.url), "utf8");
    expect(src).toContain("idx_community_likes_target");
    expect(src).toContain("ON community_likes (target_type, target_id)");
  });
});

describe("explicit owner (v14)", () => {
  test("ownerUserIdSql is explicit owner_user_id only, no earliest fallback", async () => {
    const { ownerUserIdSql } = await import("../src/schema");
    const sql = ownerUserIdSql("m.community_id");
    expect(sql).toContain("SELECT c.owner_user_id FROM community c WHERE c.id = m.community_id");
    expect(sql).not.toContain("ORDER BY");
    expect(sql).not.toContain("staff_role");
  });

  test("migration adds column and backfills earliest active member", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/schema.ts", import.meta.url), "utf8");
    expect(src).toContain('addColumn("community", "owner_user_id", "owner_user_id TEXT")');
    expect(src).toContain("UPDATE community SET owner_user_id = (");
    expect(src).toContain("WHERE owner_user_id IS NULL");
  });
});

describe("v42 identity migration (contract §4)", () => {
  test("prove-before-drop order, no silent catch, role thresholds via constants", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/schema.ts", import.meta.url), "utf8");
    expect(SCHEMA_VERSION).toBe(57); // v57: lessons.video_aspect (Fase 2 container vertikal)
    const v42Start = src.indexOf("// v42 (identity cleanup");
    const v42 = src.slice(v42Start, src.indexOf("})().catch", v42Start));
    // No silent failure in the migration block: a failed copy,
    // index, or verification must throw with the bridge intact.
    expect(v42).not.toContain(".catch");
    // Binding order: inventory/audit, copy, verify, index, drop,
    // stamp last.
    const at = (needle: string) => {
      const i = v42.indexOf(needle);
      expect(i, needle).toBeGreaterThanOrEqual(0);
      return i;
    };
    expect(at("v42-role-not-copied")).toBeLessThan(at("UPDATE community_memberships SET ba_user_id"));
    expect(at("ba_user_id conflicts=")).toBeLessThan(at("idx_community_memberships_ba_user"));
    expect(at("idx_community_memberships_ba_user")).toBeLessThan(
      at("DROP TABLE IF EXISTS community_identity_links"));
    expect(at("DROP TABLE IF EXISTS community_identity_links")).toBeLessThan(
      at("INSERT INTO community_schema_meta"));
    // Partial unique index on ba_user_id; v41 email index stays.
    expect(v42).toContain("WHERE ba_user_id IS NOT NULL");
    expect(src).toContain("idx_community_memberships_one_active_email");
    // Role thresholds come from constants, never raw literals
    // (capability-guard).
    expect(v42).toContain('adminRoleSql("u.role")');
    expect(v42).toContain('staffRoleSql("u.role")');
    expect(v42).toContain("u.role >= ${EDITOR_ROLE}");
    expect(src).not.toMatch(/u\.role >= (?:50|40|20)\b/);
  });
});

describe("v46 trial drop (mega D1)", () => {
  // Real sqlite: fresh DB never creates trial; a v45-shaped DB
  // (trial table + 3 columns + version 45) upgrades and loses them;
  // a second run is a no-op (version gate) and stays absent.
  function d1(raw: any): D1DatabaseLike {
    return {
      prepare(query: string) {
        let binds: unknown[] = [];
        const stmt: any = {
          bind: (...v: unknown[]) => { binds = v; return stmt; },
          first: async () => raw.query(query).get(...binds) ?? null,
          all: async () => ({ results: raw.query(query).all(...binds) }),
          run: async () => {
            const r = raw.query(query).run(...binds);
            return { meta: { changes: r.changes } };
          },
          __exec: () => raw.query(query).run(...binds),
        };
        return stmt;
      },
      batch: async (statements: any[]) => {
        const runAll = raw.transaction(() =>
          statements.map((st) => ({ meta: { changes: st.__exec().changes } })));
        return runAll();
      },
    } as D1DatabaseLike;
  }
  const trialState = (raw: any) => ({
    table: raw.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='community_trial_claims'",
    ).get(),
    cols: raw.query("PRAGMA table_info(community)").all()
      .map((c: any) => c.name)
      .filter((n: string) => n.startsWith("trial_")),
    version: raw.query(
      "SELECT value FROM community_schema_meta WHERE key='schema_version'",
    ).get()?.value,
  });

  test("fresh DB: trial absent, current version, idempotent", async () => {
    const raw = new Database(":memory:");
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    expect(trialState(raw)).toEqual({ table: null, cols: [], version: "57" });
    // v56 About gallery: column exists, seeded community starts
    // with no gallery (empty = About falls back to cover_url).
    expect(raw.query("PRAGMA table_info(community)").all()
      .map((c: any) => c.name)).toContain("about_media_json");
    expect(raw.query("SELECT about_media_json FROM community").get())
      .toEqual({ about_media_json: "" });
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    expect(trialState(raw)).toEqual({ table: null, cols: [], version: "57" });
    __resetSchemaReadyForTests();
  });

  test("v45 fixture upgrade: trial table + columns dropped", async () => {
    const raw = new Database(":memory:");
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    // Rewind to the v45 shape: trial objects back, version 45.
    raw.exec(`CREATE TABLE community_trial_claims (
      user_id TEXT PRIMARY KEY, tier TEXT NOT NULL, claimed_at TEXT NOT NULL)`);
    raw.exec("ALTER TABLE community ADD COLUMN trial_enabled INTEGER NOT NULL DEFAULT 1");
    raw.exec("ALTER TABLE community ADD COLUMN trial_tier TEXT NOT NULL DEFAULT 'premium'");
    raw.exec("ALTER TABLE community ADD COLUMN trial_days INTEGER NOT NULL DEFAULT 7");
    raw.exec("UPDATE community_schema_meta SET value='45' WHERE key='schema_version'");
    expect(trialState(raw).cols).toEqual(["trial_enabled", "trial_tier", "trial_days"]);
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    expect(trialState(raw)).toEqual({ table: null, cols: [], version: "57" });
    // Community row survives the drop.
    expect(raw.query("SELECT COUNT(*) AS n FROM community").get().n).toBe(1);
    __resetSchemaReadyForTests();
  });
});

describe("v52 taxonomy/Bloom (phase B)", () => {
  // Real sqlite through the same d1 shim as the v46 block above:
  // fresh copy seeds feed starters + generic course topics; an
  // upgrading database keeps its data, gets kind='feed' defaults,
  // and never resurrects deleted topics.
  function d1(raw: any): D1DatabaseLike {
    return {
      prepare(query: string) {
        let binds: unknown[] = [];
        const stmt: any = {
          bind: (...v: unknown[]) => { binds = v; return stmt; },
          first: async () => raw.query(query).get(...binds) ?? null,
          all: async () => ({ results: raw.query(query).all(...binds) }),
          run: async () => {
            const r = raw.query(query).run(...binds);
            return { meta: { changes: r.changes } };
          },
          __exec: () => raw.query(query).run(...binds),
        };
        return stmt;
      },
      batch: async (statements: any[]) => {
        const runAll = raw.transaction(() =>
          statements.map((st) => ({ meta: { changes: st.__exec().changes } })));
        return runAll();
      },
    } as D1DatabaseLike;
  }
  const cols = (raw: any, table: string) =>
    raw.query(`PRAGMA table_info(${table})`).all().map((c: any) => c.name);

  test("fresh DB: kind/bloom columns, assignment table, topic seed only when empty", async () => {
    const raw = new Database(":memory:");
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    expect(cols(raw, "community_categories")).toContain("kind");
    expect(cols(raw, "community_courses")).toEqual(expect.arrayContaining(
      ["outcome", "prerequisite_course_id", "bloom", "teaser_mode"]));
    expect(cols(raw, "community_lessons")).toEqual(expect.arrayContaining(
      ["bloom", "teaser_mode"]));
    expect(cols(raw, "community_quests")).toEqual(expect.arrayContaining(
      ["sort_order", "related_course_id", "bloom"]));
    expect(raw.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='community_category_assignments'",
    ).get()).not.toBeNull();
    const byKind = raw.query(
      "SELECT kind, COUNT(*) AS n FROM community_categories GROUP BY kind ORDER BY kind",
    ).all();
    expect(byKind).toEqual([{ kind: "course", n: 3 }, { kind: "feed", n: 5 }]);
    __resetSchemaReadyForTests();
  });

  test("upgrade: data intact, deleted topics stay deleted, additive rerun", async () => {
    const raw = new Database(":memory:");
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    // Owner data + owner deletes every seeded topic.
    raw.exec("DELETE FROM community_categories WHERE kind='course'");
    raw.query(
      `INSERT INTO community_courses (id, community_id, title, outcome, bloom, created_at)
       SELECT 'c1', id, 'Course One', 'Ship it', 'apply', '2026-12-20' FROM community`,
    ).run();
    raw.exec("UPDATE community_schema_meta SET value='51' WHERE key='schema_version'");
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    expect(raw.query("SELECT COUNT(*) AS n FROM community_categories WHERE kind='course'").get().n).toBe(0);
    expect(raw.query("SELECT COUNT(*) AS n FROM community_categories WHERE kind='feed'").get().n).toBe(5);
    expect(raw.query("SELECT outcome, bloom FROM community_courses WHERE id='c1'").get())
      .toEqual({ outcome: "Ship it", bloom: "apply" });
    expect(raw.query(
      "SELECT value FROM community_schema_meta WHERE key='schema_version'").get().value).toBe("57");
    // v53 teaser defaults: existing course first_paragraph, lesson
    // column nullable (null = inherit course).
    expect(raw.query("SELECT teaser_mode FROM community_courses WHERE id='c1'").get())
      .toEqual({ teaser_mode: "first_paragraph" });
    __resetSchemaReadyForTests();
  });
});
