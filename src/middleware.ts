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

const ADMIN_HTML = /^\/_emdash\/admin(\/|$)/;
const AUTH_PAGES = /^\/_emdash\/admin\/(login|signup)(\/|$)/;
// Keep in sync with src/pages/sso/[app].ts.
const MCP_SSO_RETURN_COOKIE = "mcp_sso_return";
const RETURN_TO_COOKIE = "sdq_return_to";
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
export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  const user = (context.locals as { user?: { role?: number } }).user;
  if (
    user &&
    isSsoLandingPage(pathname) &&
    context.cookies.get(MCP_SSO_RETURN_COOKIE)?.value === "1"
  ) {
    const secure = context.url.protocol === "https:";
    const headers = new Headers({
      Location: "/sso/mcp",
      "Set-Cookie": [
        `${MCP_SSO_RETURN_COOKIE}=`,
        "Path=/",
        "Max-Age=0",
        "HttpOnly",
        "SameSite=Lax",
        ...(secure ? ["Secure"] : []),
      ].join("; "),
    });
    return new Response(null, { status: 302, headers });
  }
  const returnTo = user && isSsoLandingPage(pathname) ? context.cookies.get(RETURN_TO_COOKIE)?.value ?? "" : "";
  if (returnTo.startsWith("/") && !returnTo.startsWith("//") && returnTo !== pathname) {
    const secure = context.url.protocol === "https:";
    return new Response(null, { status: 302, headers: new Headers({
      Location: returnTo,
      "Set-Cookie": [`${RETURN_TO_COOKIE}=`, "Path=/", "Max-Age=0", "HttpOnly", "SameSite=Lax", ...(secure ? ["Secure"] : [])].join("; "),
    }) });
  }
  if (user?.role === SUBSCRIBER_ROLE && ADMIN_HTML.test(pathname) && !AUTH_PAGES.test(pathname)) {
    return context.redirect(COMMUNITY_PATH, 302);
  }
  const response = await next();
  if (pathname.startsWith("/community/") && context.request.method === "GET") {
    // Cache accuracy, enforced centrally so a page that forgets cannot
    // leak a shared copy: personalized query params, signed-in
    // renders, and Set-Cookie responses are private; remaining public
    // pages carry Cache-Tag for targeted purge.
    // Vary: Cookie is the signed-in bypass at serve time: Workers
    // Cache key ignores cookies by default, so without it a member
    // would be served the cached anonymous variant. With it, only an
    // identical Cookie header matches -- cookieless visitors share
    // one entry, every session cookie misses to origin.
    const cc = response.headers.get("Cache-Control") ?? "";
    // One owner for the shared/private decision (seo.cacheHeadersFor):
    // personalized params, signed-in, Set-Cookie, and never-shared
    // paths (join/checkout/profile/…) are private even when a page
    // forgot and emitted a shared header.
    const decided = cacheHeadersFor({
      visibility: cc.includes("private") ? "private" : "public",
      loggedIn: !!user, pathname,
      searchParams: context.url.searchParams,
      setCookie: response.headers.has("Set-Cookie"),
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
  return response;
});
