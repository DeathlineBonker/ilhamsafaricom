// One member-facing API client (D2): every browser call to the
// community member endpoints goes through here so the endpoint paths
// and the X-EmDash-Request header have a single owner. Signature
// mirrors fetch(path, init) and returns the raw Response — callers
// keep their own ok/status/error handling, exactly as with the
// hand-rolled fetch() calls this replaces.
export type CommunityApiPath =
  | "/api/community/feed"
  | "/api/community/plan"
  | "/api/community/shell"
  | "/api/community/shell?part=bell"
  | "/api/community/shell?part=settings"
  | "/api/community/upload"
  | "/api/community/manage/tiers"
  | "/api/community/manage/events";

export function api(path: CommunityApiPath, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("X-EmDash-Request", "1");
  if (typeof init.body === "string" && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  // A hung request must not lock like/send buttons forever.
  const signal = init.signal ?? AbortSignal.timeout(20_000);
  return fetch(path, { ...init, headers, signal });
}

/** Feed action shorthand: POST /api/community/feed, null on network
 *  failure (the shape most member surfaces already handle). */
export function feedApi(body: Record<string, unknown>): Promise<Response | null> {
  return api("/api/community/feed", {
    method: "POST",
    body: JSON.stringify(body),
  }).catch(() => null);
}
