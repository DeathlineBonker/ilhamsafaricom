import type { APIRoute } from "astro";
import { COMMUNITY_PATH, COMMUNITY_SLUG } from "../../plugins/community/src/constants";
import { getCommunityBySlug } from "../../plugins/community/src/store";
import { listPosts } from "../../plugins/community/src/feed";
import { DISCOVERY_CACHE_CONTROL } from "../../plugins/community/src/seo";
export const prerender = false;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const day = (iso?: string | null) => (iso ? iso.slice(0, 10) : null);
export const GET: APIRoute = async ({ url }) => {
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  const urls: { loc: string; lastmod?: string | null }[] = [
    { loc: `${url.origin}/` },
    { loc: `${url.origin}/posts` },
    { loc: `${url.origin}/terms` },
    { loc: `${url.origin}/privacy` },
  ];
  if (community && community.visibility !== "private") {
    urls.push(
      { loc: `${url.origin}${COMMUNITY_PATH}` },
      { loc: `${url.origin}${COMMUNITY_PATH}/about` },
    );
    // All published posts, paged (cap 50 pages = 5,000 URLs per sitemap).
    for (let page = 1; page <= 50; page++) {
      const { posts, total } = await listPosts(null, page, 100).catch(
        () => ({ posts: [] as { id: string; slug?: string | null; created_at: string; edited_at: string | null }[], total: 0 }),
      );
      for (const p of posts) {
        urls.push({
          loc: `${url.origin}${COMMUNITY_PATH}/feed/${p.slug ?? p.id}`,
          lastmod: day(p.edited_at ?? p.created_at),
        });
      }
      if (page * 100 >= total || posts.length === 0) break;
    }
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`;
  return new Response(xml, { headers: { "Content-Type": "application/xml", "Cache-Control": DISCOVERY_CACHE_CONTROL } });
};
