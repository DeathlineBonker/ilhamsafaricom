// Dynamic llms.txt for AI answer/generative engines. Visibility-aware:
// a private community contributes nothing (no name, no courses).
import type { APIRoute } from "astro";
import { COMMUNITY_PATH, COMMUNITY_SLUG } from "../../plugins/community/src/constants";
import { getCommunityBySlug } from "../../plugins/community/src/store";
import { listCourses } from "../../plugins/community/src/classroom";
import { DISCOVERY_CACHE_CONTROL, llmsTxt } from "../../plugins/community/src/seo";
import { isPrivateCommunity } from "../../plugins/community/src/rules";
import { communityUrlForWebsiteHostname } from "../../site.config";
export const prerender = false;
export const GET: APIRoute = async ({ url }) => {
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  const door = communityUrlForWebsiteHostname(url.hostname);
  const communityBase = door ? door.replace(/\/$/, "") : `${url.origin}${COMMUNITY_PATH}`;
  const isPublic = community && !isPrivateCommunity(community);
  // Published courses only. Post /feed/<slug> URLs are redirect
  // stubs (no post page), so no discussion links are listed.
  const courses = isPublic
    ? (await listCourses(null).catch(() => []))
        .map((c) => ({ title: c.title, url: `${communityBase}/classroom/${c.id}` }))
    : [];
  return new Response(
    llmsTxt(url.origin, community ? { ...community, path: COMMUNITY_PATH } : null, [], courses).replaceAll(`${url.origin}${COMMUNITY_PATH}`, communityBase),
    { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": DISCOVERY_CACHE_CONTROL } },
  );
};
