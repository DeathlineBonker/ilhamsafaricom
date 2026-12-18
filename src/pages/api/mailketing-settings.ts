import { getPluginSetting } from "emdash";
import type { APIRoute } from "astro";
import { apiFail, apiOk, csrfGuard } from "../../lib/api";
import { PLUGIN_ID, SETTINGS_KEYS } from "../../../plugins/mailketing/src/constants";
import { sendViaMailketing } from "../../../plugins/mailketing/src/mailer";
import { validateTestEmailInput } from "../../../plugins/mailketing/src/settings";

// EmDash RBAC: role 50 is Admin. Only admins may send a test email.
const ADMIN_ROLE = 50;

const json = (data: unknown, status: number): Response => apiOk(data, status);
const error = (code: string, message: string, status: number): Response =>
  apiFail(message, status, { code });

export const prerender = false;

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

  const apiToken = await getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.apiToken);
  const fromEmail = await getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromEmail);
  const fromName = await getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromName);
  if (!apiToken || typeof apiToken !== "string" || !apiToken.trim()) {
    return error(
      "NOT_CONFIGURED",
      "Mailketing API token is not set. Set it in the Mailketing dashboard in the admin.",
      400,
    );
  }
  if (!fromEmail || typeof fromEmail !== "string" || !fromEmail.trim()) {
    return error(
      "NOT_CONFIGURED",
      "Mailketing from email is not set. Set it in the Mailketing dashboard in the admin.",
      400,
    );
  }

  try {
    const result = await sendViaMailketing(
      {
        to: parsed.value.to,
        subject: "Test email from ILHAMSAFARI",
        text: "This is a test email sent from the Mailketing dashboard. If you can read this, Mailketing delivery is working.",
      },
      {
        apiToken: apiToken as string,
        defaultFromEmail: fromEmail as string,
        defaultFromName: (fromName as string | undefined) || "Ilham Safari",
      },
    );
    return json({ messageId: result.messageId ?? null }, 200);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to send test email.";
    return error("SEND_FAILED", message, 502);
  }
};
