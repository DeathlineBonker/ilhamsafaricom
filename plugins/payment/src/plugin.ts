import { definePlugin } from "emdash";
import { z } from "astro/zod";
import { ADMIN_PAGES, ORDERS_ROUTE, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_SCHEMA } from "./constants";
import { canRefundPaymentOrder, isPaymentTeam, resolvePaymentOwnerId, type PaymentActor } from "./api";

const orders = () => import("./orders");
// Tahap 4 §3.3: the EmDash admin door delegates to the SAME desk
// functions community Manage uses (public.ts explicit-actor door) —
// no second implementation of list/mark-paid/reject/cancel/retry/
// refund/check/test here. Dormant-gateway tests + queue ops below
// stay plugin-internal (not desk surface).
const desk = () => import("./public");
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
        // Staff floor at the route (host RBAC content:create); the
        // handler enforces payment authority from explicit flags:
        // team for daily cashier work, owner-identity-only refund.
        permission: "content:create",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const o = await orders();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          const isOwner = !!ctx.user?.id
            && ctx.user.id === (await resolvePaymentOwnerId());
          const actorCtx: PaymentActor = {
            id: ctx.user?.id ?? null,
            // Owner = explicit owner identity declared by the seller
            // (community owner_user_id). Admin is NOT owner.
            isOwner,
            isAdmin: ctx.user?.isAdmin === true,
            // Reaching this handler means the host staff floor
            // (content:create route permission) already passed, or
            // the caller is the seller-declared owner/admin.
            canMarkPaid: !!ctx.user?.id,
            canRefund: isOwner,
          };
          if (ctx.input?.action === "refund") {
            if (!canRefundPaymentOrder(actorCtx))
              throw new Error("Only the owner can refund orders.");
          } else if (!isPaymentTeam(actorCtx)) {
            throw new Error("Only payment team can manage payments/orders.");
          }
          if (ctx.email)
            o.setCashierEmailTransport((msg: any) => ctx.email.send(msg));
          const d = await desk();
          const deskActor = { ...actorCtx, id: String(actorCtx.id ?? actor) };
          if (ctx.input?.action === "check") return d.deskCheckPayments(deskActor);
          if (ctx.input?.action === "test") return d.deskTestConnection(deskActor);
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
          const emailTransport = ctx.email
            ? (msg: any) => ctx.email.send(msg) : undefined;
          if (["mark-paid", "retry-fulfillment", "cancel", "reject-proof", "refund"]
              .includes(ctx.input?.action) && ctx.input?.id)
            return d.deskOrderAction(deskActor, ctx.input.action, ctx.input.id,
              { emailTransport });
          return d.deskListOrders(deskActor, {
            sourcePlugin: ctx.input?.source_plugin,
            status: ctx.input?.status,
            search: ctx.input?.search,
          });
        },
      },
    },
  } as any);
}
export default createPlugin;
