// Community code never intervenes on /_emdash/* (Henry 2026-12-18):
// no redirect to the community, no intent/SSO consumption, no logout
// hook, no viewer resolve, no community cache/security headers.
// Two declared exceptions only: the stale astro-session self-heal on
// the EmDash auth pages (repairs EmDash's own login), and the
// Subscriber reason page (Opsi A) at the admin URL itself. API
// routes pass through;
// server permissions remain the security boundary. Staff pass through.
//
// MCP SSO return: /sso/mcp sets a short-lived cookie before sending a
// signed-out visitor to sign in (see src/pages/sso/[app].ts). The SSO
// return is consumed only on community/sign-in landing pages, never
// on the EmDash admin.
import { defineMiddleware } from "astro:middleware";
import {
  COMMUNITY_PATH, SUBSCRIBER_ROLE, isCommunityHostname,
} from "../plugins/community/src/constants";
import { cacheHeadersFor } from "../plugins/community/src/seo";
import {
  INTENT_COOKIE, INTENT_COOKIE_NAMES, LEGACY_INVITE_COOKIE,
  LEGACY_RETURN_TO_COOKIE, REFERRAL_COOKIE_NAME, SSO_RETURN_COOKIE,
  clearCookieHeader, decideLanding, decodeIntent, foldReferralCookie,
  hasIntent, mergeIntent, normalizeRefCode,
  validateInviteCode, validateReturnTo, type SignInIntent,
} from "../plugins/community/src/intent";
import { resolveViewer } from "./lib/identity";
import { decideLocale, SITE_LANG_COOKIE } from "./utils/locale";
import { personalDeployment } from "../site.config";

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

// EmDash admin is NEVER a community landing page: explicit admin
// navigation must not be hijacked by a stale intent/SSO cookie.
function isSsoLandingPage(pathname: string): boolean {
  return SSO_LANDING_PAGES.has(pathname);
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
  // Fase 2C-2: hostname pribadi staging hanya permukaan website
  // pribadi + locale; tidak ada viewer/intent komunitas di sini.
  const isPersonalHost =
    context.url.hostname === personalDeployment.stagingHostname
    || context.url.hostname === personalDeployment.productionHostname
    || context.url.hostname === `www.${personalDeployment.productionHostname}`;
  const user = (context.locals as { user?: { role?: number; disabled?: boolean } }).user;
  const secure = context.url.protocol === "https:";
  // EmDash territory gate: everything under /_emdash/ passes through
  // untouched except the two declared exceptions below.
  if (pathname.startsWith("/_emdash/")) {
    // Stale/corrupt session cookie must never lock login forever
    // (2026-12-18: duplicate astro-session shadowed the fresh one;
    // incognito and cookie-delete both worked). On the EmDash auth
    // pages, a session cookie that produced NO user is invalid by
    // definition: clear it before OAuth starts so the callback's
    // fresh cookie is the only one the browser sends. A valid
    // session has a user and is untouched.
    if (
      AUTH_PAGES.test(pathname) && !user
      && (context.request.method === "GET" || context.request.method === "HEAD")
    ) {
      const raw = context.request.headers.get("cookie") ?? "";
      const names = raw.split(";")
        .map((part) => part.trim().split("=")[0])
        .filter((name) => name === "astro-session" || name === "__Host-astro-session");
      const uniqueNames = [...new Set(names)];
      if (uniqueNames.length) {
        const response = await next();
        for (const name of uniqueNames) {
          if (name === "__Host-astro-session") {
            // __Host- prefix: Path=/ and Secure only, never Domain.
            response.headers.append("Set-Cookie",
              `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`);
          } else {
            for (const path of ["/", "/_emdash", "/_emdash/admin", "/community", COMMUNITY_PATH]) {
              response.headers.append("Set-Cookie",
                `${name}=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
            }
            if (context.url.hostname.includes(".")) {
              const parent = context.url.hostname.split(".").slice(-2).join(".");
              response.headers.append("Set-Cookie",
                `${name}=; Path=/; Domain=.${parent}; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
            }
          }
        }
        return response;
      }
    }
    // Subscriber (member account) at the admin: honest reason page
    // at the same URL (Opsi A), never a bounce to the community.
    if (user?.role === SUBSCRIBER_ROLE && ADMIN_HTML.test(pathname) && !AUTH_PAGES.test(pathname)) {
      // Deployment-agnostic: the team email domain follows the hostname
      // (dev.example.com -> example.com), so a copy for another client
      // names that client's domain, never a hardcoded one.
      const hostLabels = context.url.hostname.split(".").filter(Boolean);
      const twoLevelSuffix = /^(co|com|org|net|ac|sch|go|or|web|my|biz)\.[a-z]{2}$/.test(hostLabels.slice(-2).join("."));
      const teamDomain = hostLabels.slice(twoLevelSuffix ? -3 : -2).join(".");
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Admin — internal team only</title><style>body{font-family:system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#fafafa;color:#171717}main{max-width:26rem;margin:1rem;padding:2rem;background:#fff;border:1px solid #e5e5e5;border-radius:1rem}h1{font-size:1.25rem;margin:0 0 .75rem}p{line-height:1.55;color:#404040}button{display:inline-block;margin:.5rem .5rem 0 0;padding:.6rem 1rem;border-radius:.6rem;border:1px solid #171717;background:#171717;color:#fff;font:inherit;cursor:pointer}</style></head><body><main><h1>Admin dashboard is for the internal team only</h1><p>You are signed in with a member account, which cannot open the EmDash admin. Sign out, then sign in with the admin account or an @${teamDomain} email account.</p><button id="out" type="button">Sign out</button></main><script>document.getElementById("out").addEventListener("click",async()=>{await fetch("/_emdash/api/auth/logout",{method:"POST"}).catch(()=>{});location.href="/_emdash/admin/login?redirect=%2F_emdash%2Fadmin";});</script></body></html>`;
      return new Response(html, {
        status: 403,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
      });
    }
    const response = await next();
    return response;
  }
  // Language entry redirect (website root only, Henry 2026-12-27):
  // decideLocale owns priority; community/admin/api/pay untouched
  // because only / and /id can return a target. 302, never stored.
  if (!isCommunityHostname(context.url.hostname)
    && (pathname === "/" || pathname === "/id" || pathname === "/id/")
    && (context.request.method === "GET" || context.request.method === "HEAD")) {
    const target = decideLocale({
      pathname,
      cookie: context.cookies.get(SITE_LANG_COOKIE)?.value,
      acceptLanguage: context.request.headers.get("accept-language"),
      country: context.request.headers.get("cf-ipcountry"),
      userAgent: context.request.headers.get("user-agent"),
    });
    if (target) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: target === "id" ? "/id" : "/",
          "Cache-Control": "private, no-store",
          Vary: "Accept-Language, Cookie",
        },
      });
    }
  }
  // Stage 5: carry the 30-day referral cookie into locals so EVERY
  // signed-in auto-join door (member snapshot on any community
  // surface, feed/plan API) can attribute a brand-new member even
  // when they never pass /join and the 30-minute intent is long
  // gone. Normalized here once; recordReferral re-validates.
  const referralCode = normalizeRefCode(
    context.cookies.get(REFERRAL_COOKIE_NAME)?.value);
  if (referralCode)
    (context.locals as { referralCode?: string }).referralCode = referralCode;
  // Community viewer: Better Auth session only. EmDash session
  // alone never fills it.
  if (
    !isPersonalHost
    && context.request.headers.get("cookie")?.includes("better-auth.")
    && !pathname.startsWith("/api/auth/")
  ) {
    try {
      const viewer = await resolveViewer(
        context.request, context.locals as unknown as Record<string, unknown>);
      if (viewer)
        (context.locals as { viewer?: unknown }).viewer = viewer;
    } catch { /* anon community */ }
  }
  // Member sign-out clears every intent cookie server-side (they are
  // httpOnly, so client JS cannot): the next person on a shared
  // device must not inherit invite/ref/returnTo/SSO intent. EmDash
  // logout is NOT hooked: community code does not touch /_emdash
  // responses; the layouts sign out member first, so intent is
  // already cleared before the team door closes.
  if (
    pathname === "/api/auth/sign-out"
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
  // landing from auth (community root, sign-in) with a stored
  // intent is routed by the shared landing table, and the cookie is
  // cleared either way. Legacy returnTo/invite cookies fold in once.
  const viewer = (context.locals as { viewer?: { effectiveRole?: number } }).viewer;
  const signedIn = !!viewer; // member door only (Tahap 2); EmDash session alone is not community sign-in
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
      const target = decideLanding({ role: viewer?.effectiveRole, status: "unknown", intent });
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
      // Vary Host too: one Worker serves website + community
      // hostnames, and Workers Cache keys variants by Vary only --
      // without Host the root "/" variant flips between the
      // personal homepage and the community feed (Fase 1B live).
      const vary = response.headers.get("Vary");
      if (!vary) response.headers.set("Vary", "Host, Cookie");
      else {
        let v = vary;
        if (!/(^|,)\s*host\s*(,|$)/i.test(v)) v = `${v}, Host`;
        if (!/(^|,)\s*cookie\s*(,|$)/i.test(v)) v = `${v}, Cookie`;
        response.headers.set("Vary", v);
      }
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
