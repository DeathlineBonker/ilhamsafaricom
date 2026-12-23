// Shared-parts cache: rail counts/avatars, board, tiers/offers,
// plan benefits, member count and feed categories are identical for
// every viewer, so member renders should not re-query them from
// single-threaded D1 on every page. Cached 300s (Kontrak B, Henry
// approved TTL + purge-on-owner-change) in the existing
// SEARCH_CACHE_KV namespace (key prefix, zero new infra) with an
// in-isolate memo in front. Only staleness (<=300s, less after a
// purge) is traded; nothing audience-specific is ever stored here,
// and access gates always re-read D1 in the surface query itself.
// KV rejects expirationTtl < 60 -- 300 is comfortably above.
// Staleness never stacks: KV entries carry their write time in an
// envelope and the in-isolate memo expires at write-time + TTL, so a
// value read from KV at +299s is memoised for 1s, not another 300s.
//
// Kontrak B hardening:
// - single-flight: concurrent misses in one isolate share ONE
//   loader run (previously every request stampeded D1 on a miss);
// - KV write never blocks the render: it rides waitUntil when the
//   caller passes one, fire-and-forget otherwise;
// - purgeShared() is the owner-change door (tiers/offers/benefits):
//   memo + KV entries drop immediately, TTL is only the backstop.
export const SHARED_CACHE_TTL_SECONDS = 300;

export interface SharedKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  delete?(key: string): Promise<void>;
}

export interface SharedCacheOpts {
  ttlSeconds?: number;
  /** Workers waitUntil: keeps the isolate alive for the KV write
   *  off the render path. */
  waitUntil?: (promise: Promise<unknown>) => void;
}

const memo = new Map<string, { at: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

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
  opts: SharedCacheOpts = {},
): Promise<T> {
  const ttlMs = (opts.ttlSeconds ?? SHARED_CACHE_TTL_SECONDS) * 1000;
  const key = sharedCacheKey(part);
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const flying = inflight.get(key);
  if (flying) return flying as Promise<T>;
  const job = (async (): Promise<T> => {
    const store = kv === undefined ? await kvFromEnv() : kv;
    if (store) {
      try {
        const cached = parseShared<T>(await store.get(key));
        if (cached !== null && Date.now() - cached.at < ttlMs) {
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
      // Never awaited on the render path; a cache-write failure
      // must never fail the page.
      const write = store.put(key, JSON.stringify({ at, value }), {
        expirationTtl: Math.max(60, Math.round(ttlMs / 1000)),
      }).catch(() => {});
      if (opts.waitUntil) {
        try { opts.waitUntil(write); } catch { void write; }
      } else void write;
    }
    return value;
  })();
  inflight.set(key, job);
  try {
    return await job;
  } finally {
    if (inflight.get(key) === job) inflight.delete(key);
  }
}

/** Owner-change purge: drop memo + KV for the named parts so the
 *  next render re-reads D1. Best-effort and fail-open like reads;
 *  TTL 300s remains the backstop if a purge is lost. */
export async function purgeShared(
  parts: string[],
  kv?: SharedKv | null,
): Promise<void> {
  const keys = parts.map(sharedCacheKey);
  for (const key of keys) {
    memo.delete(key);
    inflight.delete(key);
  }
  const store = kv === undefined ? await kvFromEnv() : kv;
  if (!store?.delete) return;
  await Promise.all(keys.map((key) => store.delete!(key).catch(() => {})));
}

/** Category mutation purge (Batch D): the feed nav reads the
 *  shared "categories" part and the rail rides "rail", so a
 *  rename/create/reorder/delete/slowmode that skips this purge
 *  leaves the old label/order in the nav for up to the TTL.
 *  One list, one door — manage-routes calls this, never a
 *  hand-copied part list. */
export const CATEGORY_CACHE_PARTS = ["categories", "rail"] as const;
export async function purgeCategoryCaches(
  kv?: SharedKv | null,
): Promise<void> {
  await purgeShared([...CATEGORY_CACHE_PARTS], kv);
}

/** Member-count purge (Batch D): rail + member-count are two
 *  cached copies of the one active-member count (members.ts owns
 *  the definition); every join/leave/ban/remove/reinstate drops
 *  both together so rail, About and Manage never disagree. */
export function memberCountCacheParts(communityId: string): string[] {
  return ["rail", `member-count:${communityId}`];
}
export async function purgeMemberCountCaches(
  communityId: string,
  kv?: SharedKv | null,
): Promise<void> {
  await purgeShared(memberCountCacheParts(communityId), kv);
}

/** Request memo: one computation per (locals, key) per request.
 *  Page + layout sharing one Astro locals object never re-run the
 *  same viewer/bundle/snapshot work twice. WeakMap keyed by the
 *  locals object itself: entries die with the request. */
const requestMemos = new WeakMap<object, Map<string, Promise<unknown>>>();
export function requestMemo<T>(
  locals: object | null | undefined,
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (!locals || typeof locals !== "object") return fn();
  let perRequest = requestMemos.get(locals);
  if (!perRequest) {
    perRequest = new Map();
    requestMemos.set(locals, perRequest);
  }
  const hit = perRequest.get(key);
  if (hit) return hit as Promise<T>;
  const job = fn();
  perRequest.set(key, job);
  // A failed computation must not poison the rest of the request.
  job.catch(() => {
    if (perRequest!.get(key) === job) perRequest!.delete(key);
  });
  return job;
}

/** Test hook: drop in-isolate memo entries. */
export function clearSharedMemo(): void {
  memo.clear();
  inflight.clear();
}
