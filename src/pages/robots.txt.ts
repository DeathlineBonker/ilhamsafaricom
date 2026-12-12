import type { APIRoute } from "astro";
import { COMMUNITY_SLUG } from "../../plugins/community/src/constants";
import { getCommunityBySlug } from "../../plugins/community/src/store";
import { DISCOVERY_CACHE_CONTROL, robotsTxt } from "../../plugins/community/src/seo";
export const prerender = false;
export const GET: APIRoute = async ({ url }) => {
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  return new Response(robotsTxt(url.origin, community?.visibility ?? "public"), {
    headers: { "Content-Type": "text/plain", "Cache-Control": DISCOVERY_CACHE_CONTROL },
  });
};
