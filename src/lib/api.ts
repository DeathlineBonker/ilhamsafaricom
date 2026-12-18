// Kontrak G §3a: ONE owner for how the browser talks to our server
// and how our server answers — fetch, CSRF header, timeout, the
// {success, data?, error?:{message}} envelope, and sign-out.
// member-api.ts / admin/api.ts are typed doors over this foundation,
// not parallel systems. Platform endpoints (Better Auth, EmDash)
// keep their own shapes; this client only wraps the call honestly.
export const CSRF_HEADER = "X-EmDash-Request";

export interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: { message: string; code?: string };
}
export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

export type ApiInit = RequestInit & { timeoutMs?: number | null };

/** The one browser fetch: CSRF header + JSON content type for string
 *  bodies + a timeout so a hung request never locks a button. */
export function apiFetch(path: string, init: ApiInit = {}): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set(CSRF_HEADER, "1");
  if (typeof rest.body === "string" && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  const signal = rest.signal
    ?? (timeoutMs === null ? undefined : AbortSignal.timeout(timeoutMs ?? 20_000));
  return fetch(path, { ...rest, headers, signal });
}

/** Envelope message from an already-parsed body, or the fallback.
 *  The only place the error shape is read. */
export function envelopeMessage(doc: unknown, fallback: string): string {
  const msg = (doc as ApiEnvelope<unknown> | null)?.error?.message;
  return typeof msg === "string" && msg ? msg : fallback;
}

/** Parse one envelope response. Success needs BOTH HTTP ok and
 *  success:true — a 200 with success:false is a failure, said so. */
export async function readEnvelope<T>(
  res: Response, fallback = `Request failed (${res.status})`,
): Promise<ApiResult<T>> {
  const doc = (await res.clone().json().catch(() => null)) as ApiEnvelope<T> | null;
  if (res.ok && doc?.success) return { ok: true, status: res.status, data: doc.data ?? null, error: null };
  return { ok: false, status: res.status, data: null, error: envelopeMessage(doc, fallback) };
}

/** apiFetch + readEnvelope; network failure is a result, not a throw,
 *  so callers paint the honest message instead of dying silently. */
export async function apiJson<T>(
  path: string, init: ApiInit = {}, fallback = "Request failed. Try again.",
): Promise<ApiResult<T>> {
  try {
    return await readEnvelope<T>(await apiFetch(path, init), fallback);
  } catch {
    return { ok: false, status: 0, data: null, error: fallback };
  }
}

/** One sign-out, both doors (Henry's rule): member (Better Auth)
 *  session first when this page was rendered with one, then the team
 *  (EmDash) session. Throws on any real failure so the caller stays
 *  on the page and says "you may still be signed in" — never a
 *  redirect that pretends. 401/403 = that door was already closed.
 *  Retry is safe: signing out a closed door succeeds. */
export async function signOutBothDoors(opts: {
  memberSession: boolean;
  fetchFn?: typeof fetch;
}): Promise<void> {
  const doFetch = opts.fetchFn ?? ((p: string, i: ApiInit) => apiFetch(p, i));
  const closed = (res: Response) => res.ok || res.status === 401 || res.status === 403;
  // Both doors are attempted even if the first fails — close what
  // can be closed, then report honestly if either stayed open.
  let failed = false;
  // Always attempt the member door: sign-out with no member session
  // succeeds, and a viewer that failed to render must not leave the
  // member session alive behind a "signed out" redirect.
  void opts.memberSession;
  try {
    if (!closed(await doFetch("/api/auth/sign-out", { method: "POST", body: "{}" })))
      failed = true;
  } catch { failed = true; }
  try {
    if (!closed(await doFetch("/_emdash/api/auth/logout?redirect=/", { method: "POST" })))
      failed = true;
  } catch { failed = true; }
  if (failed) throw new Error("sign-out incomplete — you may still be signed in");
}

/** Switch account: close ONLY the member (Better Auth) door; the
 *  EmDash team session stays untouched. Throws on real failure. */
export async function signOutMemberOnly(): Promise<void> {
  const res = await apiFetch("/api/auth/sign-out", { method: "POST", body: "{}" });
  if (!(res.ok || res.status === 401 || res.status === 403))
    throw new Error("switch account incomplete — you may still be signed in");
}

// --- Server side: the same envelope + the one CSRF guard. ---

export function apiOk<T>(data: T, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ success: true, data } satisfies ApiEnvelope<T>), {
    status, headers: { "Content-Type": "application/json", ...headers },
  });
}
export function apiFail(
  message: string, status: number,
  opts: { code?: string; headers?: Record<string, string> } = {},
): Response {
  const body: ApiEnvelope<never> = {
    success: false,
    error: opts.code ? { code: opts.code, message } : { message },
  };
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json", ...opts.headers },
  });
}
/** Handler payloads that carry their own {ok, error?} verdict become
 *  the one envelope here — ok:false is success:false with the
 *  handler's message, never a 200-shaped lie. */
export function apiResult<T extends { ok?: boolean; error?: string }>(
  out: T, status = 200, headers: Record<string, string> = {},
): Response {
  if (out && out.ok === false)
    return apiFail(out.error || "Request failed. Try again.", status === 200 ? 400 : status, { headers });
  return apiOk(out, status, headers);
}
/** CSRF guard for our routes: same-origin Origin (when sent) + the
 *  CSRF header a cross-site form/fetch cannot set without preflight.
 *  Returns the failure response, or null to proceed. */
export function csrfGuard(request: Request, headers: Record<string, string> = {}): Response | null {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin)
    return apiFail("Cross-origin request refused.", 403, { code: "CSRF_REJECTED", headers });
  if (request.headers.get(CSRF_HEADER) !== "1")
    return apiFail("Missing required header.", 403, { code: "CSRF_REJECTED", headers });
  return null;
}
