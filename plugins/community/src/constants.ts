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
// Setup once (Skool pattern): the slug is fixed here and seeded once. No rename UI,
// no old-slug redirects. Name and description stay editable in the dashboard.
export const COMMUNITY_ID = "sdq";
export const COMMUNITY_SLUG = "sdq";
export const COMMUNITY_NAME = "Self Dev Quest";
export const COMMUNITY_DESCRIPTION =
  "A community for people building a normal, capable life: clear mind, honest work, steady growth.";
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
export const STAFF_ROLE = 20;
/** EmDash Editor (40): manage/publish ALL content. Henry decision
 *  2026-12-17: the classroom manager threshold is Editor, not the
 *  generic staff floor (Contributor 20 / Author 30 keep their other
 *  staff capabilities but cannot manage the classroom). */
export const EDITOR_ROLE = 40;
export const ADMIN_ROLE = 50;
// Role predicates: ONE owner, and since Kontrak D they are ONLY the
// threshold definitions capability.ts translates from — surfaces ask
// can()/canRoleNumber(), never these directly.
export const isStaffRole = (role: number | null | undefined): boolean =>
  (role ?? 0) >= STAFF_ROLE;
export const isEditorRole = (role: number | null | undefined): boolean =>
  (role ?? 0) >= EDITOR_ROLE;
export const isAdminRole = (role: number | null | undefined): boolean =>
  (role ?? 0) >= ADMIN_ROLE;
/** SQL fragments at the same thresholds, ONLY for the live EmDash
 *  users.role column (or an explicit display label) — never for the
 *  mirrored staff_role column as authority (Kontrak D: the mirror is
 *  display-only; decisions read the live role). */
export const staffRoleSql = (expr: string): string => `${expr} >= ${STAFF_ROLE}`;
export const adminRoleSql = (expr: string): string => `${expr} >= ${ADMIN_ROLE}`;
// Tier slots + rank: ONE source (C2/C3). rules.ts re-exports these so
// existing imports keep working; new code imports from here. Order IS
// the rank: standard 0 < premium 1 < vip 2; unknown/free = 0.
export const TIER_SLOTS = ["standard", "premium", "vip"] as const;
export type TierSlot = (typeof TIER_SLOTS)[number];
export const tierRank = (slot: string): number =>
  Math.max(0, TIER_SLOTS.indexOf(slot as TierSlot));
// Money label: ONE source (C3). Payment's moota.ts re-exports this.
export const formatIdr = (amount: number): string =>
  "Rp" + Math.round(amount).toLocaleString("id-ID");
