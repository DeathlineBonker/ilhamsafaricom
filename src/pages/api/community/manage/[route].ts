// Manage site door (Better Auth B2): POST /api/community/manage/<route>
// for the 13 Manage routes, so BA-only staff / assigned moderators
// (no EmDash session) can use Manage. The EmDash plugin routes in
// plugins/community/src/plugin.ts stay as the admin-host door;
// dispatch + authorization live in plugins/community/src/manage-routes.ts.
//
// Identity: locals.viewer (member-auth resolver: personId +
// effectiveRole) wins; legacy locals.user (EmDash session) is the
// fallback until the viewer resolver fills every request. Anon 401;
// per-route staff/moderator/owner gates are enforced in dispatch.
import type { APIRoute } from "astro";
import {
  handleManageRoute,
  ManageRouteError,
  manageErrorMessage,
  type ManageActorUser,
  type ManageEmailMessage,
} from "../../../../../plugins/community/src/manage-routes";
import { resolveSessionIdentities } from "../../../../lib/identity";

export const prerender = false;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
    },
  });

const fail = (status: number, message: string) =>
  json({ success: false, error: { message } }, status);

/** Mailketing seam, same as src/pages/api/contact.ts and member-auth:
 *  getPluginSetting decrypts the mailketing plugin's secret settings,
 *  sendViaMailketing is the transport. Unconfigured = the same clear
 *  error the plugin door gave when ctx.email was missing; the
 *  setting-confirmation / invite-email paths surface it unchanged. */
async function sendEmailViaMailketing(msg: ManageEmailMessage): Promise<void> {
  const [{ getPluginSetting }, { PLUGIN_ID, SETTINGS_KEYS }, { sendViaMailketing }] =
    await Promise.all([
      import("emdash"),
      import("../../../../../plugins/mailketing/src/constants"),
      import("../../../../../plugins/mailketing/src/mailer"),
    ]);
  const [apiToken, fromEmail, fromName] = await Promise.all([
    getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.apiToken),
    getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromEmail),
    getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromName),
  ]);
  if (
    typeof apiToken !== "string" || !apiToken.trim() ||
    typeof fromEmail !== "string" || !fromEmail.trim()
  )
    throw new Error("Email is not configured yet. Set up Mailketing first.");
  await sendViaMailketing(
    { to: msg.to, subject: msg.subject, text: msg.text, html: msg.html },
    {
      apiToken,
      defaultFromEmail: fromEmail,
      defaultFromName:
        typeof fromName === "string" && fromName.trim() ? fromName : "Ilham Safari",
    },
  );
}

export const POST: APIRoute = async ({ locals, params, request }) => {
  // CSRF: same-origin Origin (when sent) + the X-EmDash-Request
  // header convention every community site route uses. A cross-site
  // form/fetch cannot set the header without a CORS preflight, and
  // a forged Origin never matches the request URL origin.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin)
    return fail(403, "Cross-origin request refused.");
  if (request.headers.get("X-EmDash-Request") !== "1")
    return fail(403, "Missing required header.");

  const viewer = locals.viewer;
  const legacy = (locals as {
    user?: { id?: string; role?: number; email?: string | null };
  }).user;
  const actorUser: ManageActorUser | null = viewer?.personId
    ? { id: viewer.personId, role: viewer.effectiveRole ?? 0, email: viewer.email ?? null }
    : legacy?.id
      ? { id: String(legacy.id), role: legacy.role ?? 0, email: legacy.email ?? null }
      : null;
  if (!actorUser) return fail(401, "Sign in first.");

  const body = await request.json().catch(() => null);
  if (body === null || typeof body !== "object" || Array.isArray(body))
    return fail(400, "Invalid JSON body.");

  try {
    const data = await handleManageRoute(params.route ?? "", body, actorUser, {
      sendEmail: sendEmailViaMailketing,
      url: (path) => new URL(path, request.url).href,
      // Identity link ceremony (Tahap 3 §3.2): raw door sessions,
      // resolved server-side only when the identity route asks.
      resolveIdentitySessions: async () => {
        const sessions = await resolveSessionIdentities(
          request, locals as unknown as Record<string, unknown>);
        return { emdashUser: sessions.emdashUser, baUser: sessions.baUser };
      },
    });
    return json({ success: true, data });
  } catch (e) {
    if (e instanceof ManageRouteError) return fail(e.status, e.message);
    const { status, message } = manageErrorMessage(e);
    return fail(status, message);
  }
};
