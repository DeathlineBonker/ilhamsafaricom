// One realtime search endpoint, two scopes (Henry, 2026-12-24).
// scope=site reads EmDash pages/posts only — public by
// construction, no path to community content. scope=community
// goes through the community search owner door with the same
// viewer/gate as the full search page. The full-page GET forms
// stay the no-JS / shareable-link surface; this endpoint only
// feeds the realtime panel.
import type { APIRoute } from "astro";
import { search } from "emdash";
import { COMMUNITY_SLUG } from "../../../plugins/community/src/constants";
import { communityPageContext } from "../../../plugins/community/src/page-context";
import {
  meaningfulSearchLength, searchCommunityPreview,
  type SearchPreviewGroup,
} from "../../../plugins/community/src/search";
import { apiFail, apiOk } from "../../lib/api";
import { viewerUser } from "../../lib/identity";
import {
  checkRateLimits, clientIp, getEnv, tooManyRequests,
} from "../../lib/ratelimit";
import { localizePath } from "../../utils/locale";

export const prerender = false;

const PREVIEW_LIMIT = 5;

function waitUntilFrom(locals: unknown): ((p: Promise<unknown>) => void) | undefined {
  const l = locals as {
    cfContext?: { waitUntil?: (p: Promise<unknown>) => void };
    runtime?: { ctx?: { waitUntil?: (p: Promise<unknown>) => void } };
  } | null;
  const ctx = l?.cfContext ?? l?.runtime?.ctx;
  return ctx?.waitUntil ? (p) => ctx.waitUntil!(p) : undefined;
}

/** EmDash snippets carry <mark> HTML; the panel renders text only. */
function snippetText(snippet: string | undefined): string {
  return (snippet ?? "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ").trim().slice(0, 180);
}

async function sitePreview(q: string, locale: string) {
  const page = await search(q, {
    collections: ["pages", "posts"], locale, limit: PREVIEW_LIMIT,
  });
  const id = locale === "id";
  const group: SearchPreviewGroup = {
    kind: "site",
    label: id ? "Situs" : "Site",
    // EmDash gives no exact total; a full page with more behind it
    // is a floor, never a fake exact count (same honesty as the
    // full search page's "20+").
    total: page.items.length + (page.nextCursor ? 1 : 0),
    items: page.items.map((r) => ({
      title: r.title ?? r.slug ?? r.id,
      excerpt: snippetText(r.snippet),
      href: r.url ?? (r.slug
        ? r.collection === "posts"
          ? localizePath(`/posts/${r.slug}`, r.locale)
          : localizePath(`/${r.slug}`, r.locale)
        : "#"),
      meta: r.collection === "posts" ? (id ? "Tulisan" : "Post")
        : (id ? "Halaman" : "Page"),
    })),
  };
  return { groups: [group], total: group.total };
}

export const GET: APIRoute = async ({ locals, request, url }) => {
  const scope = url.searchParams.get("scope");
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
  if (scope !== "site" && scope !== "community")
    return apiFail("Unknown search scope.", 400,
      { headers: { "Cache-Control": "private, no-store" } });
  // Below the realtime threshold the panel stays quiet: no search
  // runs and no rate-limit budget burns. Enter still reaches the
  // full results page for any query length.
  if (meaningfulSearchLength(q) < 2)
    return apiOk({ scope, q, groups: [], total: 0 }, 200,
      { "Cache-Control": "private, no-store" });

  const env = await getEnv().catch(() => null);
  const user = viewerUser(locals);
  const rl = await checkRateLimits(env, "search",
    { userId: user?.id, ip: clientIp(request) });
  if (!rl.success) return tooManyRequests(rl.retryAfter);

  if (scope === "site") {
    const locale = url.searchParams.get("locale") === "id" ? "id" : "en";
    const data = await sitePreview(q, locale);
    return apiOk({ scope, q, ...data }, 200,
      { "Cache-Control": "public, max-age=30" });
  }

  // Community scope: the exact page ritual (snapshot, bundle,
  // gate context, private-community redirect) the full search
  // page runs — the preview can never see more than the page.
  const pageCtx = await communityPageContext(locals, COMMUNITY_SLUG,
    { access: "public-redirect", cache: "private",
      headers: new Headers() });
  if (pageCtx.response || pageCtx.redirect)
    return apiFail("Search is not available for this account.", 403,
      { headers: { "Cache-Control": "private, no-store" } });
  const data = await searchCommunityPreview({
    q,
    viewer: {
      userId: pageCtx.user?.id, role: pageCtx.user?.role,
      isOwner: pageCtx.isOwner,
      isActiveMember: pageCtx.isActiveMember,
      tier: pageCtx.gateCtx.tier, level: pageCtx.gateCtx.level,
    },
    env, waitUntil: waitUntilFrom(locals),
  });
  return apiOk({ scope, q, ...data }, 200,
    { "Cache-Control": "private, no-store" });
};
