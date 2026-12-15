import { definePlugin } from "emdash";
import { z } from "astro/zod";
import { ADMIN_PAGES, ORDERS_ROUTE, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_SCHEMA } from "./constants";
import { isPaymentAdmin } from "./api";

const orders = () => import("./orders");
const input = z.object({
  action: z.enum([
    "list", "check", "mark-paid", "retry-fulfillment", "cancel", "refund", "reject-proof",
    "test", "test-xendit", "test-mayar", "test-stripe", "test-singapay",
  ]).default("list"),
  id: z.string().max(80).optional(),
});

export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    capabilities: ["network:request"],
    allowedHosts: ["app.moota.co", "api.xendit.co", "api.mayar.id", "api.mayar.io", "api.stripe.com", "payment-b2b.singapay.id", "sandbox-payment-b2b.singapay.id"],
    admin: { pages: [...ADMIN_PAGES], settingsSchema: SETTINGS_SCHEMA },
    routes: {
      [ORDERS_ROUTE]: {
        input,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const o = await orders();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          // Payment is a site-level surface: EmDash admin role, not any
          // selling plugin's owner/staff concept.
          if (!isPaymentAdmin(ctx.user))
            throw new Error("Only an EmDash admin can manage payments/orders");
          if (ctx.input?.action === "check") return o.checkPayments();
          if (ctx.input?.action === "test") return o.testConnection();
          if (ctx.input?.action === "test-xendit") return o.testXenditConnection();
          if (ctx.input?.action === "test-mayar") return o.testMayarConnection();
          if (ctx.input?.action === "test-stripe") return o.testStripeConnection();
          if (ctx.input?.action === "test-singapay") return o.testSingaPayConnection();
          if (ctx.input?.action === "mark-paid" && ctx.input?.id) {
            const order = await o.adminMarkPaid(ctx.input.id, actor);
            return { order, message: order?.fulfillment_status === "failed"
              ? `Marked paid, but fulfillment failed: ${order.fulfillment_error ?? "unknown error"}`
              : "Marked paid and fulfilled." };
          }
          if (ctx.input?.action === "retry-fulfillment" && ctx.input?.id) {
            const order = await o.adminRetryFulfillment(ctx.input.id, actor);
            return { order, message: order?.fulfillment_status === "done"
              ? "Fulfillment completed."
              : `Fulfillment still failing: ${order?.fulfillment_error ?? "unknown error"}` };
          }
          if (ctx.input?.action === "cancel" && ctx.input?.id)
            return { order: await o.adminCancelOrder(ctx.input.id, actor), message: "Order cancelled." };
          if (ctx.input?.action === "reject-proof" && ctx.input?.id)
            return { order: await o.adminRejectProof(ctx.input.id, actor),
              message: "Proof rejected. Buyer emailed and can upload a new proof." };
          if (ctx.input?.action === "refund" && ctx.input?.id)
            return { order: await o.adminRefundOrder(ctx.input.id, actor),
              message: "Refunded and access revoked. No provider refund was sent — send the money back to the buyer." };
          return { orders: await o.listOrders() };
        },
      },
    },
  } as any);
}
export default createPlugin;
