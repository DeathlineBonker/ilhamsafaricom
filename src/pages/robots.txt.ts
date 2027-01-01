import type { APIRoute } from "astro";
import { DISCOVERY_CACHE_CONTROL, robotsTxt } from "../lib/seo";
export const prerender = false;
export const GET: APIRoute = async ({ url }) => {
  return new Response(robotsTxt(url.origin), {
    headers: { "Content-Type": "text/plain", "Cache-Control": DISCOVERY_CACHE_CONTROL },
  });
};
