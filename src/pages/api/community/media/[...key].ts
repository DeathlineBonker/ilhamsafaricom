// Serves community media from R2 MEDIA (media R3): Range/206/416/
// HEAD so video+audio seek, public UUID files immutable, private
// gated BEFORE any range is processed and never shared-cached.
// CSP sandbox on every response (staff SVG cannot run script here).
import type { APIRoute } from "astro";
import { viewerUser } from "../../../../lib/identity";
import { COMMUNITY_SLUG } from "../../../../../plugins/community/src/constants";
import { canRoleNumber } from "../../../../../plugins/community/src/capability";
import {
  mediaAccessAllowed, mediaHeaders, parseRange,
} from "../../../../../plugins/community/src/media/registry";
import { getCommunityBySlug, membershipStatus } from "../../../../../plugins/community/src/store";

export const prerender = false;

interface R2ObjectLike {
  body: ReadableStream; size: number;
  httpMetadata?: { contentType?: string; contentDisposition?: string };
}
interface R2Like {
  head(k: string): Promise<Omit<R2ObjectLike, "body"> | null>;
  get(k: string, o?: unknown): Promise<R2ObjectLike | null>;
}
const notFound = () => new Response("Not found", { status: 404 });

async function serve(
  media: R2Like | undefined, key: string, isPrivate: boolean,
  request: Request, headOnly: boolean,
): Promise<Response> {
  const meta = await media?.head(key).catch(() => null);
  if (!meta) return notFound();
  const headers = mediaHeaders(
    meta.httpMetadata?.contentType ?? "application/octet-stream",
    isPrivate, meta.httpMetadata?.contentDisposition);
  const range = parseRange(request.headers.get("range"), meta.size);
  if (range === "invalid")
    return new Response(null, {
      status: 416,
      headers: { ...headers, "Content-Range": `bytes */${meta.size}` },
    });
  if (headOnly)
    return new Response(null, {
      headers: { ...headers, "Content-Length": String(meta.size) },
    });
  const object = range
    ? await media?.get(key, { range: { offset: range.start, length: range.end - range.start + 1 } })
    : await media?.get(key);
  if (!object) return notFound();
  return new Response(object.body, {
    status: range ? 206 : 200,
    headers: {
      ...headers,
      "Content-Length": String(range ? range.end - range.start + 1 : meta.size),
      ...(range
        ? { "Content-Range": `bytes ${range.start}-${range.end}/${meta.size}` } : {}),
    },
  });
}

const handle = (headOnly: boolean): APIRoute => async ({ params, locals, request }) => {
  const key = params.key ?? "";
  if (!key.startsWith("community/") || key.includes("..")) return notFound();
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const media = env.MEDIA as R2Like | undefined;
  // Legacy payment-proof prefix: owner/staff only, never public.
  if (key.startsWith("community/private/")) {
    const user = viewerUser(locals);
    if (!user) return notFound();
    if (!canRoleNumber(user.role, "payment.markPaid")) {
      const { getDb } = await import("../../../../../plugins/community/src/store");
      const db = await getDb();
      const row = await db.prepare("SELECT user_id FROM community_uploads WHERE key = ?")
        .bind(key).first<{ user_id: string }>().catch(() => null);
      if (!row || row.user_id !== user.id) return notFound();
    }
    return serve(media, key, true, request, headOnly);
  }
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  if (!community) return notFound(); // fail closed
  const isPrivate = community.visibility === "private";
  if (isPrivate) {
    const user = viewerUser(locals);
    const status = user ? await membershipStatus(community.id, user.id).catch(() => null) : null;
    if (!mediaAccessAllowed(community.visibility, status, user?.role ?? 0))
      return notFound();
  }
  return serve(media, key, isPrivate, request, headOnly);
};

export const GET = handle(false);
export const HEAD = handle(true);
