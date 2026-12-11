import { definePlugin } from "emdash";
import {
  ADMIN_PAGES,
  CATEGORIES_ROUTE,
  INVITES_ROUTE,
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
  inviteInputSchema,
  moderationInputSchema,
  summaryInputSchema,
  tierInputSchema,
  updateInputSchema,
  validateCommunityUpdate,
} from "./rules";

const store = () => import("./store");
const feed = () => import("./feed");
const tiers = () => import("./tiers");
const invites = () => import("./invites");

export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    capabilities: ["email:send"],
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
      [INVITES_ROUTE]: {
        input: inviteInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = inviteInputSchema.parse(ctx.input);
          const inv = await invites();
          if (i.action === "revoke" && i.id) return inv.revokeInvite(i.id);
          if (i.action === "create" || i.action === "email") {
            const created = await inv.createInvite({
              tier: i.tier ?? "standard",
              email: i.action === "email" ? i.email : undefined,
              max_uses: i.max_uses,
            });
            if (i.action === "email" && i.email) {
              if (!ctx.email) throw new Error("Email is not configured yet. Set up Mailketing first.");
              const link = ctx.url(`/community/sdq/join?invite=${created.code}`);
              await ctx.email.send({
                to: i.email,
                subject: "You're invited to Self Dev Quest",
                text: `Join Self Dev Quest: ${link}`,
                html: `<p>You're invited to <strong>Self Dev Quest</strong>.</p><p><a href="${link}">JOIN NOW</a></p>`,
              });
            }
            return inv.listInvites();
          }
          return inv.listInvites();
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
