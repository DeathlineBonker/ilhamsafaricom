// Manage site door (Better Auth B2): POST /api/community/manage/<route>
// for all 15 registry routes, so BA-only staff / assigned moderators
// (no EmDash session) can use Manage. The EmDash plugin door
// registers the 13 registry routes with a pluginPermission; identity
// + payment-desk are website-only (reasons in the registry).
// Registry + dispatch + authorization: plugins/community/src/manage-routes.ts.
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
import { resolveSessionIdentities, viewerUser } from "../../../../lib/identity";
import { apiFail, apiOk, csrfGuard } from "../../../../lib/api";

export const prerender = false;

const HEADERS = { "Cache-Control": "private, no-store" };
const fail = (status: number, message: string) =>
  apiFail(message, status, { headers: HEADERS });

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
  const denied = csrfGuard(request, HEADERS);
  if (denied) return denied;

  const actor = viewerUser(locals as never);
  const actorUser: ManageActorUser | null = actor
    ? { id: actor.id, role: actor.role, email: actor.email || null }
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
    return apiOk(data, 200, HEADERS);
  } catch (e) {
    if (e instanceof ManageRouteError) return fail(e.status, e.message);
    const { status, message } = manageErrorMessage(e);
    return fail(status, message);
  }
};
