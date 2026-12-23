import type { APIRoute } from "astro";
import { COMMUNITY_SLUG } from "../../plugins/community/src/constants";
import { getCommunityBySlug } from "../../plugins/community/src/store";
import { DISCOVERY_CACHE_CONTROL, robotsTxt } from "../../plugins/community/src/seo";
export const prerender = false;
export const GET: APIRoute = async ({ url }) => {
  // Fail-closed (Batch P): a failed community read disallows the
  // community like sitemap/llms omit it — never fail-open public.
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  return new Response(robotsTxt(url.origin, community?.visibility ?? "private"), {
    headers: { "Content-Type": "text/plain", "Cache-Control": DISCOVERY_CACHE_CONTROL },
  });
};
