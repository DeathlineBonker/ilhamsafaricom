import type { APIRoute } from "astro";
import { getEmDashCollection } from "emdash";
import { DISCOVERY_CACHE_CONTROL } from "../lib/seo";
import { escapeHtml } from "../lib/format";
import { entrySlug } from "../utils/locale";
import { communityUrlForWebsiteHostname, siteConfig } from "../../site.config";
export const prerender = false;
const day = (iso?: string | Date | null) =>
  iso ? (iso instanceof Date ? iso.toISOString() : iso).slice(0, 10) : null;
// Indexable community surfaces on the community hostname.
const COMMUNITY_PATHS = ["", "/classroom", "/calendar", "/quests",
  "/leaderboard", "/about", "/plans"];
export const GET: APIRoute = async ({ url }) => {
  const door = communityUrlForWebsiteHostname(url.hostname)
    ?? `https://${siteConfig.community.productionHostname}/`;
  const communityBase = door.replace(/\/$/, "");
  const urls: { loc: string; lastmod?: string | null }[] = [
    { loc: `${url.origin}/` },
    { loc: `${url.origin}/posts` },
    { loc: `${url.origin}/terms` },
    { loc: `${url.origin}/privacy` },
  ];
  // Blog articles (published only — getEmDashCollection's default).
  // Paged by cursor, capped at 50 pages = 5,000 URLs; fail-open so a
  // content hiccup never takes the whole sitemap down.
  try {
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const { entries, nextCursor } = await getEmDashCollection("posts", {
        orderBy: { published_at: "desc" },
        limit: 100,
        cursor,
      });
      for (const post of entries) {
        urls.push({
          loc: `${url.origin}/posts/${entrySlug(post)}`,
          lastmod: day(post.data.publishedAt),
        });
      }
      if (!nextCursor || entries.length === 0) break;
      cursor = nextCursor;
    }
  } catch {}
  for (const path of COMMUNITY_PATHS) {
    urls.push({ loc: `${communityBase}${path}` });
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${escapeHtml(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`;
  return new Response(xml, { headers: { "Content-Type": "application/xml", "Cache-Control": DISCOVERY_CACHE_CONTROL } });
};
