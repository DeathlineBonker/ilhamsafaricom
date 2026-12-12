// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { checkInIsolate, checkRateLimit, RATE_LIMITS } from "../src/ratelimit";
import { matchesMagicBytes } from "../../../src/pages/api/community/upload";

describe("rate limiter", () => {
  test("in-isolate fallback allows up to limit then blocks with retryAfter", () => {
    const key = `t-${Math.random()}`;
    for (let i = 0; i < 3; i++) expect(checkInIsolate(key, 3, 60, 1000).success).toBe(true);
    const blocked = checkInIsolate(key, 3, 60, 1000);
    expect(blocked.success).toBe(false);
    expect(blocked.retryAfter).toBeGreaterThan(0);
    // Window slides: after period, allowed again.
    expect(checkInIsolate(key, 3, 60, 1000 + 61000).success).toBe(true);
  });

  test("native binding is preferred when present", async () => {
    let seenKey = "";
    const env = { RL_WRITE: { limit: async ({ key }: { key: string }) => { seenKey = key; return { success: false }; } } };
    const out = await checkRateLimit(env, "write", "user-1");
    expect(out.success).toBe(false);
    expect(seenKey).toBe("write:user-1");
    expect(out.retryAfter).toBe(60);
  });

  test("missing binding falls back instead of failing open", async () => {
    const out = await checkRateLimit({}, "join", `ip-${Math.random()}`);
    expect(out.success).toBe(true);
  });

  test("configured limits match P0 spec", () => {
    expect(RATE_LIMITS.write.limit).toBe(30);
    expect(RATE_LIMITS.like.limit).toBe(60);
    expect(RATE_LIMITS.upload.limit).toBe(10);
    expect(RATE_LIMITS.search.limit).toBe(60);
    expect(RATE_LIMITS.join.limit).toBe(10);
    expect(RATE_LIMITS.checkOrder.limit).toBe(6);
  });
});

describe("upload magic bytes", () => {
  const bytes = (...n: number[]) => new Uint8Array(n);
  test("accepts real signatures, rejects spoofed", () => {
    expect(matchesMagicBytes(bytes(0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a), "image/png")).toBe(true);
    expect(matchesMagicBytes(bytes(0xff,0xd8,0xff,0xe0), "image/jpeg")).toBe(true);
    expect(matchesMagicBytes(new TextEncoder().encode("<html>evil"), "image/png")).toBe(false);
    expect(matchesMagicBytes(new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="x"></svg>'), "image/svg+xml")).toBe(true);
    expect(matchesMagicBytes(new TextEncoder().encode('<?xml version="1.0"?><html></html>'), "image/svg+xml")).toBe(false);
  });
});
