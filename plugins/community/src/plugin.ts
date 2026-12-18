import { definePlugin } from "emdash";
import { takeLastDeliveryMessageId } from "../../mailketing/src/mailer";
import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION } from "./constants";
import { MANAGE_ROUTE_REGISTRY, type ManageRouteDef } from "./manage-routes";
import { memberReadRoutes, memberReadTools, writeRoutes, writeTools } from "./mcp/tools";
import { registerCommunityPaymentHandler } from "./payment-adapter";

export const COMMUNITY_CRON_NAME = "email-outbox-drain";
const CRON_SCHEDULE = "* * * * *";

interface CronDbLike {
  prepare: (sql: string) => {
    bind: (...values: unknown[]) => { run: () => Promise<unknown> };
  };
}

/**
 * Cron registration self-heal (kontrak tulang §3.1). EmDash runs
 * plugin:activate only on first install (no _plugin_state row yet,
 * verified emdash@1.7.1) and has no boot/deploy hook, so a plugin
 * activated before its cron code existed never gets its schedule.
 * createPlugin() runs on every isolate boot after deploy, so this
 * upserts the one fixed row (plugin_id+task_name) into EmDash's core
 * _emdash_cron_tasks, mirroring CronAccessImpl.schedule. Heal-only
 * WHERE: healthy rows untouched (no next_run_at churn), missing/
 * disabled/drifted rows repaired. Failure logs loud, guard resets
 * for next boot, never throws into plugin loading. env.DB here is
 * the named A0 exception (core book, not app data).
 */
let cronHealAttempted = false;
export async function ensureCommunityCronRegistered(db?: CronDbLike): Promise<boolean> {
  if (!db && cronHealAttempted) return true;
  let database = db;
  if (!database) {
    try {
      const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
      database = env.DB as CronDbLike | undefined;
    } catch {
      database = undefined;
    }
  }
  if (!database) {
    // Build-time entrypoint import and unit tests have no D1 binding;
    // that is not a runtime failure. A deployed Worker always has DB.
    console.warn("[community] cron self-heal skipped: DB binding unavailable (build/test?)");
    return false;
  }
  cronHealAttempted = true;
  const nextMinute = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 60_000).toISOString();
  try {
    await database
      .prepare(
        `INSERT INTO _emdash_cron_tasks (id, plugin_id, task_name, schedule, is_oneshot, data, next_run_at, status, enabled)
         VALUES (?, ?, ?, ?, 0, NULL, ?, 'idle', 1)
         ON CONFLICT (plugin_id, task_name) DO UPDATE SET
           schedule = excluded.schedule,
           is_oneshot = 0,
           enabled = 1,
           next_run_at = excluded.next_run_at,
           status = CASE WHEN _emdash_cron_tasks.status = 'running' THEN 'running' ELSE 'idle' END,
           locked_at = CASE WHEN _emdash_cron_tasks.status = 'running' THEN _emdash_cron_tasks.locked_at ELSE NULL END
         WHERE _emdash_cron_tasks.enabled = 0
            OR _emdash_cron_tasks.schedule <> excluded.schedule
            OR _emdash_cron_tasks.is_oneshot <> 0`,
      )
      .bind(crypto.randomUUID(), PLUGIN_ID, COMMUNITY_CRON_NAME, CRON_SCHEDULE, nextMinute)
      .run();
    return true;
  } catch (err) {
    cronHealAttempted = false;
    console.error(
      `[community] CRON REGISTRATION FAILED for ${PLUGIN_ID}:${COMMUNITY_CRON_NAME} — email drain/reminders/transitions will not run:`,
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

/** Pipeline transport that also returns the provider messageId.
 *  EmDash discards the email:deliver hook return value, so the id is
 *  consumed from the Mailketing plugin's declared last-delivery seam
 *  (matched on recipient+subject; drains send sequentially). */
const pipelineTransport = (ctx: any) => async (msg: { to: string; subject: string }) => {
  await ctx.email.send(msg);
  return { messageId: takeLastDeliveryMessageId(msg.to, msg.subject) };
};

/** Manage handlers + route list live in ONE place (manage-routes.ts
 *  registry, Kontrak H §3b): this EmDash-admin door registers the
 *  registry routes that carry a pluginPermission; identity and
 *  payment-desk are website-only for the reasons written in the
 *  registry. Input is validated once in dispatch — no second zod
 *  schema at this door. The host permission can only narrow the
 *  registry base gate, never widen who reaches a handler. */
const manageRoute = (route: string) => async (ctx: any) => {
  const { handleManageRoute } = await import("./manage-routes");
  return handleManageRoute(
    route,
    ctx.input ?? {},
    {
      id: String(ctx.user?.id ?? ""),
      role: ctx.user?.role ?? 0,
      email: ctx.user?.email ?? null,
    },
    {
      // Absent ctx.email = email unavailable; the dispatch fails
      // the email paths with the same message this door used to.
      sendEmail: ctx.email ? pipelineTransport(ctx) : undefined,
      url: typeof ctx.url === "function" ? (path) => ctx.url(path) : undefined,
    },
  );
};

const managePluginRoutes = () => Object.fromEntries(
  (Object.entries(MANAGE_ROUTE_REGISTRY) as [string, ManageRouteDef][])
    .filter(([, def]) => def.pluginPermission)
    .map(([route, def]) => [route, {
      permission: def.pluginPermission,
      request: { body: "json" },
      handler: manageRoute(route),
    }]),
);

const sweepLoud = async (name: string, run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (err) {
    console.error(`[community] cron sweep failed: ${name}:`, err instanceof Error ? err.message : err);
  }
};

export function createPlugin() {
  // THE one declarative seller registration on the payment cashier
  // (contract §4.2): onPaid/onRefund/onProofRejected declared here at
  // plugin activation, nowhere else. Payment owns order/proof/email.
  registerCommunityPaymentHandler();
  // Self-heal cron registration on every boot/deploy (see above).
  void ensureCommunityCronRegistered();
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    capabilities: ["email:send"],
    admin: { pages: [...ADMIN_PAGES] },
    hooks: {
      // Native registration on first activation; boot self-heal covers
      // later deploys. Loud, not thrown: a throw disables the plugin.
      "plugin:activate": async (_event: unknown, ctx: any) => {
        try {
          if (!ctx.cron || typeof ctx.cron.schedule !== "function")
            throw new Error("ctx.cron unavailable in plugin:activate");
          await ctx.cron.schedule(COMMUNITY_CRON_NAME, { schedule: CRON_SCHEDULE });
        } catch (err) {
          console.error(
            `[community] CRON REGISTRATION FAILED in plugin:activate for ${PLUGIN_ID}:${COMMUNITY_CRON_NAME}:`,
            err instanceof Error ? err.message : err,
          );
          ctx.log?.error?.("cron registration failed", { task: COMMUNITY_CRON_NAME });
        }
      },
      cron: {
        // Below the 60s tick, above a bounded batch (5s default raced
        // deliveries into duplicates).
        timeout: 50_000,
        handler: async (event: any, ctx: any) => {
          if (event?.name !== COMMUNITY_CRON_NAME) return;
          const { drainOutbox, sweepEventReminders, sweepTierExpiryReminders } = await import("./email");
          // Non-email sweeps run whether or not an email provider is
          // selected: plan transitions and retention must not die with
          // the transport (kontrak §3.1). Each isolated, failures loud.
          await sweepLoud("plan-transitions", async () =>
            (await import("./tiers")).sweepPlanTransitions());
          await sweepLoud("tier-expiry-reminders", () => sweepTierExpiryReminders());
          await sweepLoud("event-reminders", () => sweepEventReminders());
          if (ctx.email) {
            const drained = await drainOutbox(pipelineTransport(ctx));
            if (drained && (drained.sent || drained.failed || drained.retried))
              console.log(JSON.stringify({ event: "email-outbox-drain", scope: "community", ...drained }));
          } else {
            console.error(
              "[community] email provider unavailable (ctx.email absent): outbox drain skipped, non-email sweeps still ran. Select Mailketing in Settings > Email.",
            );
          }
          // A0 retention: hourly (minute 0), bounded batches, counts
          // logged so queue/size trends are measured, not guessed.
          if (new Date().getUTCMinutes() === 0) {
            const pruned = await (await import("./retention")).sweepRetention().catch((err: unknown) => {
              console.error("[community] cron sweep failed: retention:", err instanceof Error ? err.message : err);
              return null;
            });
            if (pruned) console.log(JSON.stringify({ event: "retention", scope: "community", pruned }));
          }
        },
      },
    },
    routes: {
      ...managePluginRoutes(),
      // MCP tools: member read (Contract 1) + Stages 1-3 writes
      // (member/staff/owner-sensitive). One thin private route per
      // tool under mcp/<tool>; see src/mcp/tools.ts. Adding tools
      // requires fresh admin consent + enable in EmDash.
      ...memberReadRoutes(),
      ...writeRoutes(),
    },
    mcp: { tools: { ...memberReadTools(), ...writeTools() } },
  } as never);
}
export default createPlugin;
