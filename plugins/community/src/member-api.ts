// Typed member door over the one API foundation (src/lib/api.ts,
// Kontrak G §3a): endpoint paths are allowlisted here; fetch/CSRF/
// timeout/envelope/sign-out live in the foundation, never re-rolled.
import { apiFetch, apiJson, type ApiInit, type ApiResult } from "../../../src/lib/api";

export {
  CSRF_HEADER, apiFetch, apiJson, envelopeMessage, readEnvelope, signOutBothDoors,
  type ApiEnvelope, type ApiResult,
} from "../../../src/lib/api";

export type CommunityApiPath =
  | "/api/community/feed"
  | "/api/community/plan"
  | "/api/community/shell"
  | "/api/community/shell?part=bell"
  | "/api/community/shell?part=settings"
  | "/api/community/upload"
  | "/api/community/manage/tiers"
  | "/api/community/manage/events";

export function api(path: CommunityApiPath, init: ApiInit = {}): Promise<Response> {
  return apiFetch(path, init);
}

/** Envelope-parsed member call: {ok,status,data,error}, never throws. */
export function memberJson<T>(
  path: CommunityApiPath, init: ApiInit = {}, fallback?: string,
): Promise<ApiResult<T>> {
  return apiJson<T>(path, init, fallback);
}

/** Feed action shorthand: POST /api/community/feed, null on network
 *  failure (the shape most member surfaces already handle). */
export function feedApi(body: Record<string, unknown>): Promise<Response | null> {
  return api("/api/community/feed", {
    method: "POST",
    body: JSON.stringify(body),
  }).catch(() => null);
}
