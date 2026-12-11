import { definePlugin } from "emdash";
import {
  ADMIN_PAGES,
  PLUGIN_ID,
  PLUGIN_VERSION,
  SUMMARY_ROUTE,
  UPDATE_ROUTE,
} from "./constants";
import { summaryInputSchema, updateInputSchema, validateCommunityUpdate } from "./rules";

const store = () => import("./store");

export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    admin: { pages: [...ADMIN_PAGES] },
    routes: {
      [SUMMARY_ROUTE]: {
        input: summaryInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async () => (await store()).getSummary(),
      },
      [UPDATE_ROUTE]: {
        input: updateInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: { input: unknown }) => {
          const update = validateCommunityUpdate(ctx.input);
          return (await store()).updateCommunity(update);
        },
      },
    },
  } as never);
}
export default createPlugin;
