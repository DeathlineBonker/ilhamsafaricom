// Members never land in the admin UI. EmDash OAuth hardcodes its callback
// redirect to /_emdash/admin, so a Subscriber arriving there is sent home to
// the community instead. UX only: API routes are untouched and server
// permissions remain the security boundary. Staff (role >= 20) pass through.
//
// MCP SSO return: /sso/mcp sets a short-lived cookie before sending a
// signed-out visitor to sign in (see src/pages/sso/[app].ts). EmDash
// sign-in lands on the admin or the community, never back on /sso/mcp, so
// when a signed-in visitor with that cookie arrives on one of those
// landing pages, consume the cookie and resume the SSO bridge instead.
import { defineMiddleware } from "astro:middleware";
import { COMMUNITY_PATH, SUBSCRIBER_ROLE } from "../plugins/community/src/constants";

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

// Visitor edge cache: Workers HTML bypasses Cloudflare cache despite
// s-maxage, so store public community pages in Cache API ourselves.
// Safety: only cookieless GETs are served/stored, and only responses the
// page itself marked public (logged-in/private = private,no-store) with
// no Set-Cookie. A signed-in request always has cookies -> bypass, so a
// cached visitor page can never leak into a member session or vice versa.
const CACHEABLE = /^\/community\/[^/]+(\/(about|plans|classroom|calendar|members|quests|leaderboard)?)?\/?$/;
async function visitorCache(context: any): Promise<{ cache: any; key: Request } | null> {
  if (context.request.method !== "GET" || !CACHEABLE.test(context.url.pathname)) return null;
  if (context.request.headers.has("cookie") || context.request.headers.has("authorization")) return null;
  if (context.url.searchParams.has("welcome") || context.url.searchParams.has("notice")) return null;
  const cachesRef = (globalThis as any).caches;
  if (!cachesRef?.default) return null;
  const keyUrl = new URL(context.url);
  keyUrl.searchParams.sort();
  return { cache: cachesRef.default, key: new Request(keyUrl.toString(), { method: "GET" }) };
}

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  const vc = await visitorCache(context).catch(() => null);
  if (vc) {
    const hit = await vc.cache.match(vc.key).catch(() => undefined);
    if (hit) {
      const res = new Response(hit.body, hit);
      res.headers.set("X-Community-Cache", "HIT");
      return res;
    }
  }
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
  if (vc && response.status === 200
      && (response.headers.get("Cache-Control") ?? "").includes("public")
      && !response.headers.has("set-cookie")) {
    const stored = response.clone();
    stored.headers.set("Cache-Control", "public, max-age=30");
    const put = vc.cache.put(vc.key, stored).catch(() => {});
    const ctx = (context.locals as any)?.runtime?.ctx;
    if (ctx?.waitUntil) ctx.waitUntil(put); else await put;
    response.headers.set("X-Community-Cache", "MISS");
  } else if (CACHEABLE.test(pathname)) {
    response.headers.set("X-Community-Cache", vc ? "SKIP" : "BYPASS");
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
