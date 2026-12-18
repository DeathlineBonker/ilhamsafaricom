// Members never land in the admin UI. EmDash OAuth hardcodes its callback
// redirect to /_emdash/admin, so a Subscriber arriving there is sent home to
// the community instead. UX only: API routes are untouched and server
// permissions remain the security boundary. Staff pass through.
//
// MCP SSO return: /sso/mcp sets a short-lived cookie before sending a
// signed-out visitor to sign in (see src/pages/sso/[app].ts). EmDash
// sign-in lands on the admin or the community, never back on /sso/mcp, so
// when a signed-in visitor with that cookie arrives on one of those
// landing pages, consume the cookie and resume the SSO bridge instead.
import { defineMiddleware } from "astro:middleware";
import { COMMUNITY_PATH, SUBSCRIBER_ROLE } from "../plugins/community/src/constants";
import { cacheHeadersFor } from "../plugins/community/src/seo";
import {
  INTENT_COOKIE, INTENT_COOKIE_NAMES, LEGACY_INVITE_COOKIE,
  LEGACY_RETURN_TO_COOKIE, REFERRAL_COOKIE_NAME, SSO_RETURN_COOKIE,
  clearCookieHeader, decideLanding, decodeIntent, foldReferralCookie,
  hasIntent, mergeIntent, normalizeRefCode,
  validateInviteCode, validateReturnTo, type SignInIntent,
} from "../plugins/community/src/intent";
import { resolveViewer } from "./lib/identity";

const ADMIN_HTML = /^\/_emdash\/admin(\/|$)/;
const AUTH_PAGES = /^\/_emdash\/admin\/(login|signup)(\/|$)/;
// Cookie names + intent validation: one owner (intent.ts), shared
// with sign-in/join. Keep SSO name in sync with src/pages/sso/[app].ts.
const MCP_SSO_RETURN_COOKIE = SSO_RETURN_COOKIE;
const SSO_LANDING_PAGES = new Set([
  COMMUNITY_PATH,
  `${COMMUNITY_PATH}/`,
  `${COMMUNITY_PATH}/sign-in`,
]);

function isSsoLandingPage(pathname: string): boolean {
  if (SSO_LANDING_PAGES.has(pathname)) return true;
  return ADMIN_HTML.test(pathname) && !AUTH_PAGES.test(pathname);
}

// NOTE: do NOT add a Cache API visitor cache here. PR #132/#133 did
// (caches.default.match/put around next()) and every cookieless GET on
// cacheable community surfaces returned the site 404 in ~2ms, while
// cookie/welcome requests rendered 200. Visitor full-answer caching
// is Astro route caching / Workers Cache in FRONT of the Worker
// (astro.config.mjs routeRules); this middleware only marks which
// origin renders may be stored.
// B0 temporary auth-bounce diagnostics (contract B0, remove in B5).
// Categories only: cookie presence, user presence, role, disabled,
// response status + redirect pathname. NEVER cookie/token values.
// Note: EmDash auth middleware runs before this one, so a bounced
// admin request never reaches here; its absence next to a login-page
// line with session_cookie=present is itself the signal, paired with
// the driver outcome log in src/lib/d1-session-driver.ts.
const B0_AUTH_PATH = /^\/_emdash\/(admin|api\/auth)(\/|$)/;
function b0Log(stage: string, fields: Record<string, unknown>): void {
  console.log(`[b0-auth] ${stage} ${JSON.stringify(fields)}`);
}
// 2026-12-17 loop: callback driver-set ok + D1 row exists, next request
// driver-get miss with cookie present. Either the new Set-Cookie never
// reaches/is accepted by the browser, or a duplicate astro-session
// cookie shadows it. Fingerprint = first 8 hex of SHA-256(value):
// enough to match presented-vs-outgoing across requests, useless as a
// credential. Never log the value itself.
async function b0Fingerprint(value: string | undefined): Promise<string | null> {
  if (!value) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].slice(0, 4)
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  // Stage 5: carry the 30-day referral cookie into locals so EVERY
  // signed-in auto-join door (member snapshot on any community
  // surface, feed/plan API) can attribute a brand-new member even
  // when they never pass /join and the 30-minute intent is long
  // gone. Normalized here once; recordReferral re-validates.
  const referralCode = normalizeRefCode(
    context.cookies.get(REFERRAL_COOKIE_NAME)?.value);
  if (referralCode)
    (context.locals as { referralCode?: string }).referralCode = referralCode;
  const user = (context.locals as { user?: { role?: number; disabled?: boolean } }).user;
  // B2 parallel identity (contract §3): fill locals.viewer beside the
  // legacy locals.user; no page depends on it yet and behavior is
  // unchanged. Only when a session could exist (EmDash user or a
  // Better Auth cookie) and never on the auth doors themselves.
  // resolveViewer skips the Better Auth lookup while
  // MEMBER_AUTH_ENABLED is off and fails open to the legacy identity.
  if (
    (user || context.request.headers.get("cookie")?.includes("better-auth."))
    && !pathname.startsWith("/_emdash/")
    && !pathname.startsWith("/api/auth/")
  ) {
    try {
      const viewer = await resolveViewer(
        context.request, context.locals as unknown as Record<string, unknown>);
      if (viewer)
        (context.locals as { viewer?: unknown }).viewer = viewer;
    } catch { /* fail open: legacy locals.user path untouched */ }
  }
  const b0 = B0_AUTH_PATH.test(pathname);
  if (b0) {
    const rawCookie = context.request.headers.get("cookie") ?? "";
    b0Log("middleware-in", {
      path: pathname, method: context.request.method,
      session_cookie: context.cookies.get("astro-session") ? "present" : "absent",
      session_cookie_count: rawCookie.split("astro-session=").length - 1,
      presented_fp: await b0Fingerprint(context.cookies.get("astro-session")?.value),
      user: user ? "present" : "absent",
      role: user?.role ?? null, disabled: user?.disabled ?? null,
    });
  }
  const secure = context.url.protocol === "https:";
  // Logout clears every intent cookie server-side (they are httpOnly,
  // so client JS cannot): the next person on a shared device must not
  // inherit invite/ref/returnTo/SSO intent. Both doors count (Tahap 3
  // §3.5): the layouts sign out member (Better Auth) then team
  // (EmDash); clearing on the first success already protects the
  // shared device if the second call fails and is retried.
  if (
    (pathname === "/_emdash/api/auth/logout" || pathname === "/api/auth/sign-out")
    && context.request.method === "POST"
  ) {
    const response = await next();
    if (response.ok) {
      for (const name of INTENT_COOKIE_NAMES)
        response.headers.append("Set-Cookie", clearCookieHeader(name, secure));
    }
    return response;
  }
  // SSO return has priority over every other intent.
  if (
    user &&
    isSsoLandingPage(pathname) &&
    context.cookies.get(MCP_SSO_RETURN_COOKIE)?.value === "1"
  ) {
    const headers = new Headers({ Location: "/sso/mcp" });
    for (const name of INTENT_COOKIE_NAMES)
      headers.append("Set-Cookie", clearCookieHeader(name, secure));
    return new Response(null, { status: 302, headers });
  }
  // Consume the sign-in intent in ONE place: a signed-in visitor
  // landing from auth (community root, sign-in, admin) with a stored
  // intent is routed by the shared landing table, and the cookie is
  // cleared either way. Legacy returnTo/invite cookies fold in once.
  const viewer = (context.locals as { viewer?: { effectiveRole?: number } }).viewer;
  const signedIn = !!user || !!viewer;
  if (signedIn && isSsoLandingPage(pathname)) {
    const legacy: SignInIntent = {};
    const legacyReturn = validateReturnTo(context.cookies.get(LEGACY_RETURN_TO_COOKIE)?.value);
    if (legacyReturn) legacy.returnTo = legacyReturn;
    const legacyInvite = validateInviteCode(context.cookies.get(LEGACY_INVITE_COOKIE)?.value);
    if (legacyInvite) legacy.invite = legacyInvite;
    // Stage 5: fold the 30-day referral cookie in — the 30-minute
    // intent expiring (slow inbox, thinking it over for days) must
    // not lose attribution. A non-member then routes to /join?ref=
    // for attribution instead of auto-joining unattributed on the
    // landing surface (which would lock them in as "already a
    // member" forever). The referral cookie is consumed with the
    // intent: /join carries the code in its URL and re-sets/deletes
    // the cookie itself, while an existing member/staff landing
    // must not keep a stale code alive for the next sign-in.
    const intent = foldReferralCookie(
      mergeIntent(legacy,
        decodeIntent(context.cookies.get(INTENT_COOKIE)?.value)),
      context.cookies.get(REFERRAL_COOKIE_NAME)?.value);
    if (hasIntent(intent)) {
      const target = decideLanding({ role: viewer?.effectiveRole ?? user?.role, status: "unknown", intent });
      const headers = new Headers();
      for (const name of [INTENT_COOKIE, LEGACY_RETURN_TO_COOKIE, LEGACY_INVITE_COOKIE, REFERRAL_COOKIE_NAME])
        headers.append("Set-Cookie", clearCookieHeader(name, secure));
      if (target && target.split("?")[0] !== pathname) {
        headers.set("Location", target);
        return new Response(null, { status: 302, headers });
      }
      // Already where the intent points (or nowhere to go): clear the
      // cookies on the normal response instead of looping.
      const response = await next();
      for (const name of [INTENT_COOKIE, LEGACY_RETURN_TO_COOKIE, LEGACY_INVITE_COOKIE, REFERRAL_COOKIE_NAME])
        response.headers.append("Set-Cookie", clearCookieHeader(name, secure));
      return response;
    }
  }
  if (user?.role === SUBSCRIBER_ROLE && ADMIN_HTML.test(pathname) && !AUTH_PAGES.test(pathname)) {
    if (b0) b0Log("middleware-out", { path: pathname, status: 302, reason: "subscriber-admin-bounce" });
    return context.redirect(COMMUNITY_PATH, 302);
  }
  const response = await next();
  if (pathname.startsWith("/community/") && context.request.method === "GET") {
    // Cache accuracy backstop (auth pages set private, no-store
    // themselves; this catches a page that forgets): personalized
    // query params, signed-in
    // renders, and Set-Cookie responses are private; remaining public
    // pages carry Cache-Tag for targeted purge.
    // Vary: Cookie is the signed-in bypass at serve time: Workers
    // Cache runs in front of the Worker and keys Vary variants by
    // the exact header value, so without it a member would be
    // served the cached anonymous variant. Narrowing the key to
    // auth cookies only is impossible from inside the Worker (the
    // lookup already happened); it needs a gateway entrypoint that
    // normalizes Cookie before dispatch -- declared Kontrak B
    // deviation. What IS narrowed here: the shared/private decision
    // (seo.cacheVariantFor) splits on auth cookies only, so an
    // irrelevant cookie never forces private and an auth cookie
    // always does, even when its session no longer resolves.
    const cc = response.headers.get("Cache-Control") ?? "";
    // One owner for the shared/private decision (seo.cacheHeadersFor):
    // personalized params, signed-in, Set-Cookie, and never-shared
    // paths (join/checkout/profile/…) are private even when a page
    // forgot and emitted a shared header.
    const decided = cacheHeadersFor({
      visibility: cc.includes("private") ? "private" : "public",
      loggedIn: signedIn, pathname,
      searchParams: context.url.searchParams,
      setCookie: response.headers.has("Set-Cookie"),
      cookieHeader: context.request.headers.get("cookie"),
    });
    if (decided["Cache-Control"] === "private, no-store" && cc.includes("s-maxage")) {
      response.headers.set("Cache-Control", "private, no-store");
      response.headers.delete("CDN-Cache-Control");
      response.headers.delete("Cache-Tag");
      response.headers.set("X-Community-Edge", "bypass");
    } else if (decided["Cache-Control"] === "private, no-store") {
      response.headers.set("X-Community-Edge", "bypass");
    } else if (cc.includes("s-maxage")) {
      if (!response.headers.has("CDN-Cache-Control"))
        response.headers.set("CDN-Cache-Control", cc);
      if (!response.headers.has("Cache-Tag") && decided["Cache-Tag"])
        response.headers.set("Cache-Tag", decided["Cache-Tag"]);
      const vary = response.headers.get("Vary");
      if (!vary) response.headers.set("Vary", "Cookie");
      else if (!/(^|,)\s*cookie\s*(,|$)/i.test(vary))
        response.headers.set("Vary", `${vary}, Cookie`);
      response.headers.set("X-Community-Edge", "cacheable");
    }
  }
  if (pathname.startsWith("/community/")) {
    // P2 hardening. No CSP: community pages use inline scripts by design;
    // a wrong CSP would break them. These three are safe everywhere.
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  }
  if (b0) {
    const location = response.headers.get("Location");
    let redirectPath: string | null = null;
    if (location) {
      try { redirectPath = new URL(location, context.url).pathname; } catch { redirectPath = "unparseable"; }
    }
    const outgoing = [...context.cookies.headers()];
    const outgoingSession = outgoing.find((h) => h.startsWith("astro-session="));
    b0Log("middleware-out", {
      path: pathname, status: response.status, redirect_path: redirectPath,
      set_cookie: response.headers.has("Set-Cookie") ? "present" : "absent",
      outgoing_cookie_names: outgoing.map((h) => h.split("=")[0]),
      outgoing_fp: await b0Fingerprint(
        outgoingSession?.split(";")[0].split("=").slice(1).join("=")),
      outgoing_attrs: outgoingSession?.split(";").slice(1).map((a) => a.trim()),
    });
  }
  return response;
});
