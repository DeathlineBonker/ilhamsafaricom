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
import { registerDummyShopSeller } from "../../../../lib/dummy-shop-seller";

export const prerender = false;

const HEADERS = { "Cache-Control": "private, no-store" };
const fail = (status: number, message: string) =>
  apiFail(message, status, { headers: HEADERS });

/** Mailketing one site door (sendSiteEmail): EmDash pipeline when
 *  locals carry it, declared direct fallback inside the transport
 *  plugin. No caller reads settings or imports the mailer. */
async function sendEmailViaMailketing(locals: unknown, msg: ManageEmailMessage): Promise<void> {
  const { sendSiteEmail } = await import(
    "../../../../../plugins/mailketing/src/door");
  await sendSiteEmail(locals, { to: msg.to, subject: msg.subject, text: msg.text, html: msg.html }, "community");
}

/** Slice B: status cron terdaftar untuk panel kesehatan email owner.
 *  Dibaca di site door (plugin dilarang membaca tabel core EmDash,
 *  guard A0). Tabel belum ada/kolom tak dikenal = null apa adanya. */
async function cronStatus(): Promise<Record<string, boolean | null>> {
  const unknown = { "email-outbox-drain": null, "payment-cashier": null };
  try {
    const { getDb } = await import("emdash/runtime");
    const db = await getDb() as unknown as {
      prepare: (sql: string) => { all: <T>() => Promise<{ results?: T[] }> };
    };
    const rows = await db.prepare("SELECT * FROM _emdash_cron_tasks LIMIT 100")
      .all<Record<string, unknown>>();
    const text = (rows.results ?? []).map((r) => JSON.stringify(r)).join("\n");
    return {
      "email-outbox-drain": text.includes("email-outbox-drain"),
      "payment-cashier": text.includes("payment-cashier"),
    };
  } catch { return unknown; }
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

  // AC-18: desk mark-paid/reject/refund for a dummy-shop order must
  // find its handler in this isolate (registration is in-memory).
  if (params.route === "payment-desk") registerDummyShopSeller();
  try {
    const data = await handleManageRoute(params.route ?? "", body, actorUser, {
      sendEmail: (msg) => sendEmailViaMailketing(locals, msg),
      cronStatus,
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
