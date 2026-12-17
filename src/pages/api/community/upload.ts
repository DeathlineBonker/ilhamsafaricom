// Image upload: staff for classroom media; signed-in members for feed
// post images (no SVG for members, smaller cap).
// Files land in the site's R2 MEDIA bucket under community/ and are served
// by /api/community/media/<key>. Lesson content itself stays tier-gated;
// image URLs are unguessable UUIDs.
import { isStaffRole } from "../../../../plugins/community/src/constants";
import type { APIRoute } from "astro";
import { checkRateLimits, clientIp, tooManyRequests } from "../../../../plugins/community/src/ratelimit";
import { UPLOAD_MAX_BYTES, UPLOAD_MAX_STAFF_BYTES } from "../../../../plugins/community/src/editor-upload";
const TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

export const POST: APIRoute = async ({ request, locals }) => {
  // Stage 2: CSRF first, then the canonical viewer (Better Auth
  // member or EmDash staff) — never locals.user alone.
  if (request.headers.get("X-EmDash-Request") !== "1") {
    return Response.json({ success: false, error: { message: "CSRF" } }, { status: 403 });
  }
  const { viewerUser } = await import("../../../lib/identity");
  const user = viewerUser(locals as never);
  if (!user) {
    return Response.json({ success: false, error: { message: "Sign in first" } }, { status: 401 });
  }
  const isStaff = isStaffRole(user.role);
  // P0: banned/left/non-members cannot upload (staff exempt).
  if (!isStaff) {
    const { assertActiveMember } = await import("../../../../plugins/community/src/store");
    try {
      await assertActiveMember({ id: user.id, role: user.role });
    } catch {
      return Response.json({ success: false, error: { message: "Your membership is not active." } }, { status: 403 });
    }
  }
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const rl = await checkRateLimits(env, "upload", { userId: user.id, ip: clientIp(request) });
  if (!rl.success) return tooManyRequests(rl.retryAfter);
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
  const capBytes = isStaff ? UPLOAD_MAX_STAFF_BYTES : UPLOAD_MAX_BYTES;
  if (file.size > capBytes) {
    // Message must name the cap that actually applied (member 5 MB).
    return Response.json({ success: false, error: { message: `Max ${Math.round(capBytes / 1024 / 1024)} MB` } }, { status: 400 });
  }
  const media = env.MEDIA as { put: (k: string, v: ArrayBuffer, o: unknown) => Promise<unknown> } | undefined;
  if (!media) {
    return Response.json({ success: false, error: { message: "Media storage unavailable" } }, { status: 500 });
  }
  const bytes = await file.arrayBuffer();
  // Magic-byte check (P0): never trust the client-supplied MIME type.
  if (!matchesMagicBytes(new Uint8Array(bytes.slice(0, 512)), file.type)) {
    return Response.json({ success: false, error: { message: "File content does not match its image type" } }, { status: 400 });
  }
  const userId = user.id;
  if (!isStaff) {
    const { uploadQuotaExceeded } = await import("../../../../plugins/community/src/uploads");
    if (await uploadQuotaExceeded(userId, file.size)) {
      return Response.json(
        { success: false, error: { message: "Daily upload limit reached (20 files / 50 MB)" } },
        { status: 429 },
      );
    }
  }
  // Community media only. Payment proof uploads go to the payment
  // cashier's own door — purpose=proof is no longer accepted here.
  if (form?.get("purpose") === "proof") {
    return Response.json({ success: false, error: { message: "Payment proof is uploaded on the payment page." } }, { status: 400 });
  }
  const key = `community/${crypto.randomUUID()}.${ext}`;
  await media.put(key, bytes, { httpMetadata: { contentType: file.type } });
  const { recordUpload } = await import("../../../../plugins/community/src/uploads");
  await recordUpload(key, userId, file.size).catch(() => {});
  return Response.json({ success: true, data: { url: `/api/community/media/${key}` } });
};

// Exported for tests. SVG is text: must start (after BOM/whitespace/XML
// prolog) with <svg or <?xml and contain <svg near the start.
export function matchesMagicBytes(head: Uint8Array, type: string): boolean {
  const starts = (...sig: number[]) => sig.every((b, i) => head[i] === b);
  switch (type) {
    case "image/png": return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/jpeg": return starts(0xff, 0xd8, 0xff);
    case "image/gif": return starts(0x47, 0x49, 0x46, 0x38);
    case "image/webp":
      return starts(0x52, 0x49, 0x46, 0x46) && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50;
    case "image/svg+xml": {
      const text = new TextDecoder().decode(head).replace(/^\uFEFF/, "").trimStart().toLowerCase();
      return text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg"));
    }
    default: return false;
  }
}
