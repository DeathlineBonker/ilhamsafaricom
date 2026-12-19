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

/** Slice B: status cron untuk panel kesehatan email owner.
 *  Dibaca di site door (plugin dilarang membaca tabel core EmDash,
 *  guard A0) lewat Kysely getDb — pintu yang sama dengan
 *  connected-apps. getDb bukan D1 mentah: db.prepare tidak ada di
 *  sana, dan cast lama membuat panel selalu "unknown". */
export interface CronStatusEntry {
  registered: boolean;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  error?: string;
}
async function cronStatus(): Promise<Record<string, CronStatusEntry>> {
  const names = ["email-outbox-drain", "payment-cashier"];
  try {
    const { getDb } = await import("emdash/runtime");
    const db = await getDb() as unknown as {
      selectFrom: (table: string) => {
        select: (cols: string[]) => {
          where: (col: string, op: string, val: string) => {
            executeTakeFirst: () => Promise<{
              enabled: number; last_run_at: string | null;
              next_run_at: string | null;
            } | undefined>;
          };
        };
      };
    };
    const out: Record<string, CronStatusEntry> = {};
    for (const name of names) {
      const row = await db.selectFrom("_emdash_cron_tasks")
        .select(["enabled", "last_run_at", "next_run_at"])
        .where("task_name", "=", name).executeTakeFirst();
      out[name] = row
        ? { registered: true, enabled: !!row.enabled,
            lastRunAt: row.last_run_at, nextRunAt: row.next_run_at }
        : { registered: false, enabled: false, lastRunAt: null, nextRunAt: null };
    }
    return out;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return Object.fromEntries(names.map((n) => [n, {
      registered: false, enabled: false, lastRunAt: null, nextRunAt: null, error,
    }]));
  }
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
