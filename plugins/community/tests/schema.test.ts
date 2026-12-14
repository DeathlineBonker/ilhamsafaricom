// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { ensureSchema, __resetSchemaReadyForTests, SCHEMA_VERSION, type D1DatabaseLike } from "../src/schema";

// Regression (Slice 6): ensureSchema fired all DDL in one Promise.all.
// CREATE INDEX on the brand-new community_events/community_rsvps tables
// raced ahead of CREATE TABLE, D1 rejected ("no such table"), and the
// rejected promise stayed cached in `ready`, 404ing every community
// route. Fake D1: table creation is slow, index creation is instant and
// throws if its table does not exist yet — the old code fails this.
function fakeDb(): D1DatabaseLike {
  const tables = new Set<string>();
  const cols = ["tier", "trusted", "cover_url", "join_mode", "moderation_default", "module_id", "body_json"]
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
    // Meta create + version select + idempotent community/tier seed only;
    // no DDL waves, no backfill. The seed heals a current-version
    // database whose community row is missing.
    expect(statements.length).toBe(6);
    expect(statements.some((q) => q.includes("INSERT OR IGNORE INTO community ("))).toBe(true);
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
  test("ownerUserIdSql prefers owner_user_id, earliest only as fallback", async () => {
    const { ownerUserIdSql } = await import("../src/schema");
    const sql = ownerUserIdSql("m.community_id");
    expect(sql).toContain("SELECT c.owner_user_id FROM community c WHERE c.id = m.community_id");
    expect(sql.indexOf("owner_user_id")).toBeLessThan(sql.indexOf("ORDER BY m2.joined_at"));
    expect(sql).toContain("status = 'active'");
    expect(sql).toContain("staff_role >= 50"); // fallback owner is EmDash Admin only
  });

  test("migration adds column and backfills earliest active member", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/schema.ts", import.meta.url), "utf8");
    expect(src).toContain('addColumn("community", "owner_user_id", "owner_user_id TEXT")');
    expect(src).toContain("UPDATE community SET owner_user_id = (");
    expect(src).toContain("WHERE owner_user_id IS NULL");
  });
});
