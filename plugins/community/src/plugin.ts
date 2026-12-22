import { definePlugin } from "emdash";
import { takeLastDeliveryMessageId } from "../../mailketing/src/door";
import {
  createCronSelfHeal, pipelineTransport, registerCronOnActivate,
  runCronStepLoud,
} from "../../../src/lib/email-outbox";
import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION } from "./constants";
import { MANAGE_ROUTE_REGISTRY, type ManageRouteDef } from "./manage-routes";
import { registerCommunityPaymentHandler } from "./payment-adapter";

export const COMMUNITY_CRON_NAME = "email-outbox-drain";
const CRON_SCHEDULE = "* * * * *";

// Cron self-heal + pipeline transport are the shared engine's
// (src/lib/email-outbox.ts); this host only declares its identity.
export const ensureCommunityCronRegistered = createCronSelfHeal({
  pluginId: PLUGIN_ID,
  taskName: COMMUNITY_CRON_NAME,
  schedule: CRON_SCHEDULE,
  label: "community",
  failureHint: "email drain/reminders/transitions will not run",
});

/** Manage has ONE door: the site route, Better Auth viewer +
 *  membership role. The EmDash plugin host registers no Manage
 *  routes and no community MCP tools. */

const sweepLoud = (name: string, run: () => Promise<unknown>) =>
  runCronStepLoud("community", name, run);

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
        await registerCronOnActivate(ctx, {
          taskName: COMMUNITY_CRON_NAME, schedule: CRON_SCHEDULE, label: "community",
        });
      },
      cron: {
        // Below the 60s tick; the shared engine's drain budget
        // (last start 32s + 12s send cap = 44s worst case) fits
        // inside it with room for the non-email sweeps.
        timeout: 50_000,
        handler: async (event: any, ctx: any) => {
          if (event?.name !== COMMUNITY_CRON_NAME) return;
          const { drainOutbox, sweepDailySummary, sweepEventReminders, sweepTierExpiryReminders } = await import("./email");
          // Non-email sweeps run whether or not an email provider is
          // selected: plan transitions and retention must not die with
          // the transport (kontrak §3.1). Each isolated, failures loud.
          await sweepLoud("plan-transitions", async () =>
            (await import("./tiers")).sweepPlanTransitions());
          await sweepLoud("tier-expiry-reminders", () => sweepTierExpiryReminders());
          await sweepLoud("event-reminders", () => sweepEventReminders());
          if (ctx.email) {
            const drained = await drainOutbox(pipelineTransport(ctx, takeLastDeliveryMessageId));
            if (drained && (drained.sent || drained.failed || drained.retried))
              console.log(JSON.stringify({ event: "email-outbox-drain", scope: "community", ...drained }));
          } else {
            console.error(
              "[community] email provider unavailable (ctx.email absent): outbox drain skipped, non-email sweeps still ran. Select Mailketing in Settings > Email.",
            );
          }
          // Daily summary (Batch 3): after the drain so it can never
          // starve mandatory mail; bounded per minute, due only
          // at/after 07:00 Asia/Makassar (catch-up same day).
          await sweepLoud("daily-summary", async () => {
            const queued = await sweepDailySummary();
            if (queued) console.log(JSON.stringify(
              { event: "daily-summary", scope: "community", queued }));
          });
          // A0 retention: hourly (minute 0), bounded batches, counts
          // logged so queue/size trends are measured, not guessed.
          if (new Date().getUTCMinutes() === 0) {
            const pruned = await (await import("./retention")).sweepRetention().catch((err: unknown) => {
              console.error("[community] cron sweep failed: retention:", err instanceof Error ? err.message : err);
              return null;
            });
            if (pruned) console.log(JSON.stringify({ event: "retention", scope: "community", pruned }));
          }
          // Orphan media cleanup (contract 2026-12-22): daily at
          // 19:00 UTC (03:00 Asia/Makassar), after the retention
          // sweep. Idempotent and grace-protected (uploads.ts:
          // 7 days + full reference scan incl. rules_pt), so a run
          // cut by the cron timeout leaves the rest for tomorrow
          // instead of deleting anything referenced.
          const now = new Date();
          if (now.getUTCHours() === 19 && now.getUTCMinutes() === 0) {
            await sweepLoud("orphan-media-cleanup", async () => {
              const out = await (await import("./uploads")).cleanupOrphanUploads();
              console.log(JSON.stringify(
                { event: "orphan-media-cleanup", scope: "community", ...out }));
            });
          }
        },
      },
    },
  } as never);
}
export default createPlugin;
