import { definePlugin } from "emdash";
import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_KEYS, SETTINGS_SCHEMA } from "./constants";
import { sendViaMailketing } from "./mailer";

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
        handler: async (event: any, ctx: any) => {
          // Credentials come from the Mailketing dashboard in the admin
          // (plugin settings in the options table). No env secrets.
          const token =
            (await ctx.settings?.get?.(SETTINGS_KEYS.apiToken)) || "";
          const defaultFrom =
            (await ctx.settings?.get?.(SETTINGS_KEYS.fromEmail)) || "";
          const defaultName =
            (await ctx.settings?.get?.(SETTINGS_KEYS.fromName)) ||
            "Ilham Safari";

          const fetchFn = ctx.http ? (url: string | URL | Request, init?: RequestInit) => ctx.http.fetch(url, init) : fetch;

          const result = await sendViaMailketing(event.message, {
            apiToken: token,
            defaultFromEmail: defaultFrom,
            defaultFromName: defaultName,
            fetchFn,
          });

          return { remoteMessageId: result.messageId };
        },
      },
    },
  } as any);
}

export default createPlugin;
