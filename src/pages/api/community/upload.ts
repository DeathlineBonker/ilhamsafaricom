// The ONE upload door (media R3): image/video/audio/file per the
// registry table. Files land in R2 MEDIA under community/<uuid>.<ext>
// and are served by /api/community/media/<key>. Video + office/ZIP
// files = staff only (member = embed / PDF); audio+PDF = member.
// PDF serves inline for reading; office/ZIP download as attachment.
// Payment proof is the payment plugin's own door, never here.
// Fase 10: this route is a thin consumer of storeUpload
// (plugins/community/src/uploads.ts) — the same owner MCP
// upload_asset calls, so caps/quota/magic/record can never drift.
import { canRoleNumber } from "../../../../plugins/community/src/capability";
import type { APIRoute } from "astro";
import { apiFail, apiOk, csrfGuard } from "../../../lib/api";
import { checkRateLimits, clientIp, tooManyRequests } from "../../../../plugins/community/src/ratelimit";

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
  const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  const { storeUpload, UploadError } = await import(
    "../../../../plugins/community/src/uploads");
  try {
    const out = await storeUpload({
      userId: user.id, isStaff,
      filename: file.name, mime: file.type, size: file.size,
      head, data: file.stream(),
      duration: clampInt(form?.get("duration") ?? null, 86400),
    });
    return apiOk(out);
  } catch (e) {
    if (e instanceof UploadError) return fail(e.message, e.status);
    throw e;
  }
};
