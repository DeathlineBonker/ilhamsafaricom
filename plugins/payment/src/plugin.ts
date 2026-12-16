import { definePlugin } from "emdash";
import { z } from "astro/zod";
import { ADMIN_PAGES, ORDERS_ROUTE, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_SCHEMA } from "./constants";
import { canRefundPaymentOrder, isPaymentTeam, type PaymentActor } from "./api";

const orders = () => import("./orders");
const input = z.object({
  action: z.enum([
    "list", "check", "mark-paid", "retry-fulfillment", "cancel", "refund", "reject-proof",
    "test", "test-xendit", "test-mayar", "test-stripe", "test-singapay",
    "audit", "drain-email", "retry-queue", "expire-sweep",
  ]).default("list"),
  id: z.string().max(80).optional(),
  source_plugin: z.string().max(80).optional(),
  status: z.enum(["pending", "paid", "expired", "cancelled", "refunded"]).optional(),
  search: z.string().max(120).optional(),
});

export const PAYMENT_CRON_NAME = "payment-cashier";

export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    // email:send = cashier email transport (Mailketing); payment is a
    // consumer of the host email capability, never its own transport.
    capabilities: ["network:request", "email:send"],
    allowedHosts: ["app.moota.co", "api.xendit.co", "api.mayar.id", "api.mayar.io", "api.stripe.com", "payment-b2b.singapay.id", "sandbox-payment-b2b.singapay.id"],
    admin: { pages: [...ADMIN_PAGES], settingsSchema: SETTINGS_SCHEMA },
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
    routes: {
      [ORDERS_ROUTE]: {
        input,
        // Member floor at the route; handler enforces payment authority:
        // team (role >= 20) for daily cashier work, owner-only refund.
        permission: "content:read",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const o = await orders();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          const actorCtx: PaymentActor = {
            id: ctx.user?.id ?? null,
            role: typeof ctx.user?.role === "number" ? ctx.user.role : null,
            // Owner = EmDash admin (role >= 50, first-signup owner model);
            // an explicit host owner flag also counts. Team is role 20-49.
            isOwner: ctx.user?.isOwner === true || ctx.user?.is_owner === true
              || (typeof ctx.user?.role === "number" && ctx.user.role >= 50),
            isAdmin: ctx.user?.isAdmin === true,
          };
          if (ctx.input?.action === "refund") {
            if (!canRefundPaymentOrder(actorCtx))
              throw new Error("Only the owner (role >= 50 and owner) can refund orders.");
          } else if (!isPaymentTeam(actorCtx)) {
            throw new Error("Only payment team (role >= 20) can manage payments/orders.");
          }
          if (ctx.email)
            o.setCashierEmailTransport((msg: any) => ctx.email.send(msg));
          if (ctx.input?.action === "check") return o.checkPayments();
          if (ctx.input?.action === "test") return o.testConnection();
          if (ctx.input?.action === "test-xendit") return o.testXenditConnection();
          if (ctx.input?.action === "test-mayar") return o.testMayarConnection();
          if (ctx.input?.action === "test-stripe") return o.testStripeConnection();
          if (ctx.input?.action === "test-singapay") return o.testSingaPayConnection();
          if (ctx.input?.action === "audit" && ctx.input?.id)
            return { audit: await o.listPaymentAudit(ctx.input.id) };
          if (ctx.input?.action === "drain-email")
            return ctx.email
              ? o.drainCashierEmailQueue((msg: any) => ctx.email.send(msg))
              : { sent: 0, failed: 0, retried: 0, queued: true,
                  message: "Email transport is not configured yet; cashier email stays queued." };
          if (ctx.input?.action === "retry-queue") return o.retryFulfillmentQueue();
          if (ctx.input?.action === "expire-sweep") return o.expireOrdersSweep();
          if (ctx.input?.action === "mark-paid" && ctx.input?.id) {
            const order = await o.adminMarkPaid(ctx.input.id, actor, actorCtx);
            return { order, message: order?.fulfillment_status === "failed"
              ? `Marked paid, but fulfillment failed: ${order.fulfillment_error ?? "unknown error"}`
              : "Marked paid and fulfilled." };
          }
          if (ctx.input?.action === "retry-fulfillment" && ctx.input?.id) {
            const order = await o.adminRetryFulfillment(ctx.input.id, actor, actorCtx);
            return { order, message: order?.fulfillment_status === "done"
              ? "Fulfillment completed."
              : `Fulfillment still failing: ${order?.fulfillment_error ?? "unknown error"}` };
          }
          if (ctx.input?.action === "cancel" && ctx.input?.id)
            return { order: await o.adminCancelOrder(ctx.input.id, actor, actorCtx),
              message: "Order cancelled. Buyer emailed." };
          if (ctx.input?.action === "reject-proof" && ctx.input?.id)
            return { order: await o.adminRejectProof(ctx.input.id, actor, actorCtx),
              message: "Proof rejected. Buyer emailed and can upload a new proof." };
          if (ctx.input?.action === "refund" && ctx.input?.id)
            return { order: await o.adminRefundOrder(ctx.input.id, actor, actorCtx),
              message: "Refunded and access revoked. Manual refund: no provider refund was sent — send the money back to the buyer manually. Buyer emailed." };
          return { orders: await o.listOrders({
            sourcePlugin: ctx.input?.source_plugin,
            status: ctx.input?.status,
            search: ctx.input?.search,
          }) };
        },
      },
    },
  } as any);
}
export default createPlugin;
