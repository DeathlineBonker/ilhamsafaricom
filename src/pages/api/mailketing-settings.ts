import type { APIRoute } from "astro";
import { siteConfig } from "../../../site.config";
import { apiFail, apiOk, csrfGuard } from "../../lib/api";
import {
  sendSiteEmail,
  SiteEmailNotConfiguredError,
} from "../../../plugins/mailketing/src/door";
import { validateTestEmailInput } from "../../../plugins/mailketing/src/settings";

// EmDash RBAC: role 50 is Admin. Only admins may send a test email.
const ADMIN_ROLE = 50;

const json = (data: unknown, status: number): Response => apiOk(data, status);
const error = (code: string, message: string, status: number): Response =>
  apiFail(message, status, { code });

export const prerender = false;

// Test email MUST go through the EmDash email pipeline (requirePipeline)
// — the same exclusive email:deliver door the community/payment outbox
// drains use — so a success proves provider selection + credentials +
// transport together. The old direct-mailer test could pass while the
// outbox queue was dead (kontrak tulang cron/email §3.2).
export const POST: APIRoute = async ({ locals, request }) => {
  const user = locals.user;
  if (!user) {
    return error("UNAUTHORIZED", "Sign in as an admin to send a test email.", 401);
  }
  if (user.role < ADMIN_ROLE) {
    return error("FORBIDDEN", "Only an admin can send a test email.", 403);
  }
  const denied = csrfGuard(request);
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return error("INVALID_REQUEST", "Request body must be valid JSON.", 400);
  }
  const parsed = validateTestEmailInput(body);
  if (!parsed.ok) {
    return error("INVALID_REQUEST", parsed.error, 400);
  }

  try {
    const result = await sendSiteEmail(
      locals,
      {
        to: parsed.value.to,
        subject: `Test email from ${siteConfig.domain.split(".")[0]!.toUpperCase()}`,
        text: "This is a test email sent from the Mailketing dashboard through the EmDash email pipeline. If you can read this, the same door the community and payment outboxes use is working.",
      },
      "mailketing-test",
      { requirePipeline: true },
    );
    return json({ messageId: result.messageId ?? null, via: result.via }, 200);
  } catch (err) {
    if (err instanceof SiteEmailNotConfiguredError) {
      console.error("[mailketing-test] not configured:", err.message);
      return error("NOT_CONFIGURED", err.message, 400);
    }
    const message = err instanceof Error ? err.message : "Failed to send test email.";
    console.error("[mailketing-test] send failed:", message);
    return error("SEND_FAILED", message, 502);
  }
};
