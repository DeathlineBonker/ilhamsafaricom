// Thin collect door: same-origin POST only, enum allowlist in the
// analytics plugin, no raw IP stored. Consent proof + first-party
// surface beacons land here. No CSRF header requirement: sendBeacon
// cannot set custom headers, and that header silently 403'd every
// beacon (rollup stayed at zero). The gate is a present, same-host
// Origin (browsers always send it on POST) plus Sec-Fetch-Site.
import type { APIRoute } from "astro";
import { handleCollect } from "../../../plugins/analytics/src/public";
import { checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../lib/ratelimit";
import { apiFail, apiOk } from "../../lib/api";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(request.url).host)
    return apiFail("Cross-origin collect refused.", 403);
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none")
    return apiFail("Cross-origin collect refused.", 403);
  const rl = await checkRateLimits(await getEnv().catch(() => null),
    "analyticsCollect", { ip: clientIp(request) });
  if (!rl.success) return tooManyRequests(rl.retryAfter);
  let body: unknown;
  try { body = await request.json(); } catch { return apiFail("Invalid JSON", 400); }
  await handleCollect((body ?? {}) as never, new URL(request.url).hostname);
  return apiOk(null);
};
