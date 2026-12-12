// Dynamic llms.txt for AI answer/generative engines. Visibility-aware:
// a private community contributes nothing (no name, no posts).
import type { APIRoute } from "astro";
import { COMMUNITY_PATH, COMMUNITY_SLUG } from "../../plugins/community/src/constants";
import { getCommunityBySlug } from "../../plugins/community/src/store";
import { listPosts } from "../../plugins/community/src/feed";
import { DISCOVERY_CACHE_CONTROL, llmsTxt } from "../../plugins/community/src/seo";
export const prerender = false;
export const GET: APIRoute = async ({ url }) => {
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  const isPublic = community && community.visibility !== "private";
  const posts = isPublic
    ? (await listPosts(null, 1, 20).catch(() => ({ posts: [] as { id: string; slug?: string | null; title: string }[] })))
        .posts.map((p) => ({ title: p.title, url: `${url.origin}${COMMUNITY_PATH}/feed/${p.slug ?? p.id}` }))
    : [];
  return new Response(
    llmsTxt(url.origin, community ? { ...community, path: COMMUNITY_PATH } : null, posts),
    { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": DISCOVERY_CACHE_CONTROL } },
  );
};
