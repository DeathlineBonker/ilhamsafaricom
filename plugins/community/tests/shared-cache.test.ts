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
    expect(sharedCacheKey("rail")).toBe("shared:v1:rail");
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
    expect(await sharedCached("rail", load, kv)).toEqual({ members: 5 });
    expect(await sharedCached("rail", load, kv)).toEqual({ members: 5 });
    expect(calls).toBe(1);
    expect(puts[0].ttl).toBeGreaterThanOrEqual(60);
    clearSharedMemo();
    expect(await sharedCached("rail", load, kv)).toEqual({ members: 5 });
    expect(calls).toBe(1); // KV hit across isolates
  });
  test("fail-open without KV", async () => {
    clearSharedMemo();
    expect(await sharedCached("categories", async () => [1, 2], null)).toEqual([1, 2]);
  });
});
