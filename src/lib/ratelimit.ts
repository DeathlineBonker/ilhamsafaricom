import { apiFail } from "./api";
// Shared rate limiting (P0): native Cloudflare Workers Rate Limiting bindings
// (wrangler.jsonc `ratelimits`, per-location counters) when present, with
// an in-isolate sliding-window fallback so local dev / a missing binding
// still has a brake instead of none. Native is the real limit at scale;
// the fallback only covers one isolate.
export type RateLimitBinding = {
  limit(options: { key: string }): Promise<{ success: boolean }>;
};

export const RATE_LIMITS = {
  write: { binding: "RL_WRITE", limit: 30, period: 60 },
  like: { binding: "RL_LIKE", limit: 60, period: 60 },
  upload: { binding: "RL_UPLOAD", limit: 10, period: 60 },
  search: { binding: "RL_SEARCH", limit: 60, period: 60 },
  join: { binding: "RL_JOIN", limit: 10, period: 60 },
  checkOrder: { binding: "RL_CHECK_ORDER", limit: 6, period: 60 },
  // P1-12: order creation and the Moota webhook get their own buckets —
  // neither shares (or starves) the search/write limits any more.
  createOrder: { binding: "RL_CREATE_ORDER", limit: 10, period: 60 },
  webhook: { binding: "RL_WEBHOOK", limit: 60, period: 60 },
  analyticsCollect: { binding: "RL_ANALYTICS", limit: 120, period: 60 },
} as const;
export type RateLimitKind = keyof typeof RATE_LIMITS;

// In-isolate fallback: key -> hit timestamps inside the window.
const hits = new Map<string, number[]>();
const MAX_KEYS = 10000;

export function checkInIsolate(
  key: string, limit: number, periodSeconds: number, now = Date.now(),
): { success: boolean; retryAfter: number } {
  const windowMs = periodSeconds * 1000;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) {
    hits.set(key, recent);
    return { success: false, retryAfter: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
  }
  recent.push(now);
  if (hits.size >= MAX_KEYS && !hits.has(key)) hits.clear();
  hits.set(key, recent);
  return { success: true, retryAfter: 0 };
}

export async function checkRateLimit(
  env: Record<string, unknown> | null | undefined,
  kind: RateLimitKind,
  key: string,
): Promise<{ success: boolean; retryAfter: number }> {
  const cfg = RATE_LIMITS[kind];
  const binding = env?.[cfg.binding] as RateLimitBinding | undefined;
  if (binding && typeof binding.limit === "function") {
    try {
      const { success } = await binding.limit({ key: `${kind}:${key}` });
      return { success, retryAfter: success ? 0 : cfg.period };
    } catch {
      // Binding misconfigured/unavailable: fall through to in-isolate.
    }
  }
  return checkInIsolate(`${kind}:${key}`, cfg.limit, cfg.period);
}

/**
 * Contract 4: account AND IP buckets together. A single bucket is
 * dodgeable (rotate accounts from one IP, or one account across IPs);
 * both must pass. Unknown IP (off-Cloudflare) skips the IP bucket rather
 * than collapsing everyone into one shared "unknown" limit; anonymous
 * callers pass only ip, signed-in only userId is not enough anymore.
 */
export async function checkRateLimits(
  env: Record<string, unknown> | null | undefined,
  kind: RateLimitKind,
  who: { userId?: string | null; ip?: string | null },
): Promise<{ success: boolean; retryAfter: number; limitedBy?: "account" | "ip" }> {
  const checks: Promise<{ success: boolean; retryAfter: number; limitedBy: "account" | "ip" }>[] = [];
  if (who.userId) checks.push(checkRateLimit(env, kind, `user:${who.userId}`)
    .then((r) => ({ ...r, limitedBy: "account" as const })));
  if (who.ip && who.ip !== "unknown") checks.push(checkRateLimit(env, kind, `ip:${who.ip}`)
    .then((r) => ({ ...r, limitedBy: "ip" as const })));
  if (!checks.length) return checkRateLimit(env, kind, "unknown");
  const results = await Promise.all(checks);
  const blocked = results.filter((r) => !r.success)
    .sort((a, b) => b.retryAfter - a.retryAfter)[0];
  return blocked ?? { success: true, retryAfter: 0 };
}

export async function getEnv(): Promise<Record<string, unknown>> {
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  return env;
}

/** Client IP for per-IP limits. Only cf-connecting-ip is trusted:
 *  x-forwarded-for is client-spoofable off Cloudflare (P1-12), so
 *  without the Cloudflare header everyone shares the "unknown" bucket
 *  rather than a forgeable per-IP one. */
export function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip")?.trim() || "unknown";
}

export function tooManyRequests(retryAfter: number): Response {
  return apiFail("Too many requests. Please wait a moment and try again.", 429,
    { headers: { "Retry-After": String(Math.max(1, retryAfter)) } });
}
