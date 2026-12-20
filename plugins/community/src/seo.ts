import { siteConfig } from "../../../site.config";

// Slice 8: visibility-driven SEO decisions, pure + tested.
// Visibility switch timing: origin checks visibility on every request
// (immediate), but shared caches may serve the previous public copy
// until s-maxage expires. Windows below bound that delay: pages <=30s
// (+60s stale-while-revalidate), discovery files <=60s with NO stale
// serving, media <=300s. Search/AI indexes update on their own crawl
// schedule — no header can force that.
export function robotsFor(visibility: string, indexable: boolean): string | undefined {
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
export function cleanText(s: string, max = 500): string {
  return s.replace(/\s+/g, " ").trim().slice(0, max);
}
export function communityJsonLd(o: {
  name: string; description: string; url: string; image?: string | null; logo?: string | null;
  memberCount: number;
  rating?: { average: number; count: number } | null;
  reviews?: { author: string; rating: number; body: string; datePublished: string }[];
}) {
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: o.name,
    description: cleanText(o.description, 300),
    url: o.url,
    mainEntityOfPage: o.url,
    ...(o.image ? { image: o.image } : {}),
    ...((o.logo || o.image) ? { logo: o.logo || o.image } : {}),
    interactionStatistic: {
      "@type": "InteractionCounter",
      interactionType: "https://schema.org/JoinAction",
      userInteractionCount: o.memberCount,
    },
    potentialAction: { "@type": "JoinAction", target: `${o.url.replace(/\/about$/, "")}/join` },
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
    name: o.name, description: cleanText(o.description, 300), url: o.url,
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: o.posts.length,
      itemListElement: o.posts.map((p, i) => ({
        "@type": "ListItem", position: i + 1, name: p.title, url: p.url,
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
      "@type": "ListItem", position: i + 1, name: item.name, item: item.url,
    })),
  };
}
export function itemListJsonLd(o: {
  name: string; url: string; items: { name: string; url: string }[];
}) {
  return {
    "@context": "https://schema.org", "@type": "ItemList",
    name: o.name, url: o.url, numberOfItems: o.items.length,
    itemListElement: o.items.map((item, i) => ({
      "@type": "ListItem", position: i + 1, name: item.name, url: item.url,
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
    name: o.name, description: cleanText(o.description, 300), url: o.url,
    provider: { "@type": "Organization", name: o.providerName, url: o.providerUrl },
    ...(o.image ? { image: o.image } : {}),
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
const NEVER_SHARED = /\/(join|sign-in|checkout|profile|notifications|manage|confirm-setting|unsubscribe)(\/|$)/;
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
    && !personalized && !input.setCookie && !NEVER_SHARED.test(input.pathname);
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
    `Sitemap: ${origin}/sitemap.xml`,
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
      `- [Quests](${origin}${community.path}/quests): practice quests with mentor review`,
      `- [Calendar](${origin}${community.path}/calendar): upcoming events`,
      `- [Plans](${origin}${community.path}/plans): membership plans and prices`,
      `- [About ${community.name}](${origin}${community.path}/about): membership, reviews, joining`,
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
