// SEO/discovery owner for the personal website (extracted from
// plugins/community/src/seo.ts in Fase 4 repo split; community
// surfaces live in the nulis-in repo now). Canonical identity is
// the production domain from site.config, never the request host:
// staging/preview/www renders canonicalize to production, and only
// the production host (apex or www) is indexable.
import { siteConfig } from "../../site.config";
import { absoluteBrandUrl } from "./brand";

export const canonicalOrigin = (): string => `https://${siteConfig.domain}`;
export function isIndexableHost(hostname: string | null | undefined): boolean {
  const host = (hostname ?? "").toLowerCase();
  return host === siteConfig.domain || host === `www.${siteConfig.domain}`;
}
export function fullTitleFor(o: {
  title?: string | null; websiteSiteName: string; separator: string;
}): string {
  if (!o.title) return o.websiteSiteName;
  return o.title.includes(o.websiteSiteName)
    ? o.title : `${o.title} ${o.separator} ${o.websiteSiteName}`;
}
export function metaDescriptionFor(o: {
  description?: string | null; fallback?: string | null;
}): string | null {
  return (o.description?.trim() ? o.description : null) ?? o.fallback ?? null;
}
export function canonicalUrl(pathname: string): string {
  return `${canonicalOrigin()}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
}
export function canonicalUrlFor(pathname: string): string {
  return canonicalUrl(pathname);
}
/** OG/JSON-LD absolutizing is the one brand door
 *  (absoluteBrandUrl in src/lib/brand.ts): scrapers cannot use
 *  relative URLs, so every image/logo/url field leaves as
 *  absolute https or is omitted. Own-domain hosts (staging/www)
 *  resolve to the canonical production origin; genuinely
 *  external URLs keep their host. */
export function absoluteSeoUrl(
  value: string | null | undefined, origin?: string | null,
): string {
  let base = canonicalOrigin();
  if (origin) {
    try {
      const host = new URL(origin).hostname;
      if (host !== siteConfig.domain
        && !host.endsWith(`.${siteConfig.domain}`)) base = origin;
    } catch { /* keep canonical */ }
  }
  const absolute = absoluteBrandUrl(value, base);
  if (!absolute) return absolute;
  try {
    const url = new URL(absolute);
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
/** JSON-LD is inlined with set:html: escape HTML-significant
 *  chars as JSON unicode escapes so member-controlled text can
 *  never break out of the script element. */
export function serializeJsonLd(jsonLd: Record<string, unknown>): string {
  return JSON.stringify(jsonLd)
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

// OG/icon package 2026-12-27 (Henry): versioned brand assets in
// public/brand. Preview is always a banner, never an icon/logo.
export const OG_WEBSITE_IMAGE = "/brand/og-website-2026-12-27-1200x630.jpg";
export const WEBSITE_ICON = "/brand/is-icon-2026-12-27-favicon-32.png";
export const WEBSITE_APPLE_ICON = "/brand/is-icon-2026-12-27-apple-touch-180.png";
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export function previewImageFor(o: { image?: string | null }): string {
  if (o.image?.trim()) return o.image;
  return OG_WEBSITE_IMAGE;
}
export function isKnownOgBanner(
  image: string | null | undefined,
): boolean {
  if (!image?.trim()) return false;
  let pathname: string;
  try {
    pathname = new URL(image, canonicalOrigin()).pathname;
  } catch { return false; }
  return pathname === OG_WEBSITE_IMAGE;
}
export function ogImageAltFor(o: {
  image?: string | null;
  imageAlt?: string | null;
  brandName: string;
}): string | null {
  if (o.imageAlt?.trim()) return o.imageAlt.trim();
  return isKnownOgBanner(o.image) ? o.brandName : null;
}
export function cleanText(s: string, max = 500): string {
  return s.replace(/\s+/g, " ").trim().slice(0, max);
}

// Discovery files (robots/sitemap/llms) flip fast and never serve
// stale: short s-maxage, no SWR.
export const DISCOVERY_CACHE_CONTROL = "public, max-age=0, s-maxage=60";
export const AI_CRAWLERS = [
  "GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-User",
  "PerplexityBot", "Perplexity-User", "Google-Extended", "CCBot",
  "Applebot-Extended", "Meta-ExternalAgent", "Bytespider",
];
export function robotsTxt(origin: string): string {
  let hostname = "";
  try { hostname = new URL(origin).hostname; } catch { hostname = ""; }
  if (!isIndexableHost(hostname)) {
    return [
      ...["*", ...AI_CRAWLERS].flatMap((agent) => [
        `User-agent: ${agent}`, "Disallow: /", "",
      ]),
    ].join("\n");
  }
  const block = (agent: string) => [
    `User-agent: ${agent}`,
    "Allow: /",
    "Disallow: /_emdash/",
    "Disallow: /api/",
    "",
  ];
  return [
    ...block("*"),
    ...AI_CRAWLERS.flatMap(block),
    `Sitemap: ${canonicalOrigin()}/sitemap.xml`,
    "",
  ].join("\n");
}
// llms.txt (llmstxt.org): a map for AI answer engines. The
// community section is a door to its own hostname (sdq.nulis.in /
// sdq-dev.nulis.in), never a local route.
export function llmsTxt(origin: string, communityBase: string): string {
  const name = siteConfig.community.name;
  return [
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
    `## Community: ${name}`,
    "",
    `> ${cleanText(siteConfig.community.description, 300)}`,
    "",
    `- [Community feed](${communityBase}): public member discussions`,
    `- [Classroom](${communityBase}/classroom): courses, free previews where offered`,
    `- [Calendar](${communityBase}/calendar): upcoming events`,
    `- [Quests](${communityBase}/quests): practice quests with mentor review`,
    `- [Leaderboard](${communityBase}/leaderboard): member rankings`,
    `- [About ${name}](${communityBase}/about): membership, reviews, joining`,
    `- [Plans](${communityBase}/plans): membership plans and prices`,
    "",
  ].join("\n");
}
