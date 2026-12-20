import { definePlugin } from "emdash";
import { siteConfig } from "../../../site.config";
import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_KEYS, SETTINGS_SCHEMA } from "./constants";
import { sendViaMailketing } from "./mailer";

// The one transport door: every email in the system — community and
// payment outbox drains (ctx.email.send), Manage sends, the admin test
// email and authenticated site routes (locals.emdash.email) — reaches
// Mailketing only through this exclusive email:deliver hook. The single
// declared exception is sendSiteEmail() in ./index.ts for anonymous host
// routes, where EmDash's middleware exposes no pipeline in locals.
export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    capabilities: ["hooks.email-transport:register", "network:request"],
    allowedHosts: ["api.mailketing.co.id"],
    admin: {
      pages: [...ADMIN_PAGES],
      settingsSchema: SETTINGS_SCHEMA,
    },
    hooks: {
      "email:deliver": {
        exclusive: true,
        // Above the mailer's 10s fetch abort, below the 60s cron tick:
        // a hung Mailketing API fails as a send error, never as a hook
        // timeout race that could duplicate a delivery.
        timeout: 15_000,
        handler: async (event: any, ctx: any) => {
          // Credentials come from the Mailketing dashboard in the admin
          // (plugin settings in the options table). No env secrets.
          // Missing token/sender throws in the mailer — a visible send
          // failure, never a silent drop.
          const token =
            (await ctx.settings?.get?.(SETTINGS_KEYS.apiToken)) || "";
          const defaultFrom =
            (await ctx.settings?.get?.(SETTINGS_KEYS.fromEmail)) || "";
          const defaultName =
            (await ctx.settings?.get?.(SETTINGS_KEYS.fromName)) ||
            siteConfig.mailFromName;

          const fetchFn = ctx.http ? (url: string | URL | Request, init?: RequestInit) => ctx.http.fetch(url, init) : fetch;

          const result = await sendViaMailketing(event.message, {
            apiToken: token,
            defaultFromEmail: defaultFrom,
            defaultFromName: defaultName,
            fetchFn,
          });

          // messageId only, never recipient/body: enough to trace the
          // delivery in Mailketing, nothing private in logs. The
          // pipeline discards this return value today; the mailer also
          // records it for takeLastDeliveryMessageId() consumers.
          ctx.log?.info?.("mailketing delivered", {
            source: event.source ?? null,
            messageId: result.messageId ?? null,
          });
          return { remoteMessageId: result.messageId, messageId: result.messageId };
        },
      },
    },
  } as any);
}

export default createPlugin;
