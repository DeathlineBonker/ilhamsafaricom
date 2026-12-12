// Members never land in the admin UI. EmDash OAuth hardcodes its callback
// redirect to /_emdash/admin, so a Subscriber arriving there is sent home to
// the community instead. UX only: API routes are untouched and server
// permissions remain the security boundary. Staff (role >= 20) pass through.
import { defineMiddleware } from "astro:middleware";
import { COMMUNITY_PATH, SUBSCRIBER_ROLE } from "../plugins/community/src/constants";

const ADMIN_HTML = /^\/_emdash\/admin(\/|$)/;
const AUTH_PAGES = /^\/_emdash\/admin\/(login|signup)(\/|$)/;

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  const user = (context.locals as { user?: { role?: number } }).user;
  if (user?.role === SUBSCRIBER_ROLE && ADMIN_HTML.test(pathname) && !AUTH_PAGES.test(pathname)) {
    return context.redirect(COMMUNITY_PATH, 302);
  }
  const response = await next();
  if (pathname.startsWith("/community/")) {
    // P2 hardening. No CSP: community pages use inline scripts by design;
    // a wrong CSP would break them. These three are safe everywhere.
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  }
  return response;
});
