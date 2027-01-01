import { definePlugin } from "emdash";
import {
  createCronSelfHeal, registerCronOnActivate, runCronStepLoud,
} from "../../../src/lib/email-outbox";
import { PLUGIN_ID, PLUGIN_VERSION, PROVIDER_HOSTS } from "./constants";

// Back-office only: no EmDash admin page. Cron drains the
// distribution outbox and sweeps retention. Settings are filled
// through the owner door in public.ts (empty IDs = fully off).
export const ANALYTICS_CRON_NAME = "analytics-dispatch";
const CRON_SCHEDULE = "* * * * *";
export const ensureAnalyticsCronRegistered = createCronSelfHeal({
  pluginId: PLUGIN_ID,
  taskName: ANALYTICS_CRON_NAME,
  schedule: CRON_SCHEDULE,
  label: "analytics",
  failureHint: "analytics distribution/retention will not run",
});
const stepLoud = (name: string, run: () => Promise<unknown>) =>
  runCronStepLoud("analytics", name, run);

export function createPlugin() {
  void ensureAnalyticsCronRegistered();
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    capabilities: ["network:request"],
    allowedHosts: PROVIDER_HOSTS,
    hooks: {
      "plugin:activate": async (_event: unknown, ctx: any) => {
        await registerCronOnActivate(ctx, {
          taskName: ANALYTICS_CRON_NAME, schedule: CRON_SCHEDULE,
          label: "analytics",
        });
      },
      cron: {
        timeout: 50_000,
        handler: async (event: any) => {
          if (event?.name !== ANALYTICS_CRON_NAME) return;
          const pub = await import("./public");
          await stepLoud("dispatch", () => pub.dispatchOutbox());
          if (new Date().getUTCMinutes() === 0) {
            const store = await import("./store");
            await stepLoud("retention", () => store.retentionSweep());
          }
        },
      },
    },
  } as any);
}
export default createPlugin;
