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
    // Only the meta table create + version select; no DDL waves, no backfill.
    expect(statements.length).toBe(2);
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
