import { definePlugin } from "emdash";
import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION } from "./constants";
import { MANAGE_ROUTE_REGISTRY, type ManageRouteDef } from "./manage-routes";
import { memberReadRoutes, memberReadTools, writeRoutes, writeTools } from "./mcp/tools";
import { registerCommunityPaymentHandler } from "./payment-adapter";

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
      sendEmail: ctx.email ? (msg) => ctx.email.send(msg) : undefined,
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

export function createPlugin() {
  // THE one declarative seller registration on the payment cashier
  // (contract §4.2): onPaid/onRefund/onProofRejected declared here at
  // plugin activation, nowhere else. Payment owns order/proof/email.
  registerCommunityPaymentHandler();
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    capabilities: ["email:send"],
    admin: { pages: [...ADMIN_PAGES] },
    hooks: {
      // Email outbox drain: Mailketing sends one recipient per call, so
      // broadcasts queue and this cron sends a bounded batch each minute.
      "plugin:activate": async (_event: unknown, ctx: any) => {
        await ctx.cron?.schedule?.("email-outbox-drain", { schedule: "* * * * *" });
      },
      cron: async (event: any, ctx: any) => {
        if (event?.name !== "email-outbox-drain" || !ctx.email) return;
        const { drainOutbox, sweepTierExpiryReminders } = await import("./email");
        // One-plan transitions (pending due / grace ended) materialize
        // here every minute; reads also resolve them lazily/SQL-side.
        await (await import("./tiers")).sweepPlanTransitions().catch(()=>0);
        await sweepTierExpiryReminders().catch(()=>0);
        const { sweepEventReminders } = await import("./email");
        await sweepEventReminders().catch(()=>0);
        await drainOutbox((msg) => ctx.email.send(msg));
        // A0 retention: hourly (minute 0), bounded batches, counts
        // logged so queue/size trends are measured, not guessed.
        if (new Date().getUTCMinutes() === 0) {
          const pruned = await (await import("./retention")).sweepRetention().catch(() => null);
          if (pruned) console.log(JSON.stringify({ event: "retention", scope: "community", pruned }));
        }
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
