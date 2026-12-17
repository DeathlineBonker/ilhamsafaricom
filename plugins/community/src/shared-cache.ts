// Shared-parts cache: rail counts/avatars, rail leaderboard and feed
// categories are identical for every viewer, so member renders should
// not re-query them from single-threaded D1 on every page. Cached 60s
// in the existing SEARCH_CACHE_KV namespace (new key prefix, zero new
// infra) with an in-isolate memo in front. Only staleness (<=60s) is
// traded; nothing audience-specific is ever stored here, and access
// gates always re-read D1 in the feed query itself.
// KV rejects expirationTtl < 60 -- 60 is the platform minimum.
// Staleness never stacks: KV entries carry their write time in an
// envelope and the in-isolate memo expires at write-time + TTL, so a
// value read from KV at +59s is memoised for 1s, not another 60s.
export const SHARED_CACHE_TTL_SECONDS = 60;

export interface SharedKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

const memo = new Map<string, { at: number; value: unknown }>();

export function sharedCacheKey(part: string): string {
  return `shared:v1:${part}`;
}

/** Pure-ish: validate a cached envelope; malformed or legacy
 *  (pre-envelope) entries are a miss, never served with unknown age. */
export function parseShared<T>(raw: string | null): { at: number; value: T } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { at?: unknown; value?: unknown };
    if (!v || typeof v !== "object" || typeof v.at !== "number"
      || !Number.isFinite(v.at) || v.value === undefined) return null;
    return { at: v.at, value: v.value as T };
  } catch {
    return null;
  }
}

async function kvFromEnv(): Promise<SharedKv | null> {
  try {
    const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
    const kv = env.SEARCH_CACHE_KV as SharedKv | undefined;
    return kv && typeof kv.get === "function" && typeof kv.put === "function" ? kv : null;
  } catch {
    return null;
  }
}

/**
 * Read-through cache for viewer-independent bundles. Fail-open: any
 * KV problem falls back to the loader, exactly like no cache.
 * `kv` is injectable for tests; pass undefined for the env binding.
 */
export async function sharedCached<T>(
  part: string,
  loader: () => Promise<T>,
  kv?: SharedKv | null,
): Promise<T> {
  const key = sharedCacheKey(part);
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < SHARED_CACHE_TTL_SECONDS * 1000) {
    return hit.value as T;
  }
  const store = kv === undefined ? await kvFromEnv() : kv;
  if (store) {
    try {
      const cached = parseShared<T>(await store.get(key));
      if (cached !== null && Date.now() - cached.at < SHARED_CACHE_TTL_SECONDS * 1000) {
        // Memo inherits the KV write time: total staleness <= TTL.
        memo.set(key, { at: cached.at, value: cached.value });
        return cached.value;
      }
    } catch {
      // fail open to loader
    }
  }
  const value = await loader();
  const at = Date.now();
  memo.set(key, { at, value });
  if (store) {
    try {
      await store.put(key, JSON.stringify({ at, value }), {
        expirationTtl: SHARED_CACHE_TTL_SECONDS,
      });
    } catch {
      // Cache write failure must never fail the page.
    }
  }
  return value;
}

/** Test hook: drop in-isolate memo entries. */
export function clearSharedMemo(): void {
  memo.clear();
}
