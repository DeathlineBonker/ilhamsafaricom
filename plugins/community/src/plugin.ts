import { definePlugin } from "emdash";
import {
  ADMIN_PAGES,
  EMAIL_INVITE_ROUTE,
  INVITE_CREATE_ROUTE,
  INVITE_REVOKE_ROUTE,
  MEMBERS_LIST_ROUTE,
  MEMBER_SET_TIER_ROUTE,
  OVERRIDE_GRANT_ROUTE,
  OVERRIDE_REVOKE_ROUTE,
  PLUGIN_ID,
  PLUGIN_VERSION,
  SETTING_COMMUNITY_DESCRIPTION,
  SETTING_COMMUNITY_NAME,
  SETTING_VISIBILITY,
  SETTINGS_UPDATE_ROUTE,
  SUMMARY_ROUTE,
  TAB_UPDATE_ROUTE,
  TIER_UPSERT_ROUTE,
} from "./constants";
import {
  emailInviteInputSchema,
  inviteCreateInputSchema,
  inviteRevokeInputSchema,
  membersListInputSchema,
  memberSetTierInputSchema,
  normalizeEmail,
  overrideGrantInputSchema,
  overrideRevokeInputSchema,
  settingsUpdateInputSchema,
  summaryInputSchema,
  tabUpdateInputSchema,
  tierUpsertInputSchema,
} from "./rules";
import {
  countMembers,
  createInvite,
  getSettings,
  grantOverride,
  listInvites,
  listMembers,
  listOverrides,
  listTabs,
  listTiers,
  markInviteSent,
  revokeInvite,
  revokeOverride,
  setMemberTier,
  setSetting,
  updateTab,
  upsertTier,
} from "./store";

interface RouteContext {
  input: unknown;
  request: Request;
  user?: { id?: string; email?: string };
  email?: {
    send(message: { to: string; subject: string; text: string; html?: string }): Promise<void>;
  };
}
const read = (ctx: unknown) => ctx as RouteContext;
const actorOf = (ctx: RouteContext) => ctx.user?.id ?? ctx.user?.email ?? "admin";

const DAY_MS = 24 * 60 * 60 * 1000;

async function summary() {
  const [settings, memberCount, tiers, tabs, invites, overrides] = await Promise.all([
    getSettings(),
    countMembers(),
    listTiers(),
    listTabs(),
    listInvites(),
    listOverrides(),
  ]);
  return { settings, memberCount, tiers, tabs, invites, overrides };
}

export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    // email:send grants ctx.email for email invites; undefined when no
    // email provider (Mailketing) is configured yet.
    capabilities: ["email:send"],
    admin: { pages: [...ADMIN_PAGES] },
    routes: {
      [SUMMARY_ROUTE]: {
        input: summaryInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async () => summary(),
      },
      [SETTINGS_UPDATE_ROUTE]: {
        input: settingsUpdateInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async (ctx: unknown) => {
          const input = read(ctx).input as {
            visibility?: string;
            communityName?: string;
            communityDescription?: string;
          };
          if (input.visibility !== undefined) await setSetting(SETTING_VISIBILITY, input.visibility);
          if (input.communityName !== undefined) {
            await setSetting(SETTING_COMMUNITY_NAME, input.communityName);
          }
          if (input.communityDescription !== undefined) {
            await setSetting(SETTING_COMMUNITY_DESCRIPTION, input.communityDescription);
          }
          return { settings: await getSettings() };
        },
      },
      [TIER_UPSERT_ROUTE]: {
        input: tierUpsertInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async (ctx: unknown) => ({
          tier: await upsertTier(read(ctx).input as Parameters<typeof upsertTier>[0]),
        }),
      },
      [TAB_UPDATE_ROUTE]: {
        input: tabUpdateInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async (ctx: unknown) => ({
          tab: await updateTab(read(ctx).input as Parameters<typeof updateTab>[0]),
        }),
      },
      [MEMBERS_LIST_ROUTE]: {
        input: membersListInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async () => ({ members: await listMembers() }),
      },
      [MEMBER_SET_TIER_ROUTE]: {
        input: memberSetTierInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async (ctx: unknown) => {
          const input = read(ctx).input as { userId: string; tierId: string };
          return { updated: await setMemberTier(input.userId, input.tierId) };
        },
      },
      [OVERRIDE_GRANT_ROUTE]: {
        input: overrideGrantInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async (ctx: unknown) => {
          const c = read(ctx);
          const input = c.input as { userId: string; targetType: string; targetId: string };
          return { override: await grantOverride({ ...input, grantedBy: actorOf(c) }) };
        },
      },
      [OVERRIDE_REVOKE_ROUTE]: {
        input: overrideRevokeInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async (ctx: unknown) => ({
          revoked: await revokeOverride((read(ctx).input as { id: string }).id),
        }),
      },
      [INVITE_CREATE_ROUTE]: {
        input: inviteCreateInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async (ctx: unknown) => {
          const c = read(ctx);
          const input = c.input as {
            tierId: string;
            maxUses?: number | null;
            expiresInDays?: number | null;
          };
          const invite = await createInvite({
            tierId: input.tierId,
            maxUses: input.maxUses ?? null,
            expiresAt: input.expiresInDays ? Date.now() + input.expiresInDays * DAY_MS : null,
            createdBy: actorOf(c),
          });
          return { invite };
        },
      },
      [INVITE_REVOKE_ROUTE]: {
        input: inviteRevokeInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async (ctx: unknown) => ({
          revoked: await revokeInvite((read(ctx).input as { id: string }).id),
        }),
      },
      [EMAIL_INVITE_ROUTE]: {
        input: emailInviteInputSchema, permission: "plugins:manage", request: { body: "json" },
        handler: async (ctx: unknown) => {
          const c = read(ctx);
          const input = c.input as { email: string; tierId: string };
          const email = normalizeEmail(input.email);
          // The invite is created first and kept even if sending fails, so
          // the admin can copy the link manually.
          const invite = await createInvite({
            tierId: input.tierId,
            email,
            maxUses: 1,
            createdBy: actorOf(c),
          });
          const origin = new URL(c.request.url).origin;
          const joinUrl = `${origin}/daftar?invite=${invite.code}`;
          const settings = await getSettings();
          if (!c.email) {
            return {
              invite,
              sent: false,
              error:
                "Provider email belum terkonfigurasi (Mailketing). Undangan dibuat, kirim linknya manual.",
              joinUrl,
            };
          }
          try {
            await c.email.send({
              to: email,
              subject: `Undangan bergabung ke ${settings.communityName}`,
              text: [
                `Kamu diundang bergabung ke ${settings.communityName}.`,
                "",
                `JOIN NOW: ${joinUrl}`,
                "",
                "Masuk dengan email ini agar tier undanganmu aktif.",
              ].join("\n"),
              html: [
                `<p>Kamu diundang bergabung ke ${settings.communityName}.</p>`,
                `<p><a href="${joinUrl}">JOIN NOW</a></p>`,
                `<p>Masuk dengan email ini agar tier undanganmu aktif.</p>`,
              ].join(""),
            });
            await markInviteSent(invite.id);
            return { invite: { ...invite, sentAt: Date.now() }, sent: true, joinUrl };
          } catch (error) {
            return {
              invite,
              sent: false,
              error: error instanceof Error ? error.message : "Email gagal terkirim.",
              joinUrl,
            };
          }
        },
      },
    },
  } as any);
}
export default createPlugin;
