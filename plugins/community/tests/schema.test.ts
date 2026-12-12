// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { ensureSchema, type D1DatabaseLike } from "../src/schema";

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
