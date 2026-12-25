// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  SHARED_CACHE_TTL_SECONDS,
  clearSharedMemo,
  parseShared,
  sharedCacheKey,
  sharedCached,
  type SharedKv,
} from "../src/shared-cache";

function fakeKv() {
  const store = new Map<string, string>();
  const puts: { key: string; ttl?: number }[] = [];
  const kv: SharedKv = {
    async get(key) { return store.get(key) ?? null; },
    async put(key, value, opts) {
      // Mirror Cloudflare KV: expirationTtl < 60 throws.
      if ((opts?.expirationTtl ?? 0) < 60) throw new Error("ttl too small");
      puts.push({ key, ttl: opts?.expirationTtl });
      store.set(key, value);
    },
  };
  return { kv, store, puts };
}

describe("shared cache", () => {
  test("ttl meets KV minimum", () => {
    expect(SHARED_CACHE_TTL_SECONDS).toBeGreaterThanOrEqual(60);
  });
  test("key prefix", () => {
    expect(sharedCacheKey("zz-test-rail")).toBe("shared:v1:zz-test-rail");
  });
  test("malformed payload is miss", () => {
    expect(parseShared("nope")).toBeNull();
    expect(parseShared("42")).toBeNull();
    expect(parseShared('{"a":1}')).toBeNull(); // legacy pre-envelope: unknown age = miss
    expect(parseShared('{"at":5,"value":{"a":1}}')).toEqual({ at: 5, value: { a: 1 } });
  });
  test("loader once, then memo/KV hit", async () => {
    clearSharedMemo();
    const { kv, puts } = fakeKv();
    let calls = 0;
    const load = async () => { calls++; return { members: 5 }; };
    expect(await sharedCached("zz-test-rail", load, kv)).toEqual({ members: 5 });
    expect(await sharedCached("zz-test-rail", load, kv)).toEqual({ members: 5 });
    expect(calls).toBe(1);
    expect(puts[0].ttl).toBeGreaterThanOrEqual(60);
    clearSharedMemo();
    expect(await sharedCached("zz-test-rail", load, kv)).toEqual({ members: 5 });
    expect(calls).toBe(1); // KV hit across isolates
  });
  test("fail-open without KV", async () => {
    clearSharedMemo();
    expect(await sharedCached("zz-test-categories", async () => [1, 2], null)).toEqual([1, 2]);
  });
});

import { purgeShared, requestMemo } from "../src/shared-cache";

describe("Kontrak B shared cache hardening", () => {
  test("TTL is 300s", () => {
    expect(SHARED_CACHE_TTL_SECONDS).toBe(300);
  });
  test("single-flight: concurrent misses share one loader", async () => {
    clearSharedMemo();
    const { kv } = fakeKv();
    let calls = 0;
    const load = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return { n: calls };
    };
    const [a, b, c] = await Promise.all([
      sharedCached("zz-test-tiers", load, kv),
      sharedCached("zz-test-tiers", load, kv),
      sharedCached("zz-test-tiers", load, kv),
    ]);
    expect(calls).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });
  test("KV write rides waitUntil, render does not await it", async () => {
    clearSharedMemo();
    let putDone = false;
    const kv: SharedKv = {
      async get() { return null; },
      async put() {
        await new Promise((r) => setTimeout(r, 30));
        putDone = true;
      },
    };
    const deferred: Promise<unknown>[] = [];
    const value = await sharedCached("zz-test-offers", async () => [1], kv,
      { waitUntil: (p) => deferred.push(p) });
    expect(value).toEqual([1]);
    expect(putDone).toBe(false);
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
    expect(putDone).toBe(true);
  });
  test("purge drops memo + KV so owner change is immediate", async () => {
    clearSharedMemo();
    const { kv, store } = fakeKv();
    (kv as SharedKv).delete = async (key) => { store.delete(key); };
    let calls = 0;
    const load = async () => ++calls;
    expect(await sharedCached("zz-test-tiers", load, kv)).toBe(1);
    expect(await sharedCached("zz-test-tiers", load, kv)).toBe(1);
    await purgeShared(["zz-test-tiers"], kv);
    expect(store.has(sharedCacheKey("zz-test-tiers"))).toBe(false);
    expect(await sharedCached("zz-test-tiers", load, kv)).toBe(2);
  });
  test("request memo: once per locals+key, failure does not poison", async () => {
    const locals = {};
    let calls = 0;
    const fn = async () => ++calls;
    expect(await requestMemo(locals, "bundle:u1", fn)).toBe(1);
    expect(await requestMemo(locals, "bundle:u1", fn)).toBe(1);
    expect(await requestMemo({}, "bundle:u1", fn)).toBe(2);
    let fails = 0;
    const flaky = async () => {
      if (++fails === 1) throw new Error("boom");
      return "ok";
    };
    await expect(requestMemo(locals, "flaky", flaky)).rejects.toThrow("boom");
    expect(await requestMemo(locals, "flaky", flaky)).toBe("ok");
  });
});
