// The ONE upload door (media R3): image/video/audio/file per the
// registry table. Files land in R2 MEDIA under community/<uuid>.<ext>
// and are served by /api/community/media/<key>. Video + office/ZIP
// files = staff only (member = embed / PDF); audio+PDF = member.
// PDF serves inline for reading; office/ZIP download as attachment.
// Payment proof is the payment plugin's own door, never here.
import { canRoleNumber } from "../../../../plugins/community/src/capability";
import type { APIRoute } from "astro";
import { apiFail, apiOk, csrfGuard } from "../../../lib/api";
import { checkRateLimits, clientIp, tooManyRequests } from "../../../../plugins/community/src/ratelimit";
import {
  UPLOAD_KIND_LABEL, canonicalUploadMime, imageDimensions,
  matchesMagicBytes, sanitizeDownloadName,
  uploadCapBytes, uploadSpecForMime,
} from "../../../../plugins/community/src/media/registry";

const fail = (message: string, status: number) => apiFail(message, status);
const clampInt = (raw: FormDataEntryValue | null, max: number): number | undefined => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= max ? n : undefined;
};

export const POST: APIRoute = async ({ request, locals }) => {
  const denied = csrfGuard(request);
  if (denied) return denied;
  const { viewerUser } = await import("../../../lib/identity");
  const user = viewerUser(locals as never);
  if (!user) return fail("Sign in first", 401);
  // Staff upload caps = gate.view row (owner/admin/editor/staff).
  const isStaff = canRoleNumber(user.role, "gate.view");
  if (!isStaff) {
    const { assertActiveMember } = await import("../../../../plugins/community/src/store");
    try {
      await assertActiveMember({ id: user.id, role: user.role });
    } catch {
      return fail("Your membership is not active.", 403);
    }
  }
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const rl = await checkRateLimits(env, "upload", { userId: user.id, ip: clientIp(request) });
  if (!rl.success) return tooManyRequests(rl.retryAfter);
  const form = await request.formData().catch(() => null);
  if (form?.get("purpose") === "proof")
    return fail("Payment proof is uploaded on the payment page.", 400);
  const file = form?.get("file");
  if (!(file instanceof File)) return fail("No file", 400);
  // SVG is rejected outright (contract 2026-12-22): it never rendered
  // on our surfaces and does not survive email/OG either. Say so
  // plainly instead of the generic unsupported-type message.
  if (file.type === "image/svg+xml" || /\.svg$/i.test(file.name))
    return fail("SVG uploads are not supported — use PNG, JPG, WebP or GIF instead.", 400);
  const spec = uploadSpecForMime(file.type);
  if (!spec)
    return fail("That file type is not supported — images, MP4/WebM video, MP3/M4A/OGG audio, PDF, PPT/Word/Excel or ZIP.", 400);
  const capBytes = uploadCapBytes(spec, isStaff);
  if (capBytes === null)
    return fail(spec.kind === "video"
      ? "Video files are staff-only — paste a YouTube, Vimeo or Loom link instead."
      : `${UPLOAD_KIND_LABEL[spec.kind]} are staff-only.`, 403);
  if (file.size === 0) return fail("That file is empty.", 400);
  if (file.size > capBytes)
    return fail(`Max ${Math.round(capBytes / 1024 / 1024)} MB`, 400);
  // 64 KB head: magic bytes, canonical type and image dimensions
  // are all read from the file itself, never from client metadata.
  const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  if (!matchesMagicBytes(head, file.type))
    return fail("File content does not match its type.", 400);
  const mime = canonicalUploadMime(spec, head);
  if (!isStaff) {
    const { uploadQuotaExceeded } = await import("../../../../plugins/community/src/uploads");
    if (await uploadQuotaExceeded(user.id, file.size, spec.kind))
      return fail("Daily upload limit reached (20 files / 50 MB)", 429);
  }
  const media = env.MEDIA as {
    put: (k: string, v: ReadableStream, o: unknown) => Promise<unknown>;
    delete: (k: string) => Promise<unknown>;
  } | undefined;
  if (!media) return fail("Media storage unavailable", 500);
  const name = sanitizeDownloadName(file.name || `upload.${spec.ext}`);
  const key = `community/${crypto.randomUUID()}.${spec.ext}`;
  try {
    await media.put(key, file.stream(), {
      httpMetadata: {
        contentType: mime,
        ...(spec.kind === "file"
          ? { contentDisposition: spec.ext === "pdf"
              ? `inline; filename="${name}"`
              : `attachment; filename="${name}"` } : {}),
      },
    });
  } catch {
    return fail("Media storage unavailable", 500);
  }
  // Dimensions come from the image header; a client-supplied
  // width/height is never trusted. Unparseable header = omitted.
  const dims = spec.kind === "image" ? imageDimensions(head, mime) : null;
  const meta = {
    kind: spec.kind, mime, name,
    width: dims?.width,
    height: dims?.height,
    duration: clampInt(form?.get("duration") ?? null, 86400),
  };
  const { recordUpload } = await import("../../../../plugins/community/src/uploads");
  try {
    await recordUpload(key, user.id, file.size, meta);
  } catch {
    // Honest failure: an unrecorded upload would leak quota and
    // orphan accounting, so remove the object and fail the upload
    // instead of pretending it succeeded.
    await media.delete(key).catch(() => {});
    return fail("Upload could not be recorded — please try again.", 500);
  }
  return apiOk({ url: `/api/community/media/${key}`, size: file.size, ...meta });
};
