import { definePlugin } from "emdash";
import { takeLastDeliveryMessageId } from "../../mailketing/src/mailer";
import { PLUGIN_ID, PLUGIN_VERSION } from "./constants";

const orders = () => import("./orders");

// Kontrak H §3c: one cashier desk — the Manage Payment tab, through
// the explicit-actor desk door in public.ts (team mark-paid/reject,
// owner-only refund + cashier settings). This plugin registers NO
// EmDash admin page, NO settings form and NO orders route: the second
// desk (admin.tsx + orders route + plugin settings form) is revoked,
// so there is one settings path and one place team works. What stays
// here is back-office only: the cashier cron (fulfillment retry,
// expiry sweep/warning, cashier email drain, retention). Order, /pay,
// proof, email, Moota webhook and audit live in orders.ts/public.ts.
// Dormant gateway hosts stay allowlisted only so a pre-GW0 hosted
// order's webhook can still be verified/re-checked (Mayar) behind the
// dormant registry in orders.ts; no buyer or desk path calls them,
// and each GW stage re-approves its host when it develops the gateway.
export const PAYMENT_CRON_NAME = "payment-cashier";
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
export async function ensurePaymentCronRegistered(db?: CronDbLike): Promise<boolean> {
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
    console.warn("[payment] cron self-heal skipped: DB binding unavailable (build/test?)");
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
      .bind(crypto.randomUUID(), PLUGIN_ID, PAYMENT_CRON_NAME, CRON_SCHEDULE, nextMinute)
      .run();
    return true;
  } catch (err) {
    cronHealAttempted = false;
    console.error(
      `[payment] CRON REGISTRATION FAILED for ${PLUGIN_ID}:${PAYMENT_CRON_NAME} — expiry/fulfillment retry/cashier email will not run:`,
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

const stepLoud = async (name: string, run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (err) {
    console.error(`[payment] cron step failed: ${name}:`, err instanceof Error ? err.message : err);
  }
};

export function createPlugin() {
  // Self-heal cron registration on every boot/deploy (see above).
  void ensurePaymentCronRegistered();
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    // email:send = cashier email transport (Mailketing); payment is a
    // consumer of the host email capability, never its own transport.
    capabilities: ["network:request", "email:send"],
    allowedHosts: ["app.moota.co", "api.xendit.co", "api.mayar.id", "api.mayar.io", "api.stripe.com", "payment-b2b.singapay.id", "sandbox-payment-b2b.singapay.id"],
    hooks: {
      // Native registration on first activation; boot self-heal covers
      // later deploys. Loud, not thrown: a throw disables the plugin.
      "plugin:activate": async (_event: unknown, ctx: any) => {
        try {
          if (!ctx.cron || typeof ctx.cron.schedule !== "function")
            throw new Error("ctx.cron unavailable in plugin:activate");
          await ctx.cron.schedule(PAYMENT_CRON_NAME, { schedule: CRON_SCHEDULE });
        } catch (err) {
          console.error(
            `[payment] CRON REGISTRATION FAILED in plugin:activate for ${PLUGIN_ID}:${PAYMENT_CRON_NAME}:`,
            err instanceof Error ? err.message : err,
          );
          ctx.log?.error?.("cron registration failed", { task: PAYMENT_CRON_NAME });
        }
      },
      // Cashier cron: fulfillment retry queue + expiry sweep/warning +
      // cashier email outbox drain. Each step isolated so one failure
      // never blocks the others; failures log loud, never swallowed.
      // Non-email steps run whether or not a provider is selected.
      cron: {
        // Below the 60s tick, above a bounded batch (5s default raced
        // deliveries into duplicates).
        timeout: 50_000,
        handler: async (event: any, ctx: any) => {
          if (event?.name !== PAYMENT_CRON_NAME) return;
          const o = await orders();
          if (ctx.email)
            o.setCashierEmailTransport(pipelineTransport(ctx));
          await stepLoud("fulfillment-retry", () => o.retryFulfillmentQueue());
          await stepLoud("order-expiry", () => o.expireOrdersSweep());
          if (ctx.email) {
            await stepLoud("cashier-email-drain", () =>
              o.drainCashierEmailQueue(pipelineTransport(ctx)));
          } else {
            console.error(
              "[payment] email provider unavailable (ctx.email absent): cashier email drain skipped, non-email steps still ran. Select Mailketing in Settings > Email.",
            );
          }
          if (new Date().getUTCMinutes() === 0) {
            const pruned = await o.sweepPaymentRetention().catch((err: unknown) => {
              console.error("[payment] cron step failed: retention:", err instanceof Error ? err.message : err);
              return null;
            });
            if (pruned !== null)
              console.log(JSON.stringify({ event: "retention", scope: "payment", pruned: { email_outbox: pruned } }));
          }
        },
      },
    },
  } as any);
}
export default createPlugin;
