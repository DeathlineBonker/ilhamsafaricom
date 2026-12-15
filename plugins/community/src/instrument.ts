// Cheap render instrumentation (prove, don't guess): per-request D1
// query count + cumulative query time + named phase timings, surfaced
// as response headers on the search page. AsyncLocalStorage scopes the
// counters to one request; pages that never start stats pay nothing
// (getDb returns the raw binding). nodejs_compat is enabled.
import { AsyncLocalStorage } from "node:async_hooks";
import type { D1DatabaseLike, D1Prepared } from "./schema";

export interface RenderStats {
  queries: number;
  queryMs: number;
  phases: Record<string, number>;
  startedAt: number;
}

const als = new AsyncLocalStorage<RenderStats>();

export function startRenderStats(): RenderStats {
  const stats: RenderStats = { queries: 0, queryMs: 0, phases: {}, startedAt: performance.now() };
  als.enterWith(stats);
  return stats;
}

export function currentStats(): RenderStats | null {
  return als.getStore() ?? null;
}

export async function phase<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const stats = currentStats();
  if (!stats) return fn();
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    stats.phases[name] = Math.round((stats.phases[name] ?? 0) + performance.now() - t0);
  }
}

function wrapStatement(stmt: D1Prepared, stats: RenderStats): D1Prepared {
  const timed = async <T>(fn: () => Promise<T>): Promise<T> => {
    const t0 = performance.now();
    try {
      return await fn();
    } finally {
      stats.queries += 1;
      stats.queryMs += performance.now() - t0;
    }
  };
  return {
    bind: (...values: unknown[]) => wrapStatement(stmt.bind(...values), stats),
    first: <T = Record<string, unknown>>() => timed(() => stmt.first<T>()),
    all: <T = Record<string, unknown>>() => timed(() => stmt.all<T>()),
    run: () => timed(() => stmt.run()),
  };
}

/** Wrap the D1 binding with counters, only while stats are active. */
export function instrumentDb(db: D1DatabaseLike): D1DatabaseLike {
  const stats = currentStats();
  if (!stats) return db;
  return { prepare: (query: string) => wrapStatement(db.prepare(query), stats) };
}

export function statsHeaders(stats: RenderStats): Record<string, string> {
  const timing = Object.entries(stats.phases)
    .map(([name, ms]) => `${name};dur=${ms}`)
    .join(", ");
  return {
    "X-Render-Queries": String(stats.queries),
    "X-Render-Query-Ms": String(Math.round(stats.queryMs)),
    ...(timing ? { "Server-Timing": timing } : {}),
  };
}
