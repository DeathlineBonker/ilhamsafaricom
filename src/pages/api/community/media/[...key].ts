// Serves community media from R2 MEDIA: four access classes
// (brand always public; member follows community visibility; gated
// follows the referencing content's gate; unreferenced is
// uploader/staff only with no-store cache — model.ts decides per
// object), Range/206/416/HEAD so video+audio seek, ETag/304
// revalidation, Content-Type sniffed from magic bytes (never stored
// client metadata). Authorization runs BEFORE any range is
// processed; denial is 404, never 403. CSP sandbox on every response
// (a navigated legacy SVG cannot run script here).
import type { APIRoute } from "astro";
import { viewerUser } from "../../../../lib/identity";
import { COMMUNITY_SLUG } from "../../../../../plugins/community/src/constants";
import { canRoleNumber } from "../../../../../plugins/community/src/capability";
import {
  mediaHeaders, parseRange, serveContentType,
  type MediaAccessClass,
} from "../../../../../plugins/community/src/media/registry";
import { mediaAccessForKey } from "../../../../../plugins/community/src/media/model";
import { getCommunityBySlug, getDb } from "../../../../../plugins/community/src/store";
import { gateContext } from "../../../../../plugins/community/src/tiers";
import {
  effectiveGate, gateForResource, gateTierRank, postGate, resolveEffectiveGate,
} from "../../../../../plugins/community/src/rules";

export const prerender = false;

interface R2ObjectLike {
  body: ReadableStream; size: number; etag?: string;
  httpMetadata?: { contentType?: string; contentDisposition?: string };
  arrayBuffer?: () => Promise<ArrayBuffer>;
}
interface R2Like {
  head(k: string): Promise<Omit<R2ObjectLike, "body"> | null>;
  get(k: string, o?: unknown): Promise<R2ObjectLike | null>;
}
const notFound = () => new Response("Not found", { status: 404 });

async function serve(
  media: R2Like | undefined, key: string,
  access: { accessClass: MediaAccessClass; cachePublic: boolean; noStore?: boolean },
  request: Request, headOnly: boolean,
): Promise<Response> {
  const meta = await media?.head(key).catch(() => null);
  if (!meta) return notFound();
  // Sniff the first bytes for Content-Type: stored metadata came
  // from the uploading client and is not trusted for the type
  // (disposition/filename still come from storage). One small
  // ranged read; public files are immutable-cached + ETag-revalidated
  // so this is not paid on every view.
  let head = new Uint8Array(0);
  if (meta.size > 0) {
    const probe = await media?.get(key, {
      range: { offset: 0, length: Math.min(512, meta.size) },
    }).catch(() => null);
    if (probe?.arrayBuffer)
      head = new Uint8Array(await probe.arrayBuffer().catch(() => new ArrayBuffer(0)));
    else if (probe?.body)
      head = new Uint8Array(await new Response(probe.body).arrayBuffer()
        .catch(() => new ArrayBuffer(0)));
  }
  const etag = meta.etag
    ? `"${String(meta.etag).replace(/"/g, "")}"`
    : `"${key}-${meta.size}"`;
  const headers = mediaHeaders(
    serveContentType(head, key), !access.cachePublic,
    meta.httpMetadata?.contentDisposition,
    { accessClass: access.accessClass, etag, noStore: access.noStore });
  // Conditional revalidation (after authorization above): a matching
  // validator answers 304 with no body. Range requests skip it —
  // the client asked for specific bytes, not freshness.
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && !request.headers.get("range")) {
    const candidates = ifNoneMatch.split(",").map((v) => v.trim().replace(/^W\//, ""));
    if (candidates.includes("*") || candidates.includes(etag))
      return new Response(null, { status: 304, headers });
  }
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
  if (!key.startsWith("community/") || key.includes("..") || key.includes("\\"))
    return notFound();
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const media = env.MEDIA as R2Like | undefined;
  // Legacy payment-proof prefix: owner/staff only, never public.
  // Unchanged by the access classes; private cache, no shared copy.
  if (key.startsWith("community/private/")) {
    const user = viewerUser(locals);
    if (!user) return notFound();
    if (!canRoleNumber(user.role, "payment.markPaid")) {
      const db = await getDb();
      const row = await db.prepare("SELECT user_id FROM community_uploads WHERE key = ?")
        .bind(key).first<{ user_id: string }>().catch(() => null);
      if (!row || row.user_id !== user.id) return notFound();
    }
    return serve(media, key,
      { accessClass: "gated", cachePublic: false }, request, headOnly);
  }
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  if (!community) return notFound(); // fail closed
  const user = viewerUser(locals);
  // Per-object decision: brand public even in a private community,
  // gated only for viewers passing the referencing content's gate,
  // member class otherwise. Any lookup failure denies (fail closed).
  const decision = await mediaAccessForKey(key, community,
    user ? { id: user.id, role: user.role } : null,
    { getDb, gateContext, canRoleNumber, effectiveGate, gateForResource,
      postGate, resolveEffectiveGate, gateTierRank }).catch(() => null);
  if (!decision?.allowed) return notFound();
  return serve(media, key, decision, request, headOnly);
};

export const GET = handle(false);
export const HEAD = handle(true);
