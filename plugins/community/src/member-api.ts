// Typed member door over the one API foundation (src/lib/api.ts,
// Kontrak G §3a): endpoint paths are allowlisted here; fetch/CSRF/
// timeout/envelope/sign-out live in the foundation, never re-rolled.
import { apiFetch, apiJson, type ApiInit, type ApiResult } from "../../../src/lib/api";

export {
  CSRF_HEADER, apiFetch, apiJson, envelopeMessage, readEnvelope, signOutMemberDoor,
  type ApiEnvelope, type ApiResult,
} from "../../../src/lib/api";

export type CommunityApiPath =
  | "/api/community/feed"
  | "/api/community/plan"
  | "/api/community/shell"
  | "/api/community/shell?part=bell"
  | "/api/community/shell?part=bell-count"
  | "/api/community/shell?part=settings"
  | "/api/community/upload"
  | "/api/community/manage/tiers"
  | "/api/community/manage/events";

// LT-17: tab HTML is cached in memory (tab-nav.ts, 30s). Every
// successful member mutation through this one door drops that
// cache, so leaving and returning to a tab never replays the
// pre-mutation page (new post, RSVP, quest submit, settings…).
// Reads never invalidate; failed mutations change nothing.
function invalidateTabCache(init: ApiInit, ok: boolean): void {
  const method = (init.method ?? "GET").toUpperCase();
  if (!ok || method === "GET" || method === "HEAD") return;
  if (typeof document !== "undefined")
    document.dispatchEvent(new Event("cm:tab-cache-invalidate"));
}

export async function api(path: CommunityApiPath, init: ApiInit = {}): Promise<Response> {
  const res = await apiFetch(path, init);
  invalidateTabCache(init, res.ok);
  return res;
}

/** Envelope-parsed member call: {ok,status,data,error}, never throws. */
export async function memberJson<T>(
  path: CommunityApiPath, init: ApiInit = {}, fallback?: string,
): Promise<ApiResult<T>> {
  const result = await apiJson<T>(path, init, fallback);
  invalidateTabCache(init, result.ok);
  return result;
}

/** Feed action shorthand: POST /api/community/feed, null on network
 *  failure (the shape most member surfaces already handle). */
export function feedApi(body: Record<string, unknown>): Promise<Response | null> {
  return api("/api/community/feed", {
    method: "POST",
    body: JSON.stringify(body),
  }).catch(() => null);
}
