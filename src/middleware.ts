// Personal website middleware (Fase 4 repo split): EmDash admin
// passes through untouched except the stale astro-session
// self-heal on the auth pages and the subscriber reason page;
// the language entry redirect owns / and /id only. No community
// viewer, intent, referral or cache logic lives here anymore.
import { defineMiddleware } from "astro:middleware";
import { decideLocale, SITE_LANG_COOKIE } from "./utils/locale";

const ADMIN_HTML = /^\/_emdash\/admin(\/|$)/;
const AUTH_PAGES = /^\/_emdash\/admin\/(login|signup)(\/|$)/;

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  const user = (context.locals as { user?: { role?: number; disabled?: boolean } }).user;
  const secure = context.url.protocol === "https:";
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
            for (const path of ["/", "/_emdash", "/_emdash/admin", "/community", "/community/sdq"]) {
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
    if (user?.role === 10 && ADMIN_HTML.test(pathname) && !AUTH_PAGES.test(pathname)) {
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
  if ((pathname === "/" || pathname === "/id" || pathname === "/id/")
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
  return next();
});
