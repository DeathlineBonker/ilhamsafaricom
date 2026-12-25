import { definePlugin } from "emdash";
import { takeLastDeliveryMessageId } from "../../mailketing/src/door";
import {
  createCronSelfHeal, pipelineTransport, registerCronOnActivate,
  runCronStepLoud,
} from "../../../src/lib/email-outbox";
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

// Cron self-heal + pipeline transport are the shared engine's
// (src/lib/email-outbox.ts); this host only declares its identity.
export const ensurePaymentCronRegistered = createCronSelfHeal({
  pluginId: PLUGIN_ID,
  taskName: PAYMENT_CRON_NAME,
  schedule: CRON_SCHEDULE,
  label: "payment",
  failureHint: "expiry/fulfillment retry/cashier email will not run",
});

const stepLoud = (name: string, run: () => Promise<unknown>) =>
  runCronStepLoud("payment", name, run);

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
        await registerCronOnActivate(ctx, {
          taskName: PAYMENT_CRON_NAME, schedule: CRON_SCHEDULE, label: "payment",
        });
      },
      // Cashier cron: fulfillment retry queue + expiry sweep/warning +
      // cashier email outbox drain. Each step isolated so one failure
      // never blocks the others; failures log loud, never swallowed.
      // Non-email steps run whether or not a provider is selected.
      cron: {
        // Below the 60s tick; the shared engine's drain budget
        // (last start 32s + 12s send cap = 44s worst case) fits
        // inside it with room for the non-email sweeps.
        timeout: 50_000,
        handler: async (event: any, ctx: any) => {
          if (event?.name !== PAYMENT_CRON_NAME) return;
          const o = await orders();
          if (ctx.email)
            o.setCashierEmailTransport(pipelineTransport(ctx, takeLastDeliveryMessageId));
          await stepLoud("fulfillment-retry", () => o.retryFulfillmentQueue());
          await stepLoud("order-expiry", () => o.expireOrdersSweep());
          await stepLoud("fact-outbox-drain", () => o.drainFactOutbox());
          if (ctx.email) {
            await stepLoud("cashier-email-drain", () =>
              o.drainCashierEmailQueue(pipelineTransport(ctx, takeLastDeliveryMessageId)));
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
