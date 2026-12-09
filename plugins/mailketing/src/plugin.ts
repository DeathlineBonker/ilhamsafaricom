import { definePlugin } from "emdash";
import { PLUGIN_ID, PLUGIN_VERSION } from "./constants";
import { sendViaMailketing } from "./mailer";

export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    capabilities: ["hooks.email-transport:register", "network:request"],
    allowedHosts: ["api.mailketing.co.id"],
    hooks: {
      "email:deliver": {
        exclusive: true,
        handler: async (event: any, ctx: any) => {
          const env = (typeof process !== "undefined" ? process.env : {}) as Record<string, string | undefined>;
          const token =
            env.MAILKETING_API_TOKEN ||
            ctx.env?.MAILKETING_API_TOKEN ||
            (await ctx.kv?.get?.("mailketing:api_token")) ||
            "";

          const defaultFrom =
            env.MAILKETING_FROM_EMAIL ||
            ctx.env?.MAILKETING_FROM_EMAIL ||
            "";

          const defaultName =
            env.MAILKETING_FROM_NAME ||
            ctx.env?.MAILKETING_FROM_NAME ||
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
