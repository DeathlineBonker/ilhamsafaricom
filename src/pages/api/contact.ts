import type { APIRoute } from "astro";
import { siteConfig } from "../../../site.config";
import {
  sendSiteEmail,
  SiteEmailNotConfiguredError,
} from "../../../plugins/mailketing/src/door";
import { checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../../plugins/community/src/ratelimit";
import { validateContactInput } from "../../utils/contact-form";
import { apiFail, apiOk, csrfGuard } from "../../lib/api";

// Public contact form: visitor message -> site inbox through the
// Mailketing plugin's one site door (sendSiteEmail: EmDash pipeline
// when locals carry it, declared direct fallback for anonymous
// visitors). Sender address goes in the body because Mailketing has
// no reply-to field.
const CONTACT_INBOX = siteConfig.contactEmail;
export const prerender = false;

const fail = (message: string, status: number) => apiFail(message, status);

export const POST: APIRoute = async ({ request, locals }) => {
  const denied = csrfGuard(request);
  if (denied) return denied;
  const limit = await checkRateLimits(await getEnv().catch(() => null), "join", { ip: clientIp(request) });
  if (!limit.success) return tooManyRequests(limit.retryAfter);
  let body: unknown;
  try { body = await request.json(); } catch { return fail("Invalid request.", 400); }
  const parsed = validateContactInput(body);
  if (!parsed.ok) return fail(parsed.error, 400);
  const { name, email, message, locale } = parsed.value;
  try {
    await sendSiteEmail(
      locals,
      {
        to: CONTACT_INBOX,
        subject: `[Contact/${locale.toUpperCase()}] ${name}`,
        text: `From: ${name} <${email}>\nLocale: ${locale}\n\n${message}`,
      },
      "site-contact",
    );
    return apiOk(null);
  } catch (err) {
    if (err instanceof SiteEmailNotConfiguredError) {
      console.error("[contact] email not configured:", err.message);
      return fail(`Email is not configured yet. Write to ${CONTACT_INBOX} instead.`, 503);
    }
    console.error("[contact] send failed:", err instanceof Error ? err.message : err);
    return fail(`Sending failed. Write to ${CONTACT_INBOX} instead.`, 502);
  }
};
