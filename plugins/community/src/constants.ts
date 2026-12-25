import { siteConfig } from "../../../site.config";

// Plain shared values only; plugin.ts runs in the Worker and never imports index.ts.
// Slice 1 (entry & identity): one community, slug locked at setup, English only.
export const PLUGIN_ID = "community";
export const PLUGIN_VERSION = "0.2.0";
export const ADMIN_PAGES = [{ path: "/community", label: "Community", icon: "users" }] as const;
export const SUMMARY_ROUTE = "summary";
export const UPDATE_ROUTE = "update";
export const MODERATION_ROUTE = "moderation";
export const MODERATE_ROUTE = "moderate";
export const CATEGORIES_ROUTE = "categories";
export const TIERS_ROUTE = "tiers";
export const INVITES_ROUTE = "invites";
export const CLASSROOM_ROUTE = "classroom";
export const MEMBERS_ROUTE = "members";
export const OVERVIEW_ROUTE = "overview";
export const EVENTS_ROUTE = "events";
export const QUESTS_ROUTE = "quests";
export const RESOURCES_ROUTE = "resources";
export const ANALYTICS_ROUTE = "analytics";
// Setup once (Skool pattern): the slug is fixed here and seeded once. No rename UI,
// no old-slug redirects. Name and description stay editable in the dashboard.
// Identity values live in site.config.ts (one owner); these are
// re-exports so existing importers keep one door. The DB community
// row (Manage name/description) wins at runtime where surfaces read
// it; config is the default/seed.
export const COMMUNITY_ID = siteConfig.community.id;
export const COMMUNITY_SLUG = siteConfig.community.slug;
export const COMMUNITY_NAME = siteConfig.community.name;
export const COMMUNITY_DESCRIPTION = siteConfig.community.description;
export const COMMUNITY_PATH = `/community/${COMMUNITY_SLUG}`;
// Gate Stage 4: canonical classroom URLs (copy-link + prev/next + mentions
// later all build from these, never hand-assembled strings).
export const coursePath = (courseId: string) =>
  `${COMMUNITY_PATH}/classroom/${encodeURIComponent(courseId)}`;
export const modulePath = (courseId: string, moduleId: string) =>
  `${coursePath(courseId)}?module=${encodeURIComponent(moduleId)}`;
export const postPath = (slugOrId: string) =>
  `${COMMUNITY_PATH}/feed/${encodeURIComponent(slugOrId)}`;
export const lessonPath = (courseId: string, lessonId: string) =>
  `${coursePath(courseId)}?lesson=${encodeURIComponent(lessonId)}`;
export const SUBSCRIBER_ROLE = 10;
/** Community Moderator (global, membership role) threshold. */
export const MODERATOR_ROLE = 20;
/** Community Editor (40): classroom + quest + calendar + content
 *  (Henry 2026-12-20 four-role model). Moderators cannot manage
 *  classroom/quest creation. */
export const EDITOR_ROLE = 40;
/** EmDash CMS Admin threshold ONLY (separate door); also the
 *  internal numeric value for the community Owner. There is no
 *  community Admin role. */
export const ADMIN_ROLE = 50;
/** SQL fragments at the staff/admin thresholds, ONLY for the live
 *  EmDash users.role column. Surfaces ask can()/canRoleNumber(). */
export const staffRoleSql = (expr: string): string => `${expr} >= ${MODERATOR_ROLE}`;
export const adminRoleSql = (expr: string): string => `${expr} >= ${ADMIN_ROLE}`;
// Tier slots + rank: ONE source (C2/C3). Order IS
// the rank: standard 0 < premium 1 < vip 2; unknown/free = 0.
export const TIER_SLOTS = ["standard", "premium", "vip"] as const;
export type TierSlot = (typeof TIER_SLOTS)[number];
export const tierRank = (slot: string): number =>
  Math.max(0, TIER_SLOTS.indexOf(slot as TierSlot));
// Money label formatIdr: ONE owner src/lib/format.ts (mega D2).
