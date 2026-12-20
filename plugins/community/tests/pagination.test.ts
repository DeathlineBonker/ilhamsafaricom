// Pagination phase 1: behavior of the one helper (src/lib/pagination)
// against a real SQLite seed of 150 rows — cursor paging must yield
// every row exactly once, in full-sort order, even when new rows are
// inserted mid-paging; offset pages clamp; broken cursors are safe.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  clampLimit, cursorAfterAsc, cursorAfterDesc, decodeCursor,
  encodeCursor, pageMeta,
} from "../../../src/lib/pagination";

function seedDb(n = 150) {
  const db = new Database(":memory:");
  db.run("CREATE TABLE items (id TEXT PRIMARY KEY, created_at TEXT NOT NULL)");
  const insert = db.prepare("INSERT INTO items (id, created_at) VALUES (?, ?)");
  // Deliberate timestamp ties: 3 rows share each timestamp, so only
  // the id tie-breaker keeps pages from duplicating/skipping.
  for (let i = 0; i < n; i++) {
    const t = new Date(Date.UTC(2026, 0, 1) + Math.floor(i / 3) * 60_000).toISOString();
    insert.run(`item-${String(i).padStart(4, "0")}`, t);
  }
  return db;
}

describe("pagination helper", () => {
  test("clampLimit: one rule, garbage falls back", () => {
    expect(clampLimit(25, { default: 20, max: 100 })).toBe(25);
    expect(clampLimit(9999, { default: 20, max: 100 })).toBe(100);
    expect(clampLimit(0, { default: 20, max: 100 })).toBe(1);
    expect(clampLimit("nope", { default: 20, max: 100 })).toBe(20);
    expect(clampLimit(undefined, { default: 20, max: 100 })).toBe(20);
  });

  test("pageMeta clamps page 999 to the last page, empty is page 1", () => {
    expect(pageMeta(137, 999, 25)).toMatchObject(
      { page: 6, pages: 6, offset: 125, hasNext: false, hasPrev: true, total: 137 });
    expect(pageMeta(0, 5, 25)).toMatchObject(
      { page: 1, pages: 1, offset: 0, hasNext: false, hasPrev: false });
    expect(pageMeta(150, 2, 25).offset).toBe(25);
  });

  test("cursor round-trips; broken cursors decode to first page", () => {
    const key = { t: "2026-01-01T00:00:00.000Z", id: "item-0042" };
    expect(decodeCursor(encodeCursor(key))).toEqual(key);
    for (const bad of ["", "!!!", "aGVsbG8", encodeCursor({} as never),
      null, undefined, 42, "x".repeat(600)])
      expect(decodeCursor(bad as never)).toBeNull();
  });

  test("DESC cursor over 150 seeded rows: each exactly once, full-sort order", () => {
    const db = seedDb(150);
    const expected = (db.query(
      "SELECT id FROM items ORDER BY created_at DESC, id DESC").all() as { id: string }[])
      .map((r) => r.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 50; guard++) {
      const key = decodeCursor(cursor);
      const after = cursorAfterDesc(["created_at", "id"], [key?.t, key?.id]);
      const rows = db.query(
        `SELECT id, created_at FROM items ${after.sql ? `WHERE ${after.sql}` : ""}
         ORDER BY created_at DESC, id DESC LIMIT 26`,
      ).all(...after.binds) as { id: string; created_at: string }[];
      const page = rows.slice(0, 25);
      seen.push(...page.map((r) => r.id));
      if (rows.length <= 25) break;
      const last = page[page.length - 1];
      cursor = encodeCursor({ t: last.created_at, id: last.id });
    }
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(150);
  });

  test("inserting 5 newer rows mid-paging: no duplicates, no skips of the original set", () => {
    const db = seedDb(150);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pageNo = 0; pageNo < 50; pageNo++) {
      const key = decodeCursor(cursor);
      const after = cursorAfterDesc(["created_at", "id"], [key?.t, key?.id]);
      const rows = db.query(
        `SELECT id, created_at FROM items ${after.sql ? `WHERE ${after.sql}` : ""}
         ORDER BY created_at DESC, id DESC LIMIT 26`,
      ).all(...after.binds) as { id: string; created_at: string }[];
      const page = rows.slice(0, 25);
      seen.push(...page.map((r) => r.id));
      if (pageNo === 1) {
        // New rows land above the cursor while the reader pages.
        for (let i = 0; i < 5; i++)
          db.run("INSERT INTO items (id, created_at) VALUES (?, ?)",
            [`new-${i}`, new Date(Date.UTC(2027, 0, 1)).toISOString()]);
      }
      if (rows.length <= 25) break;
      const last = page[page.length - 1];
      cursor = encodeCursor({ t: last.created_at, id: last.id });
    }
    expect(seen.length).toBe(150);
    expect(new Set(seen).size).toBe(150);
    expect(seen.some((id) => id.startsWith("new-"))).toBe(false);
  });

  test("ASC cursor (comments chronology) over 150 rows: exact once", () => {
    const db = seedDb(150);
    const expected = (db.query(
      "SELECT id FROM items ORDER BY created_at ASC, id ASC").all() as { id: string }[])
      .map((r) => r.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 50; guard++) {
      const key = decodeCursor(cursor);
      const after = cursorAfterAsc(["created_at", "id"], [key?.t, key?.id]);
      const rows = db.query(
        `SELECT id, created_at FROM items ${after.sql ? `WHERE ${after.sql}` : ""}
         ORDER BY created_at ASC, id ASC LIMIT 21`,
      ).all(...after.binds) as { id: string; created_at: string }[];
      const page = rows.slice(0, 20);
      seen.push(...page.map((r) => r.id));
      if (rows.length <= 20) break;
      const last = page[page.length - 1];
      cursor = encodeCursor({ t: last.created_at, id: last.id });
    }
    expect(seen).toEqual(expected);
  });

  test("offset pages over 150 rows cover the set exactly once", () => {
    const db = seedDb(150);
    const seen: string[] = [];
    for (let p = 1; p <= 6; p++) {
      const meta = pageMeta(150, p, 25);
      const rows = db.query(
        "SELECT id FROM items ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
      ).all(meta.perPage, meta.offset) as { id: string }[];
      seen.push(...rows.map((r) => r.id));
    }
    expect(seen.length).toBe(150);
    expect(new Set(seen).size).toBe(150);
  });
});
