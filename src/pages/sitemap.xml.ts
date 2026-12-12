import type { APIRoute } from "astro";
import { COMMUNITY_PATH, COMMUNITY_SLUG } from "../../plugins/community/src/constants";
import { getCommunityBySlug } from "../../plugins/community/src/store";
import { listPosts } from "../../plugins/community/src/feed";
export const prerender = false;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
export const GET: APIRoute = async ({ url }) => {
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  const urls = [`${url.origin}/`, `${url.origin}/posts`];
  if (community && community.visibility !== "private") {
    urls.push(`${url.origin}${COMMUNITY_PATH}`, `${url.origin}${COMMUNITY_PATH}/about`);
    // All published posts, paged (cap 50 pages = 5,000 URLs per sitemap).
    for (let page = 1; page <= 50; page++) {
      const { posts, total } = await listPosts(null, page, 100).catch(() => ({ posts: [] as { id: string }[], total: 0 }));
      for (const p of posts) urls.push(`${url.origin}${COMMUNITY_PATH}/feed/${p.id}`);
      if (page * 100 >= total || posts.length === 0) break;
    }
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${esc(u)}</loc></url>`).join("\n")}\n</urlset>\n`;
  return new Response(xml, { headers: { "Content-Type": "application/xml", "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=3600" } });
};
