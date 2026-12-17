import { definePlugin } from "emdash";
import {
  ADMIN_PAGES,
  CATEGORIES_ROUTE,
  CLASSROOM_ROUTE,
  EVENTS_ROUTE,
  INVITES_ROUTE,
  MEMBERS_ROUTE,
  OVERVIEW_ROUTE,
  QUESTS_ROUTE,
  RESOURCES_ROUTE,
  MODERATE_ROUTE,
  MODERATION_ROUTE,
  PLUGIN_ID,
  PLUGIN_VERSION,
  SUMMARY_ROUTE,
  TIERS_ROUTE,
  UPDATE_ROUTE,
} from "./constants";
import {
  categoryInputSchema,
  classroomInputSchema,
  eventInputSchema,
  inviteInputSchema,
  membersInputSchema,
  moderationInputSchema,
  questInputSchema,
  resourceInputSchema,
  summaryInputSchema,
  tierInputSchema,
  updateInputSchema,
} from "./rules";

import { memberReadRoutes, memberReadTools, writeRoutes, writeTools } from "./mcp/tools";
import { registerCommunityPaymentHandler } from "./payment-adapter";

/** Manage handlers live in ONE place (manage-routes.ts, Tahap 4
 *  §3.1): this EmDash-admin door and the site door
 *  (POST /api/community/manage/<route>) both delegate to
 *  handleManageRoute(). What stays here is only the host door:
 *  input schema + EmDash permission per route. The dispatch
 *  re-checks the capability base gate, so a host permission can
 *  only narrow, never widen, who reaches a handler. */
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
      [SUMMARY_ROUTE]: {
        input: summaryInputSchema,
        // Assigned (category) moderators are ordinary members in EmDash;
        // handler enforces moderator/staff so they can reach Manage.
        permission: "content:read",
        request: { body: "json" },
        handler: manageRoute(SUMMARY_ROUTE),
      },
      [OVERVIEW_ROUTE]: {
        input: summaryInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: manageRoute(OVERVIEW_ROUTE),
      },
      [UPDATE_ROUTE]: {
        input: updateInputSchema,
        // Operational settings are team work (staff 20); business
        // settings are owner-only (Henry decision). Route permission
        // is the member floor; handler enforces staff + owner split.
        permission: "content:read",
        request: { body: "json" },
        handler: manageRoute(UPDATE_ROUTE),
      },
      // Moderation is Editor-level (comments:moderate): a moderator does not
      // need full plugin management to approve, hide, pin, or trust.
      [MODERATION_ROUTE]: {
        input: summaryInputSchema,
        permission: "content:read",
        request: { body: "json" },
        handler: manageRoute(MODERATION_ROUTE),
      },
      [MODERATE_ROUTE]: {
        input: moderationInputSchema,
        permission: "content:read",
        request: { body: "json" },
        handler: manageRoute(MODERATE_ROUTE),
      },
      [TIERS_ROUTE]: {
        input: tierInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: manageRoute(TIERS_ROUTE),
      },
      [INVITES_ROUTE]: {
        input: inviteInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: manageRoute(INVITES_ROUTE),
      },
      [CLASSROOM_ROUTE]: {
        input: classroomInputSchema,
        // Classroom manager = EmDash Editor (40): content:edit_any is
        // the host permission at exactly that threshold (not
        // plugins:manage Admin-50, not content:create Contributor-20).
        // Handler re-checks the classroom.manage capability so the
        // owner person passes on identity, not role alone.
        permission: "content:edit_any",
        request: { body: "json" },
        handler: manageRoute(CLASSROOM_ROUTE),
      },
      [EVENTS_ROUTE]: {
        input: eventInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: manageRoute(EVENTS_ROUTE),
      },
      [QUESTS_ROUTE]: {
        input: questInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: manageRoute(QUESTS_ROUTE),
      },
      [MEMBERS_ROUTE]: {
        input: membersInputSchema,
        permission: "content:read",
        request: { body: "json" },
        handler: manageRoute(MEMBERS_ROUTE),
      },
      [RESOURCES_ROUTE]: {
        input: resourceInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: manageRoute(RESOURCES_ROUTE),
      },
      [CATEGORIES_ROUTE]: {
        input: categoryInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: manageRoute(CATEGORIES_ROUTE),
      },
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
