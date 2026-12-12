// Image upload: staff for classroom media; signed-in members for feed
// post images (no SVG for members, smaller cap).
// Files land in the site's R2 MEDIA bucket under community/ and are served
// by /api/community/media/<key>. Lesson content itself stays tier-gated;
// image URLs are unguessable UUIDs.
import type { APIRoute } from "astro";

const MAX_BYTES = 10 * 1024 * 1024;
const TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

export const POST: APIRoute = async ({ request, locals }) => {
  const user = (locals as { user?: { role?: number } }).user;
  if (!user) {
    return Response.json({ success: false, error: { message: "Sign in first" } }, { status: 401 });
  }
  const isStaff = (user.role ?? 0) >= 20;
  if (request.headers.get("X-EmDash-Request") !== "1") {
    return Response.json({ success: false, error: { message: "CSRF" } }, { status: 403 });
  }
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return Response.json({ success: false, error: { message: "No file" } }, { status: 400 });
  }
  const ext = TYPES[file.type];
  if (!isStaff && file.type === "image/svg+xml") {
    return Response.json({ success: false, error: { message: "Images only (png, jpg, webp, gif)" } }, { status: 400 });
  }
  if (!ext) {
    return Response.json({ success: false, error: { message: "Images only (png, jpg, webp, gif, svg)" } }, { status: 400 });
  }
  if (file.size > (isStaff ? MAX_BYTES : 5 * 1024 * 1024)) {
    return Response.json({ success: false, error: { message: "Max 10 MB" } }, { status: 400 });
  }
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const media = env.MEDIA as { put: (k: string, v: ArrayBuffer, o: unknown) => Promise<unknown> } | undefined;
  if (!media) {
    return Response.json({ success: false, error: { message: "Media storage unavailable" } }, { status: 500 });
  }
  const key = `community/${crypto.randomUUID()}.${ext}`;
  await media.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  return Response.json({ success: true, data: { url: `/api/community/media/${key}` } });
};
