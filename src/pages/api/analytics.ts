// Thin collect door: same-origin POST, enum allowlist in the
// analytics plugin, no raw IP stored. Consent proof + first-party
// surface beacons land here.
import type { APIRoute } from "astro";
import { handleCollect } from "../../../plugins/analytics/src/public";
import { checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../lib/ratelimit";
import { apiFail, apiOk, csrfGuard } from "../../lib/api";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(request.url).host)
    return apiFail("Cross-origin collect refused.", 403);
  const denied = csrfGuard(request);
  if (denied) return denied;
  const rl = await checkRateLimits(await getEnv().catch(() => null),
    "analyticsCollect", { ip: clientIp(request) });
  if (!rl.success) return tooManyRequests(rl.retryAfter);
  let body: unknown;
  try { body = await request.json(); } catch { return apiFail("Invalid JSON", 400); }
  await handleCollect((body ?? {}) as never, new URL(request.url).hostname);
  return apiOk(null);
};
