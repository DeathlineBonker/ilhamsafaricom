import { defineMiddleware } from "astro:middleware";
import { ROLE_SUBSCRIBER } from "../plugins/community/src/constants";

// Members (Subscriber, role 10) never use the admin dashboard. Native EmDash
// auth lands every login on /_emdash/admin, so redirect member HTML page
// loads to the community. This is UX only: API routes are never touched and
// EmDash permission checks remain the security boundary. Staff (role >= 20)
// pass through to the dashboard as usual. EmDash's own middleware runs first
// (order "pre"), so locals.user is already resolved here.
const PUBLIC_ADMIN_PATHS = [
  "/_emdash/admin/login",
  "/_emdash/admin/signup",
  "/_emdash/admin/invite",
];

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  const user = context.locals.user as { role?: number } | undefined;
  const isAdminPage =
    pathname.startsWith("/_emdash/admin") &&
    !PUBLIC_ADMIN_PATHS.some((path) => pathname.startsWith(path));
  if (isAdminPage && user?.role === ROLE_SUBSCRIBER) {
    return context.redirect("/community");
  }
  return next();
});
