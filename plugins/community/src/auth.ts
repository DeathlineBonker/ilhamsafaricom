// Server helpers for community pages. Framework-light: pages pass plain
// { locals, cookies, url } objects shaped like Astro's, no astro imports.
import { INVITE_COOKIE_NAME } from "./constants";
import { canAccess } from "./entitlement";
import type { CommunitySettings, TabRecord } from "./rules";
import {
  countMembers,
  getMemberContext,
  getSettings,
  listTabs,
  redeemInvite,
  type CommunityUser,
  type MemberContext,
  type RedeemInviteResult,
} from "./store";

export interface PageCookies {
  get(name: string): { value: string } | undefined;
  set(name: string, value: string, options?: Record<string, unknown>): void;
  delete(name: string, options?: Record<string, unknown>): void;
}

export interface PageContextInput {
  locals: { user?: unknown };
  cookies: PageCookies;
  url: URL;
}

export interface CommunityPageContext {
  user: CommunityUser | null;
  settings: CommunitySettings;
  memberCount: number;
  tabs: TabRecord[];
  member: MemberContext | null;
  inviteResult: RedeemInviteResult | null;
  canAccessTab(tab: TabRecord): boolean;
}

function readUser(locals: { user?: unknown }): CommunityUser | null {
  const user = locals.user as
    | { id?: unknown; email?: unknown; name?: unknown; role?: unknown }
    | undefined;
  if (!user || typeof user.id !== "string" || typeof user.email !== "string") return null;
  return {
    id: user.id,
    email: user.email,
    name: typeof user.name === "string" ? user.name : null,
    role: typeof user.role === "number" ? user.role : undefined,
  };
}

/**
 * Resolves everything a community page needs. For an authenticated user this
 * ensures membership (team included) and redeems a pending invite cookie
 * exactly once, clearing it after the attempt either way.
 */
export async function getCommunityContext(
  input: PageContextInput,
): Promise<CommunityPageContext> {
  const user = readUser(input.locals);
  const [settings, memberCount, tabs] = await Promise.all([
    getSettings(),
    countMembers(),
    listTabs(),
  ]);

  let member: MemberContext | null = null;
  let inviteResult: RedeemInviteResult | null = null;
  if (user) {
    const inviteCode = input.cookies.get(INVITE_COOKIE_NAME)?.value;
    if (inviteCode) {
      inviteResult = await redeemInvite(inviteCode, user);
      input.cookies.delete(INVITE_COOKIE_NAME, { path: "/" });
    }
    member = await getMemberContext(user);
  }

  return {
    user,
    settings,
    memberCount,
    tabs,
    member,
    inviteResult,
    canAccessTab(tab: TabRecord): boolean {
      if (!member) return false;
      return canAccess(
        {
          tierRank: member.tier?.rank ?? 0,
          level: member.membership.level,
          status: member.membership.status,
        },
        { minTierRank: tab.minTierRank, targetType: "tab", targetId: tab.id },
        member.overrides,
      );
    },
  };
}

export type TabAccessState = "ok" | "login" | "locked" | "missing";

/**
 * Decides what a tab page shows: the surface, a login redirect, a locked
 * notice, or missing (tab disabled/unknown). Feed is readable by visitors
 * only in public visibility mode; every other tab needs a member whose tier
 * (or override) grants access.
 */
export function tabAccessState(ctx: CommunityPageContext, slug: string): TabAccessState {
  const tab = ctx.tabs.find((candidate) => candidate.slug === slug);
  if (!tab || !tab.enabled) return "missing";
  if (!ctx.user) {
    return slug === "feed" && ctx.settings.visibility === "public" ? "ok" : "login";
  }
  return ctx.canAccessTab(tab) ? "ok" : "locked";
}
