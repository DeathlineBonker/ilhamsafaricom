import { getPluginSetting } from "emdash";
import type { APIRoute } from "astro";
import { PLUGIN_ID, SETTINGS_KEYS } from "../../../plugins/mailketing/src/constants";
import { sendViaMailketing } from "../../../plugins/mailketing/src/mailer";
import { checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../../plugins/community/src/ratelimit";
import { validateContactInput } from "../../utils/contact-form";

// Public contact form: visitor message -> site inbox via Mailketing
// (the generic transport plugin). Sender address goes in the body
// because Mailketing has no reply-to field.
const CONTACT_INBOX = "hello@ilhamsafari.com";
export const prerender = false;

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const POST: APIRoute = async ({ request }) => {
  if (request.headers.get("X-EmDash-Request") !== "1")
    return json({ success: false, error: "Missing required header." }, 403);
  const limit = await checkRateLimits(await getEnv().catch(() => null), "join", { ip: clientIp(request) });
  if (!limit.success) return tooManyRequests(limit.retryAfter);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ success: false, error: "Invalid request." }, 400); }
  const parsed = validateContactInput(body);
  if (!parsed.ok) return json({ success: false, error: parsed.error }, 400);
  const { name, email, message, locale } = parsed.value;
  const apiToken = await getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.apiToken);
  const fromEmail = await getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromEmail);
  const fromName = await getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromName);
  if (typeof apiToken !== "string" || !apiToken.trim() || typeof fromEmail !== "string" || !fromEmail.trim())
    return json({ success: false, error: `Email is not configured yet. Write to ${CONTACT_INBOX} instead.` }, 503);
  try {
    await sendViaMailketing(
      {
        to: CONTACT_INBOX,
        subject: `[Contact/${locale.toUpperCase()}] ${name}`,
        text: `From: ${name} <${email}>\nLocale: ${locale}\n\n${message}`,
      },
      { apiToken, defaultFromEmail: fromEmail, defaultFromName: (fromName as string | undefined) || "Ilham Safari" },
    );
    return json({ success: true }, 200);
  } catch {
    return json({ success: false, error: `Sending failed. Write to ${CONTACT_INBOX} instead.` }, 502);
  }
};
