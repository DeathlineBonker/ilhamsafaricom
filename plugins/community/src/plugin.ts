import { definePlugin } from "emdash";
import {
  ADMIN_PAGES,
  CATEGORIES_ROUTE,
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
  moderationInputSchema,
  summaryInputSchema,
  tierInputSchema,
  updateInputSchema,
  validateCommunityUpdate,
} from "./rules";

const store = () => import("./store");
const feed = () => import("./feed");
const tiers = () => import("./tiers");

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
      [TIERS_ROUTE]: {
        input: tierInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: { input: unknown }) => {
          const i = tierInputSchema.parse(ctx.input);
          const t = await tiers();
          if (i.action === "update" && i.slot)
            return t.updateTier(i.slot, i);
          if (i.action === "assign" && i.slot && i.user_id)
            return t.assignTier(i.user_id, i.slot);
          if ((i.action === "override" || i.action === "revoke") && i.user_id && i.resource_type && i.resource_id)
            return t.setOverride(i.user_id, i.resource_type, i.resource_id, i.action === "override");
          return t.listTiers();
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
