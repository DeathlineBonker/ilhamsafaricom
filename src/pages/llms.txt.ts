// Dynamic llms.txt for AI answer/generative engines. The
// community section doors to its own hostname.
import type { APIRoute } from "astro";
import { DISCOVERY_CACHE_CONTROL, llmsTxt } from "../lib/seo";
import { communityUrlForWebsiteHostname, siteConfig } from "../../site.config";
export const prerender = false;
export const GET: APIRoute = async ({ url }) => {
  const door = communityUrlForWebsiteHostname(url.hostname)
    ?? `https://${siteConfig.community.productionHostname}/`;
  const communityBase = door.replace(/\/$/, "");
  return new Response(llmsTxt(url.origin, communityBase), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": DISCOVERY_CACHE_CONTROL },
  });
};
