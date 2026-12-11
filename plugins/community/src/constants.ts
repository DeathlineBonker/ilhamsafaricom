// Plain shared values only; plugin.ts runs in the Worker and never imports index.ts.
export const PLUGIN_ID = "community";
export const PLUGIN_VERSION = "0.1.0";
export const ADMIN_PAGES = [{ path: "/community", label: "Community", icon: "users" }] as const;

// Admin management routes (permission plugins:manage). Moderation routes arrive in Fase 3.
export const SUMMARY_ROUTE = "summary";
export const SETTINGS_UPDATE_ROUTE = "settings-update";
export const TIER_UPSERT_ROUTE = "tier-upsert";
export const TAB_UPDATE_ROUTE = "tab-update";
export const MEMBERS_LIST_ROUTE = "members-list";
export const MEMBER_SET_TIER_ROUTE = "member-set-tier";
export const OVERRIDE_GRANT_ROUTE = "override-grant";
export const OVERRIDE_REVOKE_ROUTE = "override-revoke";
export const INVITE_CREATE_ROUTE = "invite-create";
export const INVITE_REVOKE_ROUTE = "invite-revoke";
export const EMAIL_INVITE_ROUTE = "email-invite";

// Member entry (native EmDash auth, no password).
export const GOOGLE_OAUTH_START_PATH = "/_emdash/api/auth/oauth/google";
export const MAGIC_LINK_SEND_PATH = "/_emdash/api/auth/magic-link/send";
export const INVITE_COOKIE_NAME = "community_invite";
export const INVITE_COOKIE_MAX_AGE_SECONDS = 3600;

// EmDash role levels that matter to the community gates.
export const ROLE_SUBSCRIBER = 10;
export const ROLE_STAFF_MIN = 20;

export const VISIBILITY_PUBLIC = "public";
export const VISIBILITY_PRIVATE = "private";

export const SETTING_VISIBILITY = "visibility";
export const SETTING_COMMUNITY_NAME = "community_name";
export const SETTING_COMMUNITY_DESCRIPTION = "community_description";

export const DEFAULT_COMMUNITY_NAME = "Self Dev Quest";
export const DEFAULT_TIER_ID = "free";
export const DEFAULT_TIER_NAME = "Free";

// Starter tabs, seeded as data. Admin can relabel, reorder, gate, or disable them.
export const TAB_SEEDS = [
  { id: "feed", slug: "feed", label: "Feed", sortOrder: 1 },
  { id: "classroom", slug: "classroom", label: "Classroom", sortOrder: 2 },
  { id: "calendar", slug: "calendar", label: "Calendar", sortOrder: 3 },
  { id: "members", slug: "members", label: "Members", sortOrder: 4 },
  { id: "leaderboard", slug: "leaderboard", label: "Leaderboard", sortOrder: 5 },
] as const;

export const MEMBERSHIP_STATUS_ACTIVE = "active";
export const MEMBERSHIP_STATUS_MUTED = "muted";
export const MEMBERSHIP_STATUS_BANNED = "banned";

export const OVERRIDE_TARGET_TAB = "tab";
export const OVERRIDE_TARGET_COURSE = "course";
export const OVERRIDE_TARGET_EVENT = "event";

// Stable error codes returned by invite redemption.
export const INVITE_ERROR_NOT_FOUND = "invite_not_found";
export const INVITE_ERROR_INACTIVE = "invite_inactive";
export const INVITE_ERROR_EXPIRED = "invite_expired";
export const INVITE_ERROR_EXHAUSTED = "invite_exhausted";
export const INVITE_ERROR_EMAIL_MISMATCH = "invite_email_mismatch";
export const INVITE_ERROR_INVALID_CODE = "invite_invalid_code";
