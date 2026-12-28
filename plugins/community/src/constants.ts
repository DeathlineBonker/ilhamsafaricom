import { siteConfig } from "../../../site.config";

// Plain shared values only; plugin.ts runs in the Worker and never imports index.ts.
// Slice 1 (entry & identity): one community, slug locked at setup, English only.
export const PLUGIN_ID = "community";
export const PLUGIN_VERSION = "0.2.0";
export const ADMIN_PAGES = [{ path: "/community", label: "Community", icon: "users" }] as const;
export const SUMMARY_ROUTE = "summary";
export const UPDATE_ROUTE = "update";
export const MODERATION_ROUTE = "moderation";
export const MODERATE_ROUTE = "moderate";
export const CATEGORIES_ROUTE = "categories";
export const TIERS_ROUTE = "tiers";
export const INVITES_ROUTE = "invites";
export const CLASSROOM_ROUTE = "classroom";
export const MEMBERS_ROUTE = "members";
export const OVERVIEW_ROUTE = "overview";
export const EVENTS_ROUTE = "events";
export const QUESTS_ROUTE = "quests";
export const RESOURCES_ROUTE = "resources";
export const ANALYTICS_ROUTE = "analytics";
// Setup once (Skool pattern): the slug is fixed here and seeded once. No rename UI,
// no old-slug redirects. Name and description stay editable in the dashboard.
// Identity values live in site.config.ts (one owner); these are
// re-exports so existing importers keep one door. The DB community
// row (Manage name/description) wins at runtime where surfaces read
// it; config is the default/seed.
export const COMMUNITY_ID = siteConfig.community.id;
export const COMMUNITY_SLUG = siteConfig.community.slug;
export const COMMUNITY_NAME = siteConfig.community.name;
export const COMMUNITY_DESCRIPTION = siteConfig.community.description;
export const COMMUNITY_PATH = `/community/${COMMUNITY_SLUG}`;
// Community hostname (Fase 1 sdq-dev.nulis.in): one owner here,
// value from site.config. The Worker rewrites this host's short
// paths to COMMUNITY_PATH internally; COMMUNITY_PATH itself does
// not change until the Fase 2 deployment split.
export const COMMUNITY_STAGING_HOSTNAME = siteConfig.community.stagingHostname;
export const COMMUNITY_PRODUCTION_HOSTNAME =
  siteConfig.community.productionHostname;
export const COMMUNITY_HOSTNAMES = [
  COMMUNITY_STAGING_HOSTNAME, COMMUNITY_PRODUCTION_HOSTNAME,
] as const;
export const isCommunityHostname = (hostname: string): boolean =>
  (COMMUNITY_HOSTNAMES as readonly string[])
    .includes(hostname.toLowerCase());
/** Origin of the community deployment serving this hostname; any
 *  other host (website) names the production community origin. */
export const communityOrigin = (hostname?: string | null): string =>
  `https://${hostname && isCommunityHostname(hostname)
    ? hostname.toLowerCase() : COMMUNITY_PRODUCTION_HOSTNAME}`;
/** Internal long path -> the short path a community hostname
 *  serves (query/hash untouched, non-community paths unchanged). */
export function shortPath(path: string): string {
  if (path === COMMUNITY_PATH) return "/";
  if (path.startsWith(`${COMMUNITY_PATH}/`))
    return path.slice(COMMUNITY_PATH.length);
  if (path.startsWith(`${COMMUNITY_PATH}?`)
    || path.startsWith(`${COMMUNITY_PATH}#`))
    return `/${path.slice(COMMUNITY_PATH.length)}`;
  return path;
}
/** Link prefix for community surfaces: short (empty) on the
 *  community hostname, the long community path everywhere else. */
export const communityLinkBase = (hostname: string): string =>
  isCommunityHostname(hostname) ? "" : COMMUNITY_PATH;
/** Pola C one door: any origin this copy serves (website or
 *  community, either environment) -> the community origin of the
 *  SAME environment. Email/invite links always carry the community
 *  hostname, never the personal domain. Unknown origin names the
 *  production community origin. */
export function communityOriginFor(origin?: string | null): string {
  let host = "";
  try { host = new URL(origin ?? "").hostname.toLowerCase(); }
  catch { host = (origin ?? "").trim().toLowerCase(); }
  return host === COMMUNITY_STAGING_HOSTNAME
      || host === `dev.${siteConfig.domain}`
    ? `https://${COMMUNITY_STAGING_HOSTNAME}`
    : `https://${COMMUNITY_PRODUCTION_HOSTNAME}`;
}
/** Pola C one door: a community path or absolute own-host URL ->
 *  absolute short link on the community hostname of its
 *  environment. External URLs pass through untouched. */
export function communityAbsoluteUrl(
  pathOrUrl: string, origin?: string | null,
): string {
  const raw = pathOrUrl.trim();
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const own = [...COMMUNITY_HOSTNAMES, siteConfig.domain,
        `www.${siteConfig.domain}`, `dev.${siteConfig.domain}`];
      if (own.includes(u.hostname.toLowerCase())
          && (u.pathname === COMMUNITY_PATH
            || u.pathname.startsWith(`${COMMUNITY_PATH}/`)))
        return `${communityOriginFor(u.origin)}`
          + `${shortPath(u.pathname)}${u.search}${u.hash}`;
    } catch { /* unparsable: return as given */ }
    return raw;
  }
  const path = raw.startsWith("/") ? raw : `/${raw}`;
  return `${communityOriginFor(origin)}${shortPath(path)}`;
}
// Global routes that already live at root on every host and must
// never be prefixed with the community path.
const COMMUNITY_HOST_PASSTHROUGH = [
  "/api/", "/oauth/", "/.well-known/", "/_emdash/", "/_astro/",
  "/pay/", "/sso/", "/brand/",
];
const COMMUNITY_HOST_PASSTHROUGH_EXACT = new Set([
  "/robots.txt", "/sitemap.xml", "/llms.txt",
  // Legal pages live at root on every deployment (OAuth consent
  // privacy/terms per community domain, Fase 1C).
  "/privacy", "/terms",
]);
export type CommunityHostRoute =
  | { kind: "redirect"; location: string; status: 301 | 302 }
  | { kind: "rewrite"; pathname: string }
  | null;
/** Long-prefix redirect status per hostname: production is the
 *  permanent address (301), staging stays temporary (302). */
export const communityRedirectStatus = (hostname: string): 301 | 302 =>
  hostname.toLowerCase() === COMMUNITY_PRODUCTION_HOSTNAME ? 301 : 302;
/** Fase 2B legacy door: the old website address of the community
 *  301s to the production community hostname, short path + query
 *  (referral ref included) intact. Website staging host is never
 *  claimed — the demo stays alive there. */
export function legacyCommunityRedirect(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host !== siteConfig.domain && host !== `www.${siteConfig.domain}`)
    return null;
  if (url.pathname !== COMMUNITY_PATH
    && !url.pathname.startsWith(`${COMMUNITY_PATH}/`)) return null;
  return `https://${COMMUNITY_PRODUCTION_HOSTNAME}`
    + `${shortPath(url.pathname)}${url.search}`;
}
/** One door for hostname routing: null = not the community host
 *  or a global route, leave the request untouched. */
export function communityHostRoute(url: URL): CommunityHostRoute {
  if (!isCommunityHostname(url.hostname)) return null;
  const { pathname } = url;
  // Manifest/favicon are served by the worker per hostname
  // (manifestForHostname/faviconPathForHostname): static public
  // files are served before the worker and leaked the personal
  // manifest on the community hostname (Fase 1C miss).
  if (pathname === COMMUNITY_PATH || pathname.startsWith(`${COMMUNITY_PATH}/`)) {
    const short = pathname.slice(COMMUNITY_PATH.length) || "/";
    return {
      kind: "redirect", location: `${short}${url.search}`,
      status: communityRedirectStatus(url.hostname),
    };
  }
  if (COMMUNITY_HOST_PASSTHROUGH_EXACT.has(pathname)
    || COMMUNITY_HOST_PASSTHROUGH.some((p) => pathname.startsWith(p)))
    return null;
  return {
    kind: "rewrite",
    pathname: pathname === "/" ? COMMUNITY_PATH : `${COMMUNITY_PATH}${pathname}`,
  };
}
// Gate Stage 4: canonical classroom URLs (copy-link + prev/next + mentions
// later all build from these, never hand-assembled strings).
export const coursePath = (courseId: string) =>
  `${COMMUNITY_PATH}/classroom/${encodeURIComponent(courseId)}`;
export const modulePath = (courseId: string, moduleId: string) =>
  `${coursePath(courseId)}?module=${encodeURIComponent(moduleId)}`;
export const postPath = (slugOrId: string) =>
  `${COMMUNITY_PATH}/feed/${encodeURIComponent(slugOrId)}`;
export const lessonPath = (courseId: string, lessonId: string) =>
  `${coursePath(courseId)}?lesson=${encodeURIComponent(lessonId)}`;
export const SUBSCRIBER_ROLE = 10;
/** Community Moderator (global, membership role) threshold. */
export const MODERATOR_ROLE = 20;
/** Community Editor (40): classroom + quest + calendar + content
 *  (Henry 2026-12-20 four-role model). Moderators cannot manage
 *  classroom/quest creation. */
export const EDITOR_ROLE = 40;
/** EmDash CMS Admin threshold ONLY (separate door); also the
 *  internal numeric value for the community Owner. There is no
 *  community Admin role. */
export const ADMIN_ROLE = 50;
/** SQL fragments at the staff/admin thresholds, ONLY for the live
 *  EmDash users.role column. Surfaces ask can()/canRoleNumber(). */
export const staffRoleSql = (expr: string): string => `${expr} >= ${MODERATOR_ROLE}`;
export const adminRoleSql = (expr: string): string => `${expr} >= ${ADMIN_ROLE}`;
// Tier slots + rank: ONE source (C2/C3). Order IS
// the rank: standard 0 < premium 1 < vip 2; unknown/free = 0.
export const TIER_SLOTS = ["standard", "premium", "vip"] as const;
export type TierSlot = (typeof TIER_SLOTS)[number];
export const tierRank = (slot: string): number =>
  Math.max(0, TIER_SLOTS.indexOf(slot as TierSlot));
// Money label formatIdr: ONE owner src/lib/format.ts (mega D2).

/** Fase 1C one door: HTML served on the community hostname
 *  carries short hrefs, never the long COMMUNITY_PATH prefix.
 *  Surfaces still build long paths internally; the Worker
 *  shortens at the hostname boundary only. */
export function shortenCommunityHrefs(html: string): string {
  return html
    .replaceAll(`"${COMMUNITY_PATH}"`, '"/"')
    .replaceAll(`'${COMMUNITY_PATH}'`, "'/'")
    .replaceAll(`${COMMUNITY_PATH}/`, "/")
    .replaceAll(`${COMMUNITY_PATH}?`, "/?")
    .replaceAll(`${COMMUNITY_PATH}#`, "/#")
    .replaceAll("%2Fcommunity%2Fsdq%2F", "%2F")
    .replaceAll("%2Fcommunity%2Fsdq", "%2F");
}

/** Pola C boundary: a redirect Location leaving this Worker on
 *  the community hostname carries the short path, never the long
 *  COMMUNITY_PATH prefix — guest /manage lands on
 *  /sign-in?returnTo=%2Fmanage in ONE hop instead of bouncing
 *  through the long prefix. Only same-origin community paths are
 *  shortened (path + path-valued query params like returnTo);
 *  external Locations (OAuth providers) pass through untouched. */
export function shortenCommunityLocation(
  location: string, requestUrl: string,
): string {
  let target: URL;
  let request: URL;
  try {
    request = new URL(requestUrl);
    target = new URL(location, request);
  } catch { return location; }
  if (target.origin !== request.origin) return location;
  if (target.pathname !== COMMUNITY_PATH
    && !target.pathname.startsWith(`${COMMUNITY_PATH}/`))
    return location;
  target.pathname = shortPath(target.pathname);
  for (const [key, value] of [...target.searchParams]) {
    if (value === COMMUNITY_PATH
      || value.startsWith(`${COMMUNITY_PATH}/`)
      || value.startsWith(`${COMMUNITY_PATH}?`)
      || value.startsWith(`${COMMUNITY_PATH}#`))
      target.searchParams.set(key, shortPath(value));
  }
  return `${target.pathname}${target.search}${target.hash}`;
}

/** One door for the web app manifest per hostname. Served by the
 *  worker, never a static public file (assets run before the
 *  worker, so a static manifest cannot vary by hostname).
 *  Identity values live in site.config.ts only. */
export function manifestForHostname(hostname: string): string {
  const community = isCommunityHostname(hostname);
  const name = community ? siteConfig.community.name : siteConfig.siteName;
  return JSON.stringify({
    name,
    short_name: name,
    start_url: "/",
    display: "standalone",
    background_color: siteConfig.manifest.backgroundColor,
    theme_color: siteConfig.manifest.themeColor,
    icons: [{
      src: community
        ? siteConfig.manifest.communityIcon
        : siteConfig.manifest.websiteIcon,
      sizes: "512x512",
      type: "image/png",
    }],
  });
}
export const faviconPathForHostname = (hostname: string): string =>
  isCommunityHostname(hostname)
    ? siteConfig.manifest.communityFavicon
    : siteConfig.manifest.websiteFavicon;
