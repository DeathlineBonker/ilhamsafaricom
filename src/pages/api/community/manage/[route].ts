// Manage site door: Better Auth viewer only, role from membership.
import type { APIRoute } from "astro";
import {
  handleManageRoute,
  ManageRouteError,
  manageErrorMessage,
  type ManageActorUser,
  type ManageEmailMessage,
} from "../../../../../plugins/community/src/manage-routes";
import { viewerUser } from "../../../../lib/identity";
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
      prepare: (sql: string) => {
        bind: (...args: unknown[]) => { first: <T>() => Promise<T | null> };
      };
    };
    // Honest status (Batch 3): exact task row, enabled, and alive —
    // a dead cron (next run long past, no recent run) must not read
    // "registered" from a substring match. Unknown columns = null.
    const alive = async (taskName: string): Promise<boolean | null> => {
      const row = await db.prepare(
        "SELECT enabled, status, last_run_at, next_run_at FROM _emdash_cron_tasks WHERE task_name = ? LIMIT 1",
      ).bind(taskName).first<{
        enabled: number; status: string;
        last_run_at: string | null; next_run_at: string | null;
      }>();
      if (!row) return false;
      if (!row.enabled) return false;
      const now = Date.now();
      const last = row.last_run_at ? Date.parse(row.last_run_at) : NaN;
      const next = row.next_run_at ? Date.parse(row.next_run_at) : NaN;
      if (Number.isFinite(last) && now - last < 5 * 60_000) return true;
      if (Number.isFinite(next) && next > now - 5 * 60_000) return true;
      return false;
    };
    return {
      "email-outbox-drain": await alive("email-outbox-drain"),
      "payment-cashier": await alive("payment-cashier"),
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
    });
    return apiOk(data, 200, HEADERS);
  } catch (e) {
    if (e instanceof ManageRouteError) return fail(e.status, e.message);
    const { status, message } = manageErrorMessage(e);
    return fail(status, message);
  }
};
