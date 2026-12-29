import { siteConfig } from "../../../site.config";
import {
  COMMUNITY_PATH, COMMUNITY_PRODUCTION_HOSTNAME,
  isCommunityHostname, shortPath,
} from "./constants";
import { absoluteBrandUrl } from "../../../src/lib/email-outbox";

/** Batch P: canonical identity is the production domain from
 *  site.config, never the request host. Staging/preview/www renders
 *  canonicalize to production, and only the production host (apex
 *  or www) is indexable — every other host is noindex from code,
 *  not from a dashboard toggle a copy can forget. */
export const canonicalOrigin = (): string => `https://${siteConfig.domain}`;
export function isIndexableHost(hostname: string | null | undefined): boolean {
  const host = (hostname ?? "").toLowerCase();
  // Website production + community production index; every staging
  // hostname (dev.*, *-dev.*) stays noindex from code.
  return host === siteConfig.domain || host === `www.${siteConfig.domain}`
    || host === COMMUNITY_PRODUCTION_HOSTNAME;
}
/** Brand per surface (Fase 1B): community surfaces and the
 *  community hostname carry the community brand — title suffix,
 *  og site_name, manifest — never the website brand. */
export type BrandSurface = "website" | "community";
export const isCommunitySurface = (
  surface: BrandSurface, hostname?: string | null,
): boolean => surface === "community"
  || (!!hostname && isCommunityHostname(hostname));
export function siteNameForSurface(
  surface: BrandSurface, hostname: string | null | undefined,
  websiteSiteName: string,
): string {
  return isCommunitySurface(surface, hostname)
    ? siteConfig.community.titleSuffix : websiteSiteName;
}
export function fullTitleFor(o: {
  title?: string | null; surface: BrandSurface;
  hostname?: string | null; websiteSiteName: string; separator: string;
  pathname?: string | null;
}): string {
  const brand = siteNameForSurface(o.surface, o.hostname, o.websiteSiteName);
  // Pola B: the sign-in door names itself. AuthCard passes the
  // community name as title, so without this the tab reads only
  // the brand and never says Sign in.
  const pageTitle = o.pathname && shortPath(o.pathname) === "/sign-in"
    && isCommunitySurface(o.surface, o.hostname)
    ? "Sign in" : o.title;
  if (!pageTitle) return brand;
  return pageTitle.includes(brand)
    ? pageTitle : `${pageTitle} ${o.separator} ${brand}`;
}
/** Pola B: per-tab meta description wins over the community
 *  tagline CommunityLayout fills in when a tab passes none (or
 *  passes tagline first). Plans/feed keep their own specific
 *  description; About falls back to the community description,
 *  never the tagline. Private stays private. */
export function metaDescriptionFor(o: {
  communitySurface: boolean; pathname: string;
  description?: string | null; communityName: string;
  fallback?: string | null;
}): string | null {
  const description = o.description?.trim() ? o.description : null;
  if (!o.communitySurface) return description ?? o.fallback ?? null;
  if (description === "Private community") return description;
  const name = o.communityName;
  const tab: Record<string, string> = {
    "/classroom": `Courses and lessons in ${name}: learn in small steps, track your progress, keep growing.`,
    "/quests": `Practice quests in ${name}: do real work, get mentor review, earn points.`,
    "/calendar": `Upcoming events in ${name}: live sessions and community meetups.`,
    "/members": `Meet the members of ${name}.`,
    "/leaderboard": `Member rankings in ${name}: points from posts, lessons, and quests.`,
    "/sign-in": `Sign in to ${name} with Google or an email link.`,
  };
  const path = shortPath(o.pathname);
  if (tab[path]) return tab[path];
  if (path === "/about") return o.fallback ?? description;
  return description ?? o.fallback ?? null;
}
export function manifestHrefFor(
  surface: BrandSurface, hostname?: string | null,
): string {
  return isCommunitySurface(surface, hostname)
    ? "/manifest-community.webmanifest" : "/manifest.webmanifest";
}
/** Canonical for a rendered pathname: on the community hostname
 *  the canonical is that host + short path (production
 *  sdq.nulis.in indexable, staging sdq-dev noindex from code);
 *  everywhere else the website production canonical. */
export function canonicalUrlFor(
  pathname: string, hostname?: string | null,
): string {
  if (hostname && isCommunityHostname(hostname))
    return `https://${hostname.toLowerCase()}${shortPath(pathname)}`;
  return canonicalUrl(pathname);
}
export function canonicalUrl(pathname: string): string {
  return `${canonicalOrigin()}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
}
/** OG/JSON-LD absolutizing is the one brand door
 *  (absoluteBrandUrl in src/lib/email-outbox.ts): scrapers cannot
 *  use relative URLs, so every image/logo/url field below leaves
 *  as absolute https or is omitted. Relative values and own-domain
 *  hosts (staging/www subdomains) resolve to the canonical
 *  production origin; genuinely external URLs keep their host. */
export function absoluteSeoUrl(
  value: string | null | undefined, origin?: string | null,
): string {
  // Base for relative values: the canonical origin, unless the
  // caller names a genuinely different site origin (a copy whose
  // domain differs) — own staging/www hosts still canonicalize.
  let base = canonicalOrigin();
  if (origin) {
    try {
      const host = new URL(origin).hostname;
      if (host !== siteConfig.domain
        && !host.endsWith(`.${siteConfig.domain}`)) base = origin;
    } catch { /* keep canonical */ }
  }
  // Community hostname: relative brand/media URLs absolutize on
  // that host, never the personal domain.
  let originHost = "";
  try { originHost = origin ? new URL(origin).hostname : ""; } catch {}
  if (isCommunityHostname(originHost)) base = `https://${originHost}`;
  const absolute = absoluteBrandUrl(value, base);
  if (!absolute) return absolute;
  try {
    const url = new URL(absolute);
    if (isCommunityHostname(url.hostname)) {
      url.protocol = "https:";
      url.pathname = shortPath(url.pathname);
      url.port = "";
      return url.toString();
    }
    if (url.hostname === siteConfig.domain
      || url.hostname.endsWith(`.${siteConfig.domain}`)) {
      url.protocol = "https:";
      url.hostname = siteConfig.domain;
      url.port = "";
      return url.toString();
    }
  } catch { /* absoluteBrandUrl already validated; keep as-is */ }
  return absolute;
}
/** JSON-LD is inlined with set:html: a literal `</script>` inside
 *  member-controlled text (name/description/review) would break
 *  out of the script element. Escape the HTML-significant chars
 *  as JSON unicode escapes — parsers read the same values. */
export function serializeJsonLd(jsonLd: Record<string, unknown>): string {
  return JSON.stringify(jsonLd)
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
const seoUrl = (value: string, origin?: string | null): string =>
  absoluteSeoUrl(value, origin);

// OG/icon package 2026-12-27 (Henry): versioned brand assets in
// public/brand — new URLs so no stale favicon/preview cache sticks.
// Preview is always a banner, never an icon/logo: community pages
// fall back cover -> community banner, website pages hero -> website
// banner. Logo stays logo/favicon only.
export const OG_WEBSITE_IMAGE = "/brand/og-website-2026-12-27-1200x630.jpg";
export const OG_COMMUNITY_IMAGE = "/brand/og-community-2026-12-28-1200x630.jpg";
export const WEBSITE_ICON = "/brand/is-icon-2026-12-27-favicon-32.png";
export const WEBSITE_APPLE_ICON = "/brand/is-icon-2026-12-27-apple-touch-180.png";
export const COMMUNITY_ICON = "/brand/sdq-icon-2026-12-28-favicon-32.png";
export const COMMUNITY_APPLE_ICON = "/brand/sdq-icon-2026-12-28-apple-touch-180.png";
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export function previewImageFor(o: {
  surface: "website" | "community";
  image?: string | null;
}): string {
  // Pola B: community share preview is always the 1200x630 brand
  // banner. The community cover (1600x900) made tab shares a
  // different image/ratio than Privacy/Terms; one banner, one
  // ratio, width/height/alt always true. Website keeps its own
  // page image, banner only as fallback.
  if (o.surface === "community") return OG_COMMUNITY_IMAGE;
  if (o.image?.trim()) return o.image;
  return OG_WEBSITE_IMAGE;
}

/** Fase 3D og contract: one writer per tag (EmDashHead on website
 *  surfaces, Base manual block on community), og:type is declared
 *  by the page, and image dimensions/alt are claimed only when
 *  true: dims only for the exact known 1200x630 banner (path
 *  compared, never guessed from an empty image field), alt from
 *  the image itself when it has one, brand name only for the
 *  brand banner. */
export type OgType = "website" | "article";
export interface ArticleMeta {
  publishedTime?: string | null;
  modifiedTime?: string | null;
  author?: string | null;
}
export function isKnownOgBanner(
  image: string | null | undefined,
): boolean {
  if (!image?.trim()) return false;
  let pathname: string;
  try {
    pathname = new URL(image, canonicalOrigin()).pathname;
  } catch { return false; }
  return pathname === OG_WEBSITE_IMAGE
    || pathname === OG_COMMUNITY_IMAGE;
}
export function ogImageAltFor(o: {
  image?: string | null;
  imageAlt?: string | null;
  brandName: string;
}): string | null {
  if (o.imageAlt?.trim()) return o.imageAlt.trim();
  return isKnownOgBanner(o.image) ? o.brandName : null;
}

// Slice 8: visibility-driven SEO decisions, pure + tested.
// Visibility switch timing: origin checks visibility on every request
// (immediate), but shared caches may serve the previous public copy
// until s-maxage expires. Windows below bound that delay: pages <=30s
// (+60s stale-while-revalidate), discovery files <=60s with NO stale
// serving, media <=300s. Search/AI indexes update on their own crawl
// schedule — no header can force that.
export function robotsFor(
  visibility: string, indexable: boolean, hostname?: string | null,
): string | undefined {
  // Batch P: a non-production host (staging/preview) is never
  // indexable, whatever the surface decision says.
  if (hostname !== undefined && !isIndexableHost(hostname))
    return "noindex, nofollow";
  return visibility === "private" || !indexable ? "noindex, nofollow" : undefined;
}
// Phase H1: indexability is a system default owned here, not a
// per-page opt-in. Public tabs are indexable when the community is
// public (robotsFor still closes private); members (privacy),
// manage and personal surfaces (activeTab "none": profile,
// notifications, search, checkout, confirm-setting, unsubscribe)
// are never indexable. An explicit page prop still wins.
const INDEXABLE_TABS = new Set([
  "community", "classroom", "calendar", "quests", "leaderboard",
  "about", "plans",
]);
export function indexableForTab(tab: string): boolean {
  return INDEXABLE_TABS.has(tab);
}
// Phase H2: the indexable surface paths, derived from the same tab
// set indexableForTab reads, so sitemap/llms.txt enumerate exactly
// the surfaces that may be indexed and cannot drift from the robots
// decision. The feed tab is the community base path itself.
export function indexableCommunityPaths(basePath: string): string[] {
  const base = basePath.replace(/\/+$/, "");
  return [...INDEXABLE_TABS].map((tab) =>
    tab === "community" ? base : `${base}/${tab}`);
}
export function cleanText(s: string, max = 500): string {
  return s.replace(/\s+/g, " ").trim().slice(0, max);
}
export function communityJsonLd(o: {
  name: string; description: string; url: string; image?: string | null; logo?: string | null;
  memberCount: number;
  // Phase H2: the owner's own links (personalization) and the
  // visible owner name — only ever passed when they are on the page.
  sameAs?: string[];
  founderName?: string | null;
  rating?: { average: number; count: number } | null;
  reviews?: { author: string; rating: number; body: string; datePublished: string }[];
}) {
  const sameAs = [...new Set((o.sameAs ?? [])
    .map((u) => u.trim()).filter((u) => u.startsWith("https://")))];
  const url = seoUrl(o.url);
  const image = absoluteSeoUrl(o.image, url);
  // Logo only: the cover (image) never doubles as the logo.
  const logo = absoluteSeoUrl(o.logo, url);
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: o.name,
    description: cleanText(o.description, 300),
    url,
    mainEntityOfPage: url,
    ...(image ? { image } : {}),
    ...(logo ? { logo } : {}),
    ...(sameAs.length ? { sameAs } : {}),
    ...(o.founderName?.trim()
      ? { founder: { "@type": "Person", name: o.founderName.trim() } } : {}),
    interactionStatistic: {
      "@type": "InteractionCounter",
      interactionType: "https://schema.org/JoinAction",
      userInteractionCount: o.memberCount,
    },
    potentialAction: { "@type": "JoinAction", target: `${url.replace(/\/about$/, "")}/join` },
  };
  if (o.rating && o.rating.count > 0) {
    ld.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: Number(o.rating.average.toFixed(1)),
      reviewCount: o.rating.count,
      bestRating: 5, worstRating: 1,
    };
  }
  if (o.reviews && o.reviews.length > 0) {
    ld.review = o.reviews.slice(0, 10).map((r) => ({
      "@type": "Review",
      author: { "@type": "Person", name: r.author || "Member" },
      reviewRating: { "@type": "Rating", ratingValue: r.rating, bestRating: 5, worstRating: 1 },
      ...(r.body ? { reviewBody: cleanText(r.body, 500) } : {}),
      datePublished: r.datePublished,
    }));
  }
  return ld;
}
export function feedJsonLd(o: {
  name: string; description: string; url: string;
  posts: { title: string; url: string }[];
}) {
  return {
    "@context": "https://schema.org", "@type": "CollectionPage",
    name: o.name, description: cleanText(o.description, 300), url: seoUrl(o.url),
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: o.posts.length,
      itemListElement: o.posts.map((p, i) => ({
        "@type": "ListItem", position: i + 1, name: p.title, url: seoUrl(p.url, o.url),
      })),
    },
  };
}
// Phase H1 JSON-LD builders: one owner (this file), values always
// derived from visible page data — never invented ratings/prices.
export function breadcrumbJsonLd(items: { name: string; url: string }[]) {
  return {
    "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem", position: i + 1, name: item.name, item: seoUrl(item.url),
    })),
  };
}
export function itemListJsonLd(o: {
  name: string; url: string; items: { name: string; url: string }[];
}) {
  return {
    "@context": "https://schema.org", "@type": "ItemList",
    name: o.name, url: seoUrl(o.url), numberOfItems: o.items.length,
    itemListElement: o.items.map((item, i) => ({
      "@type": "ListItem", position: i + 1, name: item.name, url: seoUrl(item.url, o.url),
    })),
  };
}
export function courseJsonLd(o: {
  name: string; description: string; url: string;
  providerName: string; providerUrl: string;
  image?: string | null; outcome?: string | null;
  educationalLevel?: string | null;
  topics?: string[]; modules?: string[];
  hasFreePreview?: boolean;
}) {
  return {
    "@context": "https://schema.org", "@type": "Course",
    name: o.name, description: cleanText(o.description, 300), url: seoUrl(o.url),
    provider: { "@type": "Organization", name: o.providerName, url: seoUrl(o.providerUrl, o.url) },
    ...(absoluteSeoUrl(o.image, o.url) ? { image: absoluteSeoUrl(o.image, o.url) } : {}),
    ...(o.outcome ? { teaches: cleanText(o.outcome, 300) } : {}),
    ...(o.educationalLevel ? { educationalLevel: o.educationalLevel } : {}),
    ...(o.topics?.length ? { about: o.topics } : {}),
    ...(o.modules?.length ? {
      hasCourseInstance: {
        "@type": "CourseInstance", courseMode: "online",
      },
      syllabusSections: o.modules.map((name) => ({
        "@type": "Syllabus", name,
      })),
    } : {}),
    ...(o.hasFreePreview ? { isAccessibleForFree: true } : {}),
  };
}
// Phase H2 builders. Same rule as H1: every value comes from data
// visible on the page; a field with no visible source is omitted,
// never filled with a plausible invention.
export function eventJsonLd(o: {
  name: string; description?: string | null; url: string;
  startDate: string; endDate: string;
  location?: string | null; image?: string | null;
  organizerName: string; organizerUrl: string;
  isAccessibleForFree?: boolean;
}) {
  const location = o.location?.trim();
  return {
    "@context": "https://schema.org", "@type": "Event",
    name: o.name,
    ...(o.description?.trim()
      ? { description: cleanText(o.description, 300) } : {}),
    url: seoUrl(o.url), startDate: o.startDate, endDate: o.endDate,
    ...(location ? {
      location: /^https?:\/\//.test(location)
        ? { "@type": "VirtualLocation", url: location }
        : { "@type": "Place", name: location },
    } : {}),
    ...(absoluteSeoUrl(o.image, o.url) ? { image: absoluteSeoUrl(o.image, o.url) } : {}),
    organizer: {
      "@type": "Organization", name: o.organizerName, url: seoUrl(o.organizerUrl, o.url),
    },
    ...(o.isAccessibleForFree ? { isAccessibleForFree: true } : {}),
  };
}
export function plansJsonLd(o: {
  name: string; url: string; description?: string | null;
  // Actually-sold offers only: the caller filters retired/
  // grandfathered slots out; this builder never widens the set.
  offers: {
    name: string; priceIdr: number; durationDays: number | null; url: string;
  }[];
}) {
  return {
    "@context": "https://schema.org", "@type": "ItemList",
    name: o.name, url: seoUrl(o.url),
    ...(o.description?.trim()
      ? { description: cleanText(o.description, 300) } : {}),
    numberOfItems: o.offers.length,
    itemListElement: o.offers.map((offer, i) => ({
      "@type": "ListItem", position: i + 1,
      item: {
        "@type": "Offer", name: offer.name, url: seoUrl(offer.url, o.url),
        price: offer.priceIdr, priceCurrency: "IDR",
        availability: "https://schema.org/InStock",
        ...(offer.durationDays
          ? { eligibleDuration: `P${offer.durationDays}D` } : {}),
      },
    })),
  };
}
export function videoObjectJsonLd(o: {
  name: string; description?: string | null;
  contentUrl?: string | null; embedUrl?: string | null;
  thumbnailUrl?: string | null;
}) {
  return {
    "@context": "https://schema.org", "@type": "VideoObject",
    name: o.name,
    ...(o.description?.trim()
      ? { description: cleanText(o.description, 300) } : {}),
    ...(absoluteSeoUrl(o.thumbnailUrl) ? { thumbnailUrl: absoluteSeoUrl(o.thumbnailUrl) } : {}),
    ...(absoluteSeoUrl(o.contentUrl) ? { contentUrl: absoluteSeoUrl(o.contentUrl) } : {}),
    ...(absoluteSeoUrl(o.embedUrl) ? { embedUrl: absoluteSeoUrl(o.embedUrl) } : {}),
  };
}
// P1: HTTP cache for public pages. Only anonymous public renders are
// shared-cacheable (logged-in pages carry composer/rail personalization);
// private community is never stored by any cache.
export function cacheControlFor(visibility: string, loggedIn: boolean): string {
  return visibility === "private" || loggedIn
    ? "private, no-store"
    : "public, max-age=0, s-maxage=30, stale-while-revalidate=60";
}
// Contract 4 cache accuracy. Shared caching stays header-only (s-maxage);
// the Cache API visitor middleware caused site-wide 404s (PR #134) and
// must not return. Accuracy rules:
// - only anonymous + public is shared-cacheable (above);
// - personalized query params are never shared-cached; q is not
//   personalized for anonymous visitors (same query = same public
//   answer, served by route cache; distinct queries still hit the
//   origin rate limit);
// - Cache-Tag names each surface so a purge (dashboard/API) can drop
//   exactly it; without a purge, s-maxage+SWR bounds staleness to <=90s.
export const PRIVATE_QUERY_PARAMS = ["welcome", "notice", "invite", "token", "turnstile"];
export function cacheTagsForPath(pathname: string): string[] {
  const tags = ["community"];
  if (/\/feed\//.test(pathname)) tags.push("community-feed", "community-post");
  else if (/\/classroom/.test(pathname)) tags.push("community-classroom");
  else if (/\/members/.test(pathname)) tags.push("community-members");
  else if (/\/about/.test(pathname)) tags.push("community-about");
  else if (/\/plans/.test(pathname)) tags.push("community-plans");
  else if (/\/calendar/.test(pathname)) tags.push("community-calendar");
  else if (/\/leaderboard/.test(pathname)) tags.push("community-leaderboard");
  else if (/\/quests/.test(pathname)) tags.push("community-quests");
  else if (/\/search/.test(pathname)) tags.push("community-search");
  else tags.push("community-feed");
  return tags;
}
// Root "/" is never shared: one Worker serves the personal
// homepage and the community feed at the same path on different
// hostnames, and Workers Cache does not split variants by Host
// (Fase 1B live: the root variant flipped between hosts).
const NEVER_SHARED = /(^\/$|\/(join|sign-in|checkout|profile|notifications|manage|confirm-setting|unsubscribe)(\/|$))/;
// Kontrak B: only AUTH cookies may split shared vs private. An
// irrelevant cookie (theme/analytics/intent) must not force a
// private render, and a request carrying an auth cookie is private
// even when the session behind it no longer resolves (expired /
// revoked / flag dark) -- it must never be stored as the anonymous
// variant nor served one. Names: Better Auth cookiePrefix
// "better-auth" (session_token + cookie-cache session_data /
// account_data, each also in __Secure- form on https) and the
// EmDash/Astro staff session cookie.
export const AUTH_COOKIE_NAMES = [
  "better-auth.session_token", "__Secure-better-auth.session_token",
  "better-auth.session_data", "__Secure-better-auth.session_data",
  "better-auth.account_data", "__Secure-better-auth.account_data",
  "astro-session",
] as const;
export function hasAuthCookie(cookieHeader: string | null | undefined): boolean {
  if (!cookieHeader) return false;
  return cookieHeader.split(";").some((part) => {
    const name = part.split("=")[0]?.trim();
    return !!name && (AUTH_COOKIE_NAMES as readonly string[]).includes(name);
  });
}
/** The one cache-variant answer for a request: "member" (private,
 *  never shared) iff signed in or carrying an auth cookie. */
export function cacheVariantFor(input: {
  loggedIn: boolean; cookieHeader?: string | null;
}): "member" | "anon" {
  return input.loggedIn || hasAuthCookie(input.cookieHeader) ? "member" : "anon";
}
export function cacheHeadersFor(input: {
  visibility: string; loggedIn: boolean; pathname: string;
  searchParams?: URLSearchParams; setCookie?: boolean;
  cookieHeader?: string | null;
}): Record<string, string> {
  const personalized = !!input.searchParams
    && PRIVATE_QUERY_PARAMS.some((k) => input.searchParams!.has(k));
  const shared = input.visibility !== "private"
    && cacheVariantFor(input) === "anon"
    && !personalized && !input.setCookie && !NEVER_SHARED.test(input.pathname)
    // Community hostname root rewrites to COMMUNITY_PATH before
    // middleware: that exact path is the same shared-root hazard.
    && input.pathname !== COMMUNITY_PATH
    && input.pathname !== `${COMMUNITY_PATH}/`;
  if (!shared) return { "Cache-Control": "private, no-store" };
  const cc = cacheControlFor(input.visibility, input.loggedIn);
  return {
    "Cache-Control": cc,
    "CDN-Cache-Control": cc,
    "Cache-Tag": cacheTagsForPath(input.pathname).join(","),
  };
}
// Discovery files (robots/sitemap/llms) must flip fast on a visibility
// switch and must never serve stale: short s-maxage, no SWR.
export const DISCOVERY_CACHE_CONTROL = "public, max-age=0, s-maxage=60";
// AI answer/generative engine crawlers (AEO/GEO). Explicit groups so
// public content is discoverable by them; private disallows community
// for every agent, AI included. robots.txt is advisory, not access
// control — the origin gate is the enforcement.
export const AI_CRAWLERS = [
  "GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-User",
  "PerplexityBot", "Perplexity-User", "Google-Extended", "CCBot",
  "Applebot-Extended", "Meta-ExternalAgent", "Bytespider",
];
export function robotsTxt(origin: string, visibility: string): string {
  // Batch P: staging/preview hosts disallow everything and offer
  // no sitemap — indexability is a code decision, not a dashboard
  // toggle. Callers pass visibility "private" when the community
  // read fails (fail-closed, same as sitemap/llms omitting it).
  let hostname = "";
  try { hostname = new URL(origin).hostname; } catch { hostname = ""; }
  if (!isIndexableHost(hostname)) {
    return [
      ...["*", ...AI_CRAWLERS].flatMap((agent) => [
        `User-agent: ${agent}`, "Disallow: /", "",
      ]),
    ].join("\n");
  }
  if (hostname === COMMUNITY_PRODUCTION_HOSTNAME) {
    // Community production hostname: short paths, own sitemap.
    const communityBlock = (agent: string) => [
      `User-agent: ${agent}`,
      ...(robotsFor(visibility, true) ? ["Disallow: /"] : ["Allow: /"]),
      "Disallow: /_emdash/",
      "Disallow: /api/",
      "Disallow: /pay/",
      "Disallow: /sign-in",
      "Disallow: /join",
      "Disallow: /manage",
      "Disallow: /checkout",
      "",
    ];
    return [
      ...communityBlock("*"),
      ...AI_CRAWLERS.flatMap(communityBlock),
      `Sitemap: https://${COMMUNITY_PRODUCTION_HOSTNAME}/sitemap.xml`,
      "",
    ].join("\n");
  }
  const block = (agent: string) => [
    `User-agent: ${agent}`,
    ...(visibility === "private" ? ["Disallow: /community/"] : ["Allow: /"]),
    "Disallow: /_emdash/",
    "Disallow: /api/",
    "Disallow: /pay/",
    "Disallow: /community/*/sign-in",
    "Disallow: /community/*/join",
    "Disallow: /community/*/manage",
    "Disallow: /community/*/checkout",
    "",
  ];
  return [
    ...block("*"),
    ...AI_CRAWLERS.flatMap(block),
    `Sitemap: ${canonicalOrigin()}/sitemap.xml`,
    "",
  ].join("\n");
}
// llms.txt (llmstxt.org): a map for AI answer engines. Dynamic and
// visibility-aware — private community contributes nothing at all.
export function llmsTxt(
  origin: string,
  community: { name: string; description: string; visibility: string; path: string } | null,
  posts: { title: string; url: string }[] = [],
  courses: { title: string; url: string }[] = [],
): string {
  const lines = [
    `# ${siteConfig.siteName}`,
    "",
    `> ${siteConfig.tagline.en}`,
    "",
    "## Site",
    "",
    `- [Home](${origin}/)`,
    `- [Blog](${origin}/posts)`,
    `- [Terms](${origin}/terms)`,
    `- [Privacy](${origin}/privacy)`,
    "",
  ];
  if (community && community.visibility !== "private") {
    lines.push(
      `## Community: ${community.name}`,
      "",
      `> ${cleanText(community.description, 300)}`,
      "",
      `- [Community feed](${origin}${community.path}): public member discussions`,
      `- [Classroom](${origin}${community.path}/classroom): courses, free previews where offered`,
      `- [Calendar](${origin}${community.path}/calendar): upcoming events`,
      `- [Quests](${origin}${community.path}/quests): practice quests with mentor review`,
      `- [Leaderboard](${origin}${community.path}/leaderboard): member rankings`,
      `- [About ${community.name}](${origin}${community.path}/about): membership, reviews, joining`,
      `- [Plans](${origin}${community.path}/plans): membership plans and prices`,
      "",
    );
    if (courses.length > 0) {
      lines.push("## Courses", "");
      for (const c of courses.slice(0, 50)) lines.push(`- [${cleanText(c.title, 120)}](${c.url})`);
      lines.push("");
    }
    if (posts.length > 0) {
      lines.push("## Recent community discussions", "");
      for (const p of posts.slice(0, 20)) lines.push(`- [${cleanText(p.title, 120)}](${p.url})`);
      lines.push("");
    }
  }
  return lines.join("\n");
}
