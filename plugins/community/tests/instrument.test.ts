// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { currentStats, instrumentDb, phase, startRenderStats, statsHeaders } from "../src/instrument";
import type { D1DatabaseLike } from "../src/schema";

const fakeDb = (): D1DatabaseLike => ({
  prepare: () => ({
    bind: function () { return this; },
    first: async <T>() => ({ n: 1 }) as T,
    all: async () => ({ results: [] }),
    run: async () => ({}),
  }),
});

describe("render instrumentation", () => {
  test("no stats active: db returned raw, phase passthrough", async () => {
    const db = fakeDb();
    expect(instrumentDb(db)).toBe(db);
    expect(await phase("x", async () => 42)).toBe(42);
  });

  test("counts queries and phases while active", async () => {
    const stats = startRenderStats();
    const db = instrumentDb(fakeDb());
    await phase("search", async () => {
      await db.prepare("SELECT 1").bind(1).first();
      await db.prepare("SELECT 2").all();
      await db.prepare("UPDATE t").run();
    });
    expect(currentStats()).toBe(stats);
    expect(stats.queries).toBe(3);
    expect(stats.phases.search).toBeGreaterThanOrEqual(0);
    const headers = statsHeaders(stats);
    expect(headers["X-Render-Queries"]).toBe("3");
    expect(headers["Server-Timing"]).toContain("search;dur=");
  });
});
