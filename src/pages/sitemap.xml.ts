import type { APIRoute } from "astro";
import { getEmDashCollection } from "emdash";
import { COMMUNITY_PATH, COMMUNITY_SLUG } from "../../plugins/community/src/constants";
import { getCommunityBySlug } from "../../plugins/community/src/store";
import { listCourses } from "../../plugins/community/src/classroom";
import { DISCOVERY_CACHE_CONTROL, indexableCommunityPaths } from "../../plugins/community/src/seo";
import { escapeHtml } from "../lib/format";
import { entrySlug } from "../utils/locale";
import { isPrivateCommunity } from "../../plugins/community/src/rules";
import { communityUrlForWebsiteHostname } from "../../site.config";
export const prerender = false;
const day = (iso?: string | Date | null) =>
  iso ? (iso instanceof Date ? iso.toISOString() : iso).slice(0, 10) : null;
export const GET: APIRoute = async ({ url }) => {
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  const door = communityUrlForWebsiteHostname(url.hostname);
  const communityBase = door ? door.replace(/\/$/, "") : `${url.origin}${COMMUNITY_PATH}`;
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
  if (community && !isPrivateCommunity(community)) {
    // Indexable community surfaces only (seo.ts owns the list).
    // Post /feed/<slug> URLs are redirect stubs (no post page), so
    // they never belong in the sitemap.
    for (const path of indexableCommunityPaths("")) {
      urls.push({ loc: `${communityBase}${path}` });
    }
    // Published courses; a private community contributes nothing.
    const courses = await listCourses(null).catch(() => []);
    for (const course of courses) {
      urls.push({ loc: `${communityBase}/classroom/${course.id}` });
    }
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${escapeHtml(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`;
  return new Response(xml, { headers: { "Content-Type": "application/xml", "Cache-Control": DISCOVERY_CACHE_CONTROL } });
};
