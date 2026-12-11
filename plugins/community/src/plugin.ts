import { definePlugin } from "emdash";
import {
  ADMIN_PAGES,
  CATEGORIES_ROUTE,
  MODERATE_ROUTE,
  MODERATION_ROUTE,
  PLUGIN_ID,
  PLUGIN_VERSION,
  SUMMARY_ROUTE,
  UPDATE_ROUTE,
} from "./constants";
import {
  categoryInputSchema,
  moderationInputSchema,
  summaryInputSchema,
  updateInputSchema,
  validateCommunityUpdate,
} from "./rules";

const store = () => import("./store");
const feed = () => import("./feed");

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
      // Moderation is Editor-level (comments:moderate): a moderator does not
      // need full plugin management to approve, hide, pin, or trust.
      [MODERATION_ROUTE]: {
        input: summaryInputSchema,
        permission: "comments:moderate",
        request: { body: "json" },
        handler: async () => (await feed()).moderationQueue(),
      },
      [MODERATE_ROUTE]: {
        input: moderationInputSchema,
        permission: "comments:moderate",
        request: { body: "json" },
        handler: async (ctx: { input: unknown }) => {
          const i = moderationInputSchema.parse(ctx.input);
          return (await feed()).moderate(i.action, i.target_type, i.target_id);
        },
      },
      [CATEGORIES_ROUTE]: {
        input: categoryInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: { input: unknown }) => {
          const i = categoryInputSchema.parse(ctx.input);
          const f = await feed();
          if (i.action === "create" && i.label) return f.createCategory(i.label);
          if (i.action === "delete" && i.id) return f.deleteCategory(i.id);
          return f.listCategories();
        },
      },
    },
  } as never);
}
export default createPlugin;
