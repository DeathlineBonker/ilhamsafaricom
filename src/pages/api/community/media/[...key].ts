// Serves community images from the R2 MEDIA bucket.
// P1-11: every response carries CSP `sandbox` so a staff SVG navigated
// to directly cannot run script on this origin (stored XSS); private-
// community media additionally requires an active membership (or staff)
// and is never shared-cached, so leaving/being banned revokes access.
// Public-community media stays world-readable by unguessable URL.
import type { APIRoute } from "astro";
import { viewerUser } from "../../../../lib/identity";
import { COMMUNITY_SLUG, isStaffRole } from "../../../../../plugins/community/src/constants";
import { mediaAccessAllowed, mediaHeaders } from "../../../../../plugins/community/src/rules";
import { getCommunityBySlug, membershipStatus } from "../../../../../plugins/community/src/store";

export const prerender = false;

export const GET: APIRoute = async ({ params, locals }) => {
  const key = params.key ?? "";
  if (!key.startsWith("community/") || key.includes("..")) {
    return new Response("Not found", { status: 404 });
  }
  // Private prefix (LEGACY payment proof, written before the cashier
  // service took proof over): read-only transition so old proof links
  // keep working for uploader/staff; new proof is payment-owned and
  // never lands here. Never world-readable, never shared-cached.
  if (key.startsWith("community/private/")) {
    const user = viewerUser(locals);
    if (!user) return new Response("Not found", { status: 404 });
    if (!isStaffRole(user.role)) {
      const { getDb } = await import("../../../../../plugins/community/src/store");
      const db = await getDb();
      const row = await db.prepare("SELECT user_id FROM community_uploads WHERE key = ?")
        .bind(key).first<{ user_id: string }>().catch(() => null);
      if (!row || row.user_id !== user.id) return new Response("Not found", { status: 404 });
    }
    const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
    const media = env.MEDIA as
      | { get: (k: string) => Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null> }
      | undefined;
    const object = await media?.get(key);
    if (!object) return new Response("Not found", { status: 404 });
    return new Response(object.body, {
      headers: mediaHeaders(object.httpMetadata?.contentType ?? "application/octet-stream", true),
    });
  }
  const community = await getCommunityBySlug(COMMUNITY_SLUG).catch(() => null);
  if (!community) return new Response("Not found", { status: 404 }); // fail closed
  const isPrivate = community.visibility === "private";
  if (isPrivate) {
    const user = viewerUser(locals);
    const status = user ? await membershipStatus(community.id, user.id).catch(() => null) : null;
    if (!mediaAccessAllowed(community.visibility, status, user?.role ?? 0))
      return new Response("Not found", { status: 404 });
  }
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const media = env.MEDIA as
    | { get: (k: string) => Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null> }
    | undefined;
  const object = await media?.get(key);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(object.body, {
    headers: mediaHeaders(object.httpMetadata?.contentType ?? "application/octet-stream", isPrivate),
  });
};
