import { definePlugin } from "emdash";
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

export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    // email:send = cashier email transport (Mailketing); payment is a
    // consumer of the host email capability, never its own transport.
    capabilities: ["network:request", "email:send"],
    allowedHosts: ["app.moota.co", "api.xendit.co", "api.mayar.id", "api.mayar.io", "api.stripe.com", "payment-b2b.singapay.id", "sandbox-payment-b2b.singapay.id"],
    hooks: {
      "plugin:activate": async (_event: unknown, ctx: any) => {
        await ctx.cron?.schedule?.(PAYMENT_CRON_NAME, { schedule: "* * * * *" });
      },
      // Cashier cron: fulfillment retry queue + expiry sweep/warning +
      // cashier email outbox drain. Each step isolated so one failure
      // never blocks the others.
      cron: async (event: any, ctx: any) => {
        if (event?.name !== PAYMENT_CRON_NAME) return;
        const o = await orders();
        if (ctx.email)
          o.setCashierEmailTransport((msg) => ctx.email.send(msg));
        await o.retryFulfillmentQueue().catch(() => null);
        await o.expireOrdersSweep().catch(() => null);
        if (ctx.email)
          await o.drainCashierEmailQueue((msg) => ctx.email.send(msg)).catch(() => null);
        if (new Date().getUTCMinutes() === 0) {
          const pruned = await o.sweepPaymentRetention().catch(() => null);
          if (pruned !== null)
            console.log(JSON.stringify({ event: "retention", scope: "payment", pruned: { email_outbox: pruned } }));
        }
      },
    },
  } as any);
}
export default createPlugin;
