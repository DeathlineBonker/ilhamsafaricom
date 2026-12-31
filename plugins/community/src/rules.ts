import { siteConfig } from "../../../site.config";
import { formatIdr, longDate } from "../../../src/lib/format";
import { brandColorError, brandContrastOk, brandMediaExt } from "./brand";
import { TIER_SLOTS, tierRank, type TierSlot } from "./constants";
export { TIER_SLOTS, tierRank } from "./constants";
import { canRoleNumber } from "./capability";
import {
  MEDIA_PATH_RE, kindFromSrc, parseEmbedInput,
  providerAllowedOn, providerLabels, providersForSurface,
} from "./media/registry";
import type { EmbedProvider } from "./media/model";
// One definition in media/model (breaks the registry import
// cycle); re-exported here as the public door other surfaces use.
export { isPrivateCommunity } from "./media/model";
import { isPrivateCommunity } from "./media/model";
export type { TierSlot } from "./constants";
// Pure types and validation for the Community plugin. No I/O, no bindings.
// Testable with `bun test plugins/community/tests`.
import { z } from "astro/zod";

// Stage 8 slice 2 (level opsi A): ONE level config — 9 owner-editable
// titles + 9 thresholds (Level 1 = 0, strictly rising). Stored as JSON
// text on the community row (schema v39); empty/invalid = the defaults
// below, which are exactly the pre-slice hardcoded values, so nothing
// changes until the owner edits. Every surface reads this config (via
// store.getLevelConfig or community.level_config); the constants here
// are the default only, never a second source.
export interface LevelConfig { titles: string[]; thresholds: number[] }
export const LEVEL_THRESHOLDS = [0, 5, 20, 65, 155, 515, 2015, 8015, 33015] as const;
export const LEVEL_TITLES = [
  "Initiate", "Promptsmith", "Context Weaver", "Agent Operator",
  "Orchestrator", "Systems Architect", "Principal", "Sovereign",
  "Grand Architect",
] as const;
// Level frame (Tahap 2): the one visual level system is the ring
// fused to the avatar (src/components/community/Avatar.astro,
// data-level 1-9, one brand color). No level art files, no second
// surface-specific level visual.
export const DEFAULT_LEVEL_CONFIG: LevelConfig = {
  titles: [...LEVEL_TITLES], thresholds: [...LEVEL_THRESHOLDS],
};
export const LEVEL_TITLE_MAX = 40;
export const LEVEL_THRESHOLD_MAX = 10_000_000;
/** Strict validation for a save. Returns the normalized config or a
 *  human error; never partially accepts. */
export function validateLevelConfig(input: unknown):
  { ok: true; config: LevelConfig } | { ok: false; error: string } {
  const v = input as { titles?: unknown; thresholds?: unknown } | null;
  if (!v || typeof v !== "object" || !Array.isArray(v.titles) || !Array.isArray(v.thresholds))
    return { ok: false, error: "Levels need 9 names and 9 point thresholds." };
  if (v.titles.length !== 9 || v.thresholds.length !== 9)
    return { ok: false, error: "Levels need exactly 9 names and 9 thresholds (Level 1-9)." };
  const titles = v.titles.map((t) => String(t ?? "").trim());
  for (let i = 0; i < 9; i++) {
    if (!titles[i]) return { ok: false, error: `Level ${i + 1} name cannot be empty.` };
    if (titles[i].length > LEVEL_TITLE_MAX)
      return { ok: false, error: `Level ${i + 1} name is too long (max ${LEVEL_TITLE_MAX} characters).` };
  }
  const thresholds = v.thresholds.map((t) => Number(t));
  if (thresholds[0] !== 0)
    return { ok: false, error: "Level 1 always starts at 0 points." };
  for (let i = 0; i < 9; i++) {
    const t = thresholds[i];
    if (!Number.isInteger(t) || t < 0 || t > LEVEL_THRESHOLD_MAX)
      return { ok: false, error: `Level ${i + 1} threshold must be a whole number of points (0-${LEVEL_THRESHOLD_MAX.toLocaleString("en-US")}).` };
    if (i > 0 && t <= thresholds[i - 1])
      return { ok: false, error: `Level ${i + 1} threshold (${t}) must be higher than Level ${i} (${thresholds[i - 1]}).` };
  }
  return { ok: true, config: { titles, thresholds } };
}
/** Lenient read: stored JSON text / object / empty / corrupt all yield
 *  a usable config (defaults on anything invalid) — never a crash. */
export function parseLevelConfig(raw: unknown): LevelConfig {
  if (raw == null || raw === "") return structuredClone(DEFAULT_LEVEL_CONFIG);
  let value: unknown = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { return structuredClone(DEFAULT_LEVEL_CONFIG); }
  }
  const checked = validateLevelConfig(value);
  if (!checked.ok) return structuredClone(DEFAULT_LEVEL_CONFIG);
  // Per-position old-template upgrade (Tahap 2): a stored title that
  // is still the old template word AT ITS OWN position reads as the
  // designed title for that position, even when the owner customised
  // other titles or thresholds — those are kept exactly. A custom
  // title (including an old word moved to a different position) is
  // never touched.
  const OLD_TEMPLATE = ["Footnote","Margin","Draft","Bookmark","Chapter","Index","Volume","Archive","Canon"];
  return {
    titles: checked.config.titles.map((t, i) =>
      t === OLD_TEMPLATE[i] ? LEVEL_TITLES[i] : t),
    thresholds: checked.config.thresholds,
  };
}
/** Canonical JSON for storage + change comparison (staff resending the
 *  saved/default config is not a business change). */
export function levelConfigJson(raw: unknown): string {
  return JSON.stringify(parseLevelConfig(raw));
}
export const levelConfigSchema = z.object({
  titles: z.array(z.string()).length(9),
  thresholds: z.array(z.number()).length(9),
}).superRefine((v, ctx) => {
  const checked = validateLevelConfig(v);
  if (!checked.ok) ctx.addIssue({ code: "custom", message: checked.error });
}).transform((v) => validateLevelConfig(v).ok
  ? (validateLevelConfig(v) as { config: LevelConfig }).config : v);

export interface Community {
  id: string;
  slug: string;
  name: string;
  description: string;
  description_pt?: string;
  visibility: string;
  cover_url: string;
  logo_url?: string;
  tagline?: string;
  accent_color?: string;
  links_json?: string;
  // v56 About gallery: JSON array of AboutMediaItem (max 6);
  // empty = not set, About falls back to cover_url as one slide.
  /** v56; optional so pre-v56 rows/fixtures typecheck — parseAboutMedia treats missing as empty. */
  about_media_json?: string;
  rules_pt?: string;
  welcome_message?: string;
  join_mode: string;
  moderation_default: string;
  // Gate Stage 3: minimum XP level for actions/leaderboard (0 = off).
  post_min_level: number;
  comment_min_level: number;
  leaderboard_min_level: number;
  posting_gate?: PostingGate;
  raid_mode?: number;
  // v26 Stage 4: daily post quota per tier (0 = unlimited).
  quota_standard?: number; quota_premium?: number; quota_vip?: number;
  referral_enabled?: number; referral_reward_days?: number;
  watched_words?: string; broadcast_min_interval_hours?: number;
  // v54 recap schedule (Makassar): weekly day 0=Sun..6=Sat, hour 0-23.
  recap_weekly_day?: number; recap_weekly_hour?: number;
  automod_enabled?: number; automod_blocked_domains?: string;
  automod_hold_shorteners?: number; automod_mention_limit?: number;
  // Stage 8 slice 2: owner level config JSON text; empty = defaults.
  level_config?: string;
  // v14: explicit owner; null only before the first active member.
  owner_user_id: string | null;
}

export interface MemberRow {
  user_id: string;
  email: string;
  display_name: string;
  avatar_url?: string;
  status: string;
  joined_at: string;
  tier: string;
  tier_expires_at?: string | null;
  pending_tier?: string | null;
  pending_starts_at?: string | null;
  /** Membership role number for the Admin label. */
  live_role?: number;
  /** Membership role: member|moderator|editor. */
  role?: string;
  is_owner?: number;
  /** Membership admin or owner, computed server-side. */
  is_admin?: number;
  trusted: number;
}

export interface MemberListResult {
  members: MemberRow[];
  total: number;
  page: number;
  page_size: number;
}

export interface MemberDetail extends MemberRow {
  post_count: number;
  comment_count: number;
  lessons_done: number;
  overrides: { resource_type: string; resource_id: string; resource_title?: string }[];
  sanctions?: { id: string; kind: string; reason: string; actor: string; expires_at: string | null; created_at: string }[];
  moderator_categories?: string[];
  author_history?: {
    posts_published: number; posts_hidden: number; comments_published: number;
    comments_hidden: number; reports_received: number; reports_open: number;
    sanctions: number; warnings: number; approved_count: number; trusted: number;
  };
}


/** THE membership roles, one owner (contract 2026-12-25): the
 *  MembershipRole type + membershipRoleOf (identity.ts), the
 *  members schema role field, and the Manage UI label/rank/
 *  options all derive from this list. It lives in this pure
 *  module because identity.ts imports store.ts which imports
 *  rules.ts — defining it in identity creates an import cycle
 *  (TDZ ReferenceError depending on entry point, proven by the
 *  full test run). "admin" is a legacy row value only, read as
 *  editor; "owner" is community.owner_user_id, never a role. */
export const MEMBERSHIP_ROLES = ["member", "moderator", "editor"] as const;

/** THE one Manage action registry (contract 2026-12-25): every
 *  route's action list lives here and nowhere else. Each route
 *  schema below derives its action enum from this table; the
 *  guard test (manage-action-registry.test.ts) proves every
 *  action literal the admin tabs send and every action literal
 *  the dispatch handler branches on is registered here, so an
 *  action born in a tab+handler without entering this table
 *  fails tests instead of dying silently live (set-role,
 *  events get, quests get did exactly that). Routes with no
 *  action field (summary, update) register an empty list.
 *  payment-desk is absent on purpose: its actions are owned by
 *  payment (PaymentDeskAction + desk door), never copied here;
 *  the guard proves parity instead. */
export const MANAGE_ACTIONS = {
  summary: [],
  overview: ["email-status", "email-requeue", "cleanup-orphans",
    "reviews", "review-status", "log"],
  update: [],
  moderation: ["hidden"],
  moderate: ["approve", "hide", "pin", "unpin", "trust", "dismiss",
    "bulk-approve", "bulk-hide", "restore", "hidden", "signal-dismiss"],
  categories: ["list", "create", "delete", "rename", "reorder", "slowmode"],
  tiers: ["list", "update", "assign", "override", "revoke",
    "offer-upsert", "offer-delete", "revoke-tier"],
  invites: ["list", "create", "revoke", "email", "bulk-revoke", "resend"],
  classroom: ["list-admin", "get-course", "create-course", "update-course",
    "delete-course", "bulk-courses", "create-lesson", "get-lesson",
    "delete-lesson", "create-module", "rename-module", "delete-module",
    "list-modules", "list-lessons", "update-lesson", "reorder",
    "duplicate-course", "duplicate-lesson", "move-lesson-module",
    "gate.set", "resource-search"],
  members: ["list", "admin-list", "detail", "trusted", "status", "export",
    "bulk", "transfer-owner", "set-role", "sanction", "sanction-lift",
    "moderator", "moderators"],
  events: ["list", "get", "create", "update", "delete"],
  quests: ["list", "get", "create", "update", "delete", "review"],
  resources: ["list", "set", "bulk-set"],
  analytics: ["view", "save", "report", "test"],
} as const;
export type ManageActionRoute = keyof typeof MANAGE_ACTIONS;

export const membersInputSchema = z.object({
  action: z.enum(MANAGE_ACTIONS.members),
  role: z.enum(MEMBERSHIP_ROLES).optional(),
  search: z.string().trim().max(120).optional(),
  tier: z.enum(["standard", "premium", "vip"]).optional(),
  status: z.enum(["active", "banned", "removed"]).optional(),
  trusted: z.boolean().optional(),
  sort: z.enum(["newest", "oldest", "name"]).optional(),
  page: z.number().int().min(1).max(100000).optional(),
  page_size: z.number().int().min(1).max(100).optional(),
  user_id: z.string().max(80).optional(),
  ids: z.array(z.string().max(80)).max(500).optional(),
  all_filtered: z.boolean().optional(),
  bulk_action: z.enum(["tier", "trust", "untrust", "ban", "remove"]).optional(),
  slot: z.enum(["standard", "premium", "vip"]).optional(),
  // Bulk Standard timing, same explicit choice as single assign
  // (Fase 2): required when bulk tier slot is standard.
  mode: z.enum(["scheduled", "immediate"]).optional(),
  // Explicit grant duration for bulk tier: days, or null = lifetime.
  // Required (not defaulted) when bulk_action is "tier" for a paid slot.
  duration_days: z.number().int().positive().max(3650).nullable().optional(),
  // Ban option: also hide the member's published posts/comments.
  hide_content: z.boolean().optional(),
  // Contract 3: every consequential admin act carries a reason into
  // the audit log; sanctions/moderator assignment are explicit.
  reason: z.string().trim().max(500).optional(),
  sanction_kind: z.enum(["warn", "mute", "timeout"]).optional(),
  duration_hours: z.union([z.literal(1), z.literal(24), z.literal(168)]).nullable().optional(),
  sanction_id: z.string().max(80).optional(),
  category_id: z.string().max(80).optional(),
  assign: z.boolean().optional(),
  ban_days: z.number().int().positive().max(3650).nullable().optional(),
});

export interface CommunitySummary {
  community: Community;
  member_count: number;
  is_owner?: boolean;
  viewer_role?: number;
  viewer_id?: string;
  is_admin?: boolean;
  is_moderator?: boolean;
  moderator_categories?: string[];
  can_export?: boolean;
  decisions?: { is_owner: boolean; is_admin: boolean; is_moderator: boolean; assigned_moderator: boolean; can_export: boolean };
  capabilities?: { canSetGate: boolean; canViewGates: boolean; canExportPii: boolean; canManageClassroom?: boolean; canManageQuests?: boolean; canReviewQuests?: boolean; canPaymentDesk?: boolean; canPaymentRefund?: boolean; canCashierSettings?: boolean; canBroadcast?: boolean; canBanPermanent?: boolean };
}

/** Summary takes no input: explicit empty schema, no passthrough
 *  (one standard for every route, contract 2026-12-25). */
export const summaryInputSchema = z.object({}).strict();

export const overviewInputSchema = z.object({
  action: z.enum(MANAGE_ACTIONS.overview).optional(),
  reason: z.string().trim().max(500).optional(),
  id: z.string().max(100).optional(),
  status: z.enum(["visible", "hidden"]).optional(),
  scope: z.enum(["community", "payment"]).optional(),
  page: z.number().int().min(1).max(100000).optional(),
  filter: z.string().trim().max(120).optional(),
  dry_run: z.boolean().optional(),
  community_held_page: z.number().int().min(1).max(100000).optional(),
  payment_held_page: z.number().int().min(1).max(100000).optional(),
});

export const analyticsInputSchema = z.object({
  action: z.enum(MANAGE_ACTIONS.analytics).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  days: z.number().int().min(1).max(365).optional(),
});

/** Moderation queue read (route "moderation"): no action = queue,
 *  "hidden" = hidden content. Explicit schema, no passthrough. */
export const moderationQueueInputSchema = z.object({
  action: z.enum(MANAGE_ACTIONS.moderation).optional(),
  page: z.number().int().min(1).max(100000).optional(),
});

// Brand color validation lives with the brand owner (brand.ts,
// Batch B); this alias keeps existing callers/tests on one rule.
export const accentContrastOk = brandContrastOk;
/** Community links (contract 2026-12-30): one list, array order =
 *  display order, shown as an icon row in the footer and on About
 *  (<=1024px). Platform picks the icon; website/custom may carry an
 *  uploaded logo (icon_url, media path only — never a hotlink).
 *  Legacy stored items {label,url} stay readable: the platform is
 *  guessed from a known hostname, otherwise custom. No schema
 *  migration — the same links_json column. */
export const COMMUNITY_LINK_PLATFORMS = [
  "website", "facebook", "instagram", "threads", "linkedin",
  "pinterest", "youtube", "tiktok", "telegram", "custom",
] as const;
export type CommunityLinkPlatform =
  typeof COMMUNITY_LINK_PLATFORMS[number];
export interface CommunityLink {
  platform: CommunityLinkPlatform;
  label: string;
  url: string;
  icon_url?: string;
}
export const COMMUNITY_LINKS_MAX = 12;
const LINK_ICON_SRC =
  /^\/api\/community\/media\/[\w-]+(?:\/[\w-]+)*\.(?:png|jpg|webp)$/;
const PLATFORM_HOSTS: Record<string, CommunityLinkPlatform> = {
  "facebook.com": "facebook", "fb.com": "facebook",
  "instagram.com": "instagram",
  "threads.net": "threads", "threads.com": "threads",
  "linkedin.com": "linkedin",
  "youtube.com": "youtube", "youtu.be": "youtube",
  "tiktok.com": "tiktok",
  "t.me": "telegram", "telegram.me": "telegram",
  "telegram.org": "telegram",
};
/** The one platform door: a valid stored platform wins, a legacy
 *  item is guessed from its hostname, anything else is custom. */
export function communityLinkPlatform(
  rawPlatform: unknown, url: string,
): CommunityLinkPlatform {
  if ((COMMUNITY_LINK_PLATFORMS as readonly string[])
    .includes(String(rawPlatform ?? "")))
    return rawPlatform as CommunityLinkPlatform;
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* custom */ }
  host = host.replace(/^(?:www|m)\./, "");
  if (/^pinterest\./.test(host)) return "pinterest";
  for (const [domain, platform] of Object.entries(PLATFORM_HOSTS))
    if (host === domain || host.endsWith(`.${domain}`)) return platform;
  return "custom";
}
/** Lenient read of stored links JSON: corrupt/unsafe entries drop,
 *  never crash a render. Save-time validation is strict (schema). */
export function parseCommunityLinks(raw: unknown): CommunityLink[] {
  let value: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return [];
    try { value = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(value)) return [];
  const out: CommunityLink[] = [];
  for (const item of value) {
    if (out.length >= COMMUNITY_LINKS_MAX) break;
    const label = String((item as { label?: unknown })?.label ?? "").trim().slice(0, 40);
    const url = String((item as { url?: unknown })?.url ?? "").trim();
    if (!label || url.length > 500
      || !isSafeUrl(url, { httpsOnly: true })) continue;
    const platform = communityLinkPlatform(
      (item as { platform?: unknown })?.platform, url);
    const iconUrl = String(
      (item as { icon_url?: unknown })?.icon_url ?? "").trim();
    out.push({
      platform, label, url,
      ...((platform === "website" || platform === "custom")
        && LINK_ICON_SRC.test(iconUrl) ? { icon_url: iconUrl } : {}),
    });
  }
  return out;
}
export function communityLinksJson(raw: unknown): string {
  return JSON.stringify(parseCommunityLinks(raw));
}
/** About gallery (contract 2026-12-29): up to 6 slides on the
 *  About page, array order = slide order. Image/video items are
 *  uploads through the one media door (`/api/community/media/...`,
 *  never external/hotlinked); embed items store provider + id only
 *  (from recognizeVideoEmbed at save time in Manage), the embed src
 *  is built by media/registry at render. Stored as JSON text in
 *  community.about_media_json; empty = fall back to cover_url. */
export type AboutMediaItem =
  | { kind: "image"; src: string }
  | { kind: "video"; src: string }
  | { kind: "embed"; provider: EmbedProvider; providerId: string };
export const ABOUT_MEDIA_MAX = 6;
const ABOUT_MEDIA_IMAGE_SRC =
  /^\/api\/community\/media\/[\w-]+(?:\/[\w-]+)*\.(?:png|jpg|webp)$/;
const ABOUT_MEDIA_VIDEO_SRC =
  /^\/api\/community\/media\/[\w-]+(?:\/[\w-]+)*\.(?:mp4|webm)$/;
const ABOUT_MEDIA_PROVIDER_ID = /^[\w-]{5,64}$/;
/** Lenient read of stored gallery JSON: corrupt/foreign entries
 *  drop, never crash a render. Save-time validation is strict
 *  (aboutMediaItemSchema in updateInputSchema). */
export function parseAboutMedia(json: unknown): AboutMediaItem[] {
  let value: unknown = json;
  if (typeof json === "string") {
    if (!json.trim()) return [];
    try { value = JSON.parse(json); } catch { return []; }
  }
  if (!Array.isArray(value)) return [];
  const out: AboutMediaItem[] = [];
  for (const item of value) {
    if (out.length >= ABOUT_MEDIA_MAX) break;
    if (!item || typeof item !== "object") continue;
    const { kind, src, provider, providerId } = item as {
      kind?: unknown; src?: unknown; provider?: unknown; providerId?: unknown;
    };
    if (kind === "image" && typeof src === "string"
      && ABOUT_MEDIA_IMAGE_SRC.test(src.trim()))
      out.push({ kind, src: src.trim() });
    else if (kind === "video" && typeof src === "string"
      && ABOUT_MEDIA_VIDEO_SRC.test(src.trim()))
      out.push({ kind, src: src.trim() });
    else if (kind === "embed"
      && providerAllowedOn(provider, "about")
      && typeof providerId === "string"
      && ABOUT_MEDIA_PROVIDER_ID.test(providerId.trim()))
      out.push({ kind, provider: provider as EmbedProvider, providerId: providerId.trim() });
  }
  return out;
}
/** Canonical stored form: only valid items, capped, known keys
 *  only — the one comparison/serialization door for Manage, MCP
 *  and the business-settings change check. */
export function serializeAboutMedia(items: readonly AboutMediaItem[]): string {
  return JSON.stringify(parseAboutMedia(items));
}
export const aboutMediaItemSchema = z.union([
  z.object({
    kind: z.literal("image"),
    src: z.string().trim().max(500).regex(ABOUT_MEDIA_IMAGE_SRC,
      "About gallery image must be an uploaded PNG, JPG or WebP file"),
  }).strict(),
  z.object({
    kind: z.literal("video"),
    src: z.string().trim().max(500).regex(ABOUT_MEDIA_VIDEO_SRC,
      "About gallery video must be an uploaded MP4 or WebM file"),
  }).strict(),
  z.object({
    kind: z.literal("embed"),
    // Whitelist dari provider contract registry (surface about).
    provider: z.enum(providersForSurface("about") as [EmbedProvider, ...EmbedProvider[]]),
    providerId: z.string().trim().regex(ABOUT_MEDIA_PROVIDER_ID,
      `About gallery embed needs a ${providerLabels("about")} video id`),
  }).strict(),
]);
/** Owner welcome template: {name}/{community} plus Skool-style
 *  #NAME#/#GROUPNAME#. Empty template = caller default copy. */
export function renderWelcomeMessage(template: string, name: string, community: string): string {
  return (template ?? "")
    .replaceAll("{name}", name).replaceAll("#NAME#", name)
    .replaceAll("{community}", community).replaceAll("#GROUPNAME#", community)
    .trim();
}
/** Brand media (media contract 2026-12-22): logo/cover are
 *  upload-only — the stored value is empty or a path this system
 *  uploaded (`/api/community/media/community/<id>.<ext>`), never
 *  an external/hotlinked URL, so email/OG can never carry a
 *  tracking pixel or mixed content. Logo is PNG/JPG only (WebP
 *  fails Outlook Windows, SVG/GIF fail most inboxes); cover also
 *  allows WebP. No derivative/resize exists (no Images binding),
 *  so the upload itself must be email-sized: logo max 512 KB and
 *  1024x1024 (512x512 recommended, shown at 44px), cover max
 *  2 MB and 2560x1440 (1200x630 recommended for OG). Byte/dimension
 *  limits are enforced at save against the upload registry
 *  (store.updateCommunity); format/path are enforced here. */
export const BRAND_LOGO_MAX_BYTES = 512 * 1024;
export const BRAND_LOGO_MAX_DIMENSION = 1024;
export const BRAND_COVER_MAX_BYTES = 2 * 1024 * 1024;
export const BRAND_COVER_MAX_WIDTH = 2560;
export const BRAND_COVER_MAX_HEIGHT = 1440;
function brandMediaError(
  raw: string, label: "Logo" | "Cover", allowed: string[],
): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  const ext = brandMediaExt(value);
  if (!ext)
    return `${label} must be uploaded here — external image URLs are not accepted. Upload a ${allowed.map((e) => e.toUpperCase()).join(" or ")} file, or leave it empty.`;
  if (!allowed.includes(ext))
    return label === "Logo"
      ? `Logo must be a PNG or JPG upload — ${ext.toUpperCase()} does not render in email inboxes.`
      : `Cover must be a PNG, JPG or WebP upload — ${ext.toUpperCase()} is not accepted.`;
  return null;
}
export function brandLogoError(raw: string): string | null {
  return brandMediaError(raw, "Logo", ["png", "jpg"]);
}
export function brandCoverError(raw: string): string | null {
  return brandMediaError(raw, "Cover", ["png", "jpg", "webp"]);
}
const brandField = (check: (v: string) => string | null) =>
  z.string().trim().max(500).superRefine((v, ctx) => {
    const error = check(v);
    if (error) ctx.addIssue({ code: "custom", message: error });
  }).optional();

export const updateInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(2000),
  description_pt: z.string().max(120000).optional(),
  visibility: z.enum(["public", "private"]).optional(),
  cover_url: brandField(brandCoverError),
  logo_url: brandField(brandLogoError),
  tagline: z.string().trim().max(150).optional(),
  accent_color: z.string().trim().superRefine((v, ctx) => { const e = brandColorError(v); if (e) ctx.addIssue({ code: "custom", message: e }); }).optional(),
  links: z.array(z.object({
    platform: z.enum(COMMUNITY_LINK_PLATFORMS).optional(),
    label: z.string().trim().min(1).max(40),
    url: z.string().trim().max(500).refine((v) => isSafeUrl(v, { httpsOnly: true }), "Link must start with https://"),
    icon_url: z.string().trim().max(500).regex(LINK_ICON_SRC,
      "Link logo must be an uploaded PNG, JPG or WebP file").optional(),
  }).superRefine((link, ctx) => {
    // icon_url is the website/custom logo only; known platforms
    // render their own icon, a stored logo would be dead data.
    const platform = communityLinkPlatform(link.platform, link.url);
    if (link.icon_url && platform !== "website" && platform !== "custom")
      ctx.addIssue({ code: "custom", path: ["icon_url"],
        message: "Link logo (icon_url) is only for website/custom links" });
  })).max(COMMUNITY_LINKS_MAX).optional(),
  // About gallery slides (max 6); omitted = keep current gallery,
  // [] = clear it (About falls back to cover_url).
  about_media: z.array(aboutMediaItemSchema).max(ABOUT_MEDIA_MAX).optional(),
  rules_pt: z.string().max(120000).optional(),
  welcome_message: z.string().trim().max(2000).optional(),
  join_mode: z.enum(["open", "invite"]).optional(),
  comment_min_level: z.number().int().min(0).max(9).optional(),
  leaderboard_min_level: z.number().int().min(0).max(9).optional(),
  posting_gate: z.enum(["off", "first-post", "level2", "level3"]).optional(),
  raid_mode: z.boolean().optional(),
  // Stage 4 daily post quota per tier, owner-only (0 = unlimited).
  quota_standard: z.number().int().min(0).max(1000).optional(),
  quota_premium: z.number().int().min(0).max(1000).optional(),
  quota_vip: z.number().int().min(0).max(1000).optional(),
  referral_enabled: z.boolean().optional(),
  referral_reward_days: z.number().int().min(1).max(365).optional(),
  watched_words: z.string().max(2000).optional(),
  automod_enabled: z.boolean().optional(),
  automod_blocked_domains: z.string().max(4000).optional(),
  automod_hold_shorteners: z.boolean().optional(),
  automod_mention_limit: z.number().int().min(0).max(50).optional(),
  broadcast_min_interval_hours: z.union([z.literal(24), z.literal(72), z.literal(168)]).optional(),
  recap_weekly_day: z.number().int().min(0).max(6).optional(),
  recap_weekly_hour: z.number().int().min(0).max(23).optional(),
  // Stage 8 slice 2: owner-only level names/thresholds (business field).
  level_config: levelConfigSchema.optional(),
});

export interface OverviewStats {
  member_count: number;
  waiting: number;
  courses: number;
  courses_published: number;
  visibility: string;
  active_invites: number;
  tier_counts: Record<string, number>;
  recent_members: { user_id: string; display_name: string; avatar_url?: string; email: string; tier: string; joined_at: string }[];
  joined_30d: number;
  admin_log: AdminLogEntry[];
}

export interface AdminLogEntry {
  actor: string; actor_name: string; action: string;
  target: string; target_name: string; detail?: string; reason?: string; created_at: string;
}
export type CommunityUpdate = z.infer<typeof updateInputSchema>;

// The slug is locked at setup; only name and description may change.
export function validateCommunityUpdate(input: unknown): CommunityUpdate {
  return updateInputSchema.parse(input);
}

// ---------- Feed (Slice 2) ----------

export type ContentStatus = "pending" | "published" | "hidden";

/** One taxonomy table, three kinds (phase B): feed categories keep
 *  gate/slowmode/moderator scope; course/quest topics are labels only
 *  (gate stays the one rules.ts system on the course/quest itself). */
export const CATEGORY_KINDS = ["feed", "course", "quest"] as const;
export type CategoryKind = typeof CATEGORY_KINDS[number];
export interface TopicRef { id: string; slug: string; label: string }

/** Bloom framework constant (not owner data, not a gate): six levels,
 *  member display collapses to Fondasi/Praktik/Mahir. Optional on
 *  course/lesson/quest; a lesson without one inherits its course. */
export const BLOOM_LEVELS = ["remember", "understand", "apply", "analyze", "evaluate", "create"] as const;
export type BloomLevel = typeof BLOOM_LEVELS[number];
export const bloomSchema = z.enum(BLOOM_LEVELS).nullable().optional();
export function normalizeBloom(raw: unknown): BloomLevel | null {
  return BLOOM_LEVELS.includes(raw as BloomLevel) ? raw as BloomLevel : null;
}
export function bloomBand(raw: unknown): "Fondasi" | "Praktik" | "Mahir" | null {
  switch (normalizeBloom(raw)) {
    case "remember": case "understand": return "Fondasi";
    case "apply": case "analyze": return "Praktik";
    case "evaluate": case "create": return "Mahir";
    default: return null;
  }
}
export function effectiveBloom(lessonBloom: unknown, courseBloom: unknown): BloomLevel | null {
  return normalizeBloom(lessonBloom) ?? normalizeBloom(courseBloom);
}

/** Locked-lesson teaser (operator Fase 3, Henry 2026-12-25): what a
 *  reader who fails the gate may see. Course carries the default
 *  (first_paragraph), lesson null inherits the course. Media/video
 *  never ride along (enforced by lockedLessonPreview, classroom.ts). */
export const TEASER_MODES = ["first_paragraph", "percent_30", "none"] as const;
export type TeaserMode = typeof TEASER_MODES[number];
export const teaserSchema = z.enum(TEASER_MODES).nullable().optional();
export function normalizeTeaserMode(raw: unknown): TeaserMode | null {
  return TEASER_MODES.includes(raw as TeaserMode) ? raw as TeaserMode : null;
}
export function effectiveTeaserMode(lessonMode: unknown, courseMode: unknown): TeaserMode {
  return normalizeTeaserMode(lessonMode)
    ?? normalizeTeaserMode(courseMode) ?? "first_paragraph";
}

export interface Category {
  id: string;
  slug: string;
  label: string;
  kind?: CategoryKind;
  sort_order: number;
  post_count?: number;
  // Unified resource gate (v17): audience + level; read_only categories
  // (announcements pattern) accept posts/comments from staff only.
  gate_tier?: string | null;
  gate_level?: number | null;
  gate_read_only?: number | null;
  slowmode_seconds?: number | null;
}

export interface PostRow {
  id: string;
  slug?: string | null;
  author_id: string;
  author_name: string;
  author_avatar_url?: string;
  category_slug: string | null;
  category_label: string | null;
  title: string;
  body: string;
  body_pt?: string;
  status: ContentStatus;
  pinned: number;
  image_url?: string;
  edited_at?: string | null;
  like_count: number;
  comment_count: number;
  created_at: string;
  last_comment_at: string | null;
  commenter_names: string | null;
  commenter_avatars?: string | null;
  author_points?: number;
  author_is_owner?: number;
  author_tier?: string;
  author_joined_at?: string | null;
  author_bio?: string;
  // Per-post audience (v17): null gate_tier inherits the category gate.
  gate_tier?: string | null;
  gate_level?: number | null;
  category_gate_tier?: string | null;
  category_gate_level?: number | null;
  category_read_only?: number | null;
  // Contract A: viewer's own like state (listPosts/hydrate/modal
  // selects with a viewer id), so aria-pressed is truthful at paint.
  liked_by_me?: number;
}

export interface CommentRow {
  id: string;
  parent_id: string | null;
  author_id: string;
  author_name: string;
  author_avatar_url?: string;
  body: string;
  body_pt?: string;
  status: ContentStatus;
  like_count: number;
  created_at: string;
  deleted_at?: string | null;
  pinned?: number;
  // C7: viewer's own like state (listComments with a viewer id), so the
  // pressed state survives reload instead of resetting to unliked.
  liked_by_me?: number;
}

// Only our own uploaded media may attach to a post (no hotlinking).
export const postImageUrlSchema = z.string().trim().max(300)
  .regex(/^\/api\/community\/media\/community\/[A-Za-z0-9-]+\.(png|jpg|webp|gif)$/)
  .optional().or(z.literal(""));

export const createPostSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(10000).default(""),
  body_pt: z.string().max(120000).optional(),
  // Category is required (Skool): the admin-set category gate is the
  // only audience a post has. No per-post audience (ENG-09).
  category_slug: z.string().trim().min(1).max(60),
  image_url: postImageUrlSchema,
  email_members: z.boolean().optional(),
});

export const editPostSchema = z.object({
  post_id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(10000).default(""),
  body_pt: z.string().max(120000).optional(),
  image_url: postImageUrlSchema,
});

// Rich-text capture/render rules live in richtext.ts (pure, client-safe);
// re-exported here so existing imports keep working.
export { linkify, postDisplay } from "./richtext";

// One comment length limit for create AND edit (C7: edit was 2,000).
export const COMMENT_MAX_CHARS = 5000;
export const createCommentSchema = z.object({
  post_id: z.string().min(1).max(80),
  parent_id: z.string().max(80).optional(),
  // C3: the exact comment being replied to (may be a reply). Verified
  // server-side to belong to the same thread; parent_id stays the root.
  reply_to_id: z.string().max(80).optional(),
  body: z.string().trim().max(COMMENT_MAX_CHARS).default(""),
  body_pt: z.string().max(120000).optional(),
});

export const toggleLikeSchema = z.object({
  target_type: z.enum(["post", "comment"]),
  target_id: z.string().min(1).max(80),
});

export const moderationInputSchema = z.object({
  action: z.enum(MANAGE_ACTIONS.moderate),
  target_type: z.enum(["post", "comment", "member"]).optional(),
  target_id: z.string().min(1).max(80).optional(),
  items: z.array(z.object({
    target_type: z.enum(["post", "comment"]),
    target_id: z.string().min(1).max(80),
  })).max(500).optional(),
  reason: z.string().trim().max(500).optional(),
  page: z.number().int().min(1).max(100000).optional(),
});

export const categoryInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  action: z.enum(MANAGE_ACTIONS.categories),
  kind: z.enum(CATEGORY_KINDS).optional(),
  direction: z.enum(["up", "down"]).optional(),
  label: z.string().trim().min(1).max(60).optional(),
  id: z.string().max(80).optional(),
  gate_tier: z.enum(["free", "member", "premium", "vip"]).optional(),
  gate_level: z.number().int().min(0).max(9).optional(),
  gate_read_only: z.boolean().optional(),
  slowmode_seconds: z.union([z.literal(0),z.literal(60),z.literal(300),z.literal(900),z.literal(3600)]).optional(),
});

// Persistent post permalink slug (Skool pattern): from title at creation,
// never changes on edit so shared links keep working.
export function slugifyPostTitle(title: string): string {
  const slug = title.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");
  return slug || "post";
}

export function slugifyCategory(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

// ---------- Tiers (Slice 3): fixed Skool slots, never renamed ----------

export const TIER_LABELS: Record<TierSlot, string> = {
  standard: "Standard",
  premium: "Premium",
  vip: "VIP",
};
// TIER_SLOTS / TierSlot / tierRank: single source in constants.ts,
// re-exported above. formatIdr: single owner src/lib/format.ts.

export interface OfferRow { id: string; tier: TierSlot; duration_days: number | null; price_idr: number; active: number; sort_order: number }

// Plan flexibility (owner decides the ladder): a paid slot is sold
// only while its tier row is active AND an active priced offer
// exists (Batch I: active alone promoted tiers nobody could buy —
// "Unavailable"/"Coming soon" cards). A period (monthly/annual/
// lifetime) exists only while some sold slot has an active offer for
// it. Nothing not for sale is displayed. Existing members on an
// unsold slot are grandfathered: their card stays visible (current
// plan status), access untouched, but no new purchase is offered.
// Standard shows only while active (paid-only community hides it),
// except a member whose current/pending plan is Standard.
export const PLAN_PERIODS = [
  { key: "monthly", label: "Monthly", days: 30 },
  { key: "annual", label: "Annual", days: 365 },
  { key: "lifetime", label: "Lifetime", days: null },
] as const;
export type PlanPeriodKey = typeof PLAN_PERIODS[number]["key"];
export type OfferLike = Pick<OfferRow, "tier" | "duration_days" | "price_idr" | "active">;
export function soldPlanSlots(
  tiers: { slot: TierSlot; active: number }[],
  offers: readonly OfferLike[],
): TierSlot[] {
  return TIER_SLOTS.filter((slot) => slot !== "standard"
    && tiers.find((t) => t.slot === slot)?.active === 1
    && offers.some((o) => o.tier === slot && o.active === 1 && o.price_idr > 0));
}
export function visiblePlanSlots(
  tiers: { slot: TierSlot; active: number }[],
  offers: readonly OfferLike[],
  current?: string | null, pending?: string | null,
): TierSlot[] {
  const sold = soldPlanSlots(tiers, offers);
  return TIER_SLOTS.filter((slot) =>
    current === slot || pending === slot
    || (slot === "standard"
      ? tiers.find((t) => t.slot === slot)?.active === 1
      : sold.includes(slot)));
}
/** THE one buyable truth (moved from gamification, Batch I): a paid
 *  tier is buyable only while sold (active + priced offer); free
 *  join only while Standard is active. Every gate/rail/profile/
 *  Plans CTA reads this, never a local copy of the predicate. */
export interface GateOfferTruth {
  freeJoin: boolean;
  buyable: ("premium" | "vip")[];
  cheapestBuyable: "premium" | "vip" | null;
}
export function gateOfferTruthFrom(
  tiers: { slot: string; active: number }[],
  offers: { tier: string; price_idr: number; active: number }[],
): GateOfferTruth {
  const buyable = soldPlanSlots(
    tiers as { slot: TierSlot; active: number }[],
    offers as OfferLike[],
  ) as ("premium" | "vip")[];
  return {
    freeJoin: tiers.find((t) => t.slot === "standard")?.active === 1,
    buyable,
    cheapestBuyable: buyable[0] ?? null,
  };
}
/** Next buyable tier above current, or null: never promote a tier
 *  with no priced offer. Standard may skip an unsold Premium. */
export function upgradeTargetTier(
  current: string, truth: GateOfferTruth,
): "premium" | "vip" | null {
  if (current === "standard") return truth.cheapestBuyable;
  if (current === "premium") return truth.buyable.includes("vip") ? "vip" : null;
  return null;
}
/** THE one price+period formatter (Kontrak H §3a.4): Plans cards,
 *  checkout and the join-bar/rail promise all render through this, so
 *  a price never appears without its period. Monthly/annual carry
 *  /month /year; lifetime carries no suffix (nothing recurs). */
export function priceWithPeriod(priceIdr: number, durationDays: number | null): string {
  const suffix = durationDays === 30 ? "/month"
    : durationDays === 365 ? "/year"
    : durationDays === null ? "" : `/${durationDays} days`;
  return `${formatIdr(priceIdr)}${suffix}`;
}

/** THE one join-price promise (rail + About + Plans agree): derived
 *  from the sold ladder + real offers only (price_label deleted,
 *  Henry 2026-12-16). Standard sold =
 *  "Free"; paid-only = cheapest sold offer with its period; nothing
 *  priced yet = "Paid" (never an invented number). */
export function joinPricePromise(
  tiers: { slot: TierSlot; active: number }[],
  offers: Pick<OfferRow, "tier" | "duration_days" | "price_idr" | "active">[],
): string {
  if (tiers.find((t) => t.slot === "standard")?.active === 1) return "Free";
  const sold = soldPlanSlots(tiers, offers);
  const priced = offers.filter((o) => o.active === 1 && o.price_idr > 0 && sold.includes(o.tier));
  if (!priced.length) return "Paid";
  const cheapest = [...priced].sort((a, b) => a.price_idr - b.price_idr)[0];
  return priceWithPeriod(cheapest.price_idr, cheapest.duration_days);
}

export function availablePlanPeriods(
  offers: Pick<OfferRow, "tier" | "duration_days" | "price_idr" | "active">[],
  soldSlots: readonly string[],
): typeof PLAN_PERIODS[number][] {
  return PLAN_PERIODS.filter((period) => offers.some((o) =>
    o.active === 1 && o.price_idr > 0 && soldSlots.includes(o.tier)
    && o.duration_days === period.days));
}
export const durationLabel = (d: number | null) => d === null ? "Lifetime access" : `${d} days access`;

// ---------- One active plan (v17) ----------
// A member has exactly ONE active plan (Standard/Premium/VIP + expiry,
// null expiry = lifetime) stored on the membership row. There is no
// fallback/timeline: community_entitlement_grants is now only the
// ledger/history of how plan time was bought/granted. A scheduled
// downgrade is the one pending plan, starting at the current expiry.
// After a timed plan expires the member keeps READ access to that
// plan's gated content for PLAN_GRACE_DAYS (read-only: no post /
// comment / quest submit / RSVP / lesson progress), then Standard.
//
// Upgrade credit formula (documented, shown at checkout):
//   remaining_days = (current_expiry - now) / 86400000   (exact, fractional)
//   credit_days    = remaining_days * old_daily_price / new_daily_price
//   new_expiry     = now + (new_duration_days + credit_days) days
// Daily price basis: the price/duration that bought the current plan
// (stored on the membership; grant amount for new purchases), falling
// back to the tier's current offer (30-day offer preferred, then
// 365-day). If either daily price is unknown, credit is 0 and checkout
// says so. Same-plan purchase extends from the current expiry.
// Downgrade is scheduled at expiry by default, or immediate only with
// explicit forfeit confirmation.
export const PLAN_GRACE_DAYS = 3;
export const isOfferDuration = (v: unknown): v is 30 | 365 | null =>
  v === 30 || v === 365 || v === null;
/** Owner pricing is per tier per period: 30 days, 365 days, lifetime. */
export function requireOfferDuration(v: unknown): 30 | 365 | null {
  if (isOfferDuration(v)) return v;
  throw new Error("Offers are 30 days, 365 days, or lifetime.");
}
const DAY_MS = 86400000;
export interface EntitlementGrant {
  tier: string;
  expires_at: string | null;
  revoked_at?: string | null;
}
/** Stored one-plan state (membership row columns). price_idr /
 *  duration_days are the price basis of the current plan. */
export interface PlanState {
  tier: string;
  expires_at: string | null;
  pending_tier?: string | null;
  pending_duration_days?: number | null;
  pending_starts_at?: string | null;
  pending_price_idr?: number | null;
  price_idr?: number | null;
  duration_days?: number | null;
}
export interface ResolvedPlan {
  tier: TierSlot;
  expires_at: string | null;
  pending_tier: TierSlot | null;
  pending_duration_days: number | null;
  pending_starts_at: string | null;
  pending_price_idr: number | null;
  price_idr: number | null;
  duration_days: number | null;
  /** In the 3-day grace window: read gated content, no writes. */
  read_only: boolean;
  grace_until: string | null;
}
const asTier = (v: string | null | undefined): TierSlot =>
  (TIER_SLOTS as readonly string[]).includes(v ?? "") ? (v as TierSlot) : "standard";

/** Resolve stored plan state at `now`: activate a due pending plan,
 *  apply grace, else Standard. Pure; callers materialize the result. */
export function resolvePlan(state: PlanState, now = new Date()): ResolvedPlan {
  let tier = asTier(state.tier);
  let expires = tier === "standard" ? null : state.expires_at;
  let pendingTier = state.pending_tier ? asTier(state.pending_tier) : null;
  let pendingDuration = state.pending_duration_days ?? null;
  let pendingStarts = state.pending_starts_at ?? null;
  let pendingPrice = state.pending_price_idr ?? null;
  let price = state.price_idr ?? null;
  let duration = state.duration_days ?? null;
  for (let i = 0; i < 4; i++) {
    if (tier === "standard") {
      expires = null;
      if (pendingTier && pendingStarts && new Date(pendingStarts) <= now) {
        tier = pendingTier;
        expires = pendingDuration === null ? null
          : new Date(new Date(pendingStarts).getTime() + pendingDuration * DAY_MS).toISOString();
        price = pendingPrice; duration = pendingDuration;
        pendingTier = null; pendingDuration = null; pendingStarts = null; pendingPrice = null;
        continue;
      }
      break;
    }
    if (expires === null) break; // lifetime
    const expiryMs = new Date(expires).getTime();
    if (now.getTime() < expiryMs) break; // active
    if (pendingTier && pendingStarts && new Date(pendingStarts).getTime() <= now.getTime()) {
      tier = pendingTier;
      expires = pendingTier === "standard" || pendingDuration === null ? null
        : new Date(new Date(pendingStarts).getTime() + pendingDuration * DAY_MS).toISOString();
      price = pendingPrice; duration = pendingDuration;
      pendingTier = null; pendingDuration = null; pendingStarts = null; pendingPrice = null;
      continue;
    }
    if (now.getTime() < expiryMs + PLAN_GRACE_DAYS * DAY_MS) {
      return {
        tier, expires_at: expires,
        pending_tier: pendingTier, pending_duration_days: pendingDuration,
        pending_starts_at: pendingStarts, pending_price_idr: pendingPrice,
        price_idr: price, duration_days: duration,
        read_only: true,
        grace_until: new Date(expiryMs + PLAN_GRACE_DAYS * DAY_MS).toISOString(),
      };
    }
    tier = "standard"; expires = null; price = null; duration = null;
    pendingTier = null; pendingDuration = null; pendingStarts = null; pendingPrice = null;
    break;
  }
  return {
    tier, expires_at: tier === "standard" ? null : expires,
    pending_tier: pendingTier, pending_duration_days: pendingDuration,
    pending_starts_at: pendingStarts, pending_price_idr: pendingPrice,
    price_idr: price, duration_days: duration,
    read_only: false, grace_until: null,
  };
}

export function dailyPrice(priceIdr: number | null | undefined, durationDays: number | null | undefined): number | null {
  if (!priceIdr || priceIdr <= 0 || !durationDays || durationDays <= 0) return null;
  return priceIdr / durationDays;
}
/** Current offer daily price for a tier (30-day preferred, then 365). */
export function offerDailyPrice(offers: OfferRow[], tier: string): number | null {
  const usable = offers.filter((o) => o.tier === tier && o.active === 1 && o.price_idr > 0 && o.duration_days);
  const pick = usable.find((o) => o.duration_days === 30) ?? usable.find((o) => o.duration_days === 365) ?? usable[0];
  return pick ? dailyPrice(pick.price_idr, pick.duration_days) : null;
}

export type PlanAction = "activate" | "extend" | "upgrade" | "downgrade-scheduled"
  | "downgrade-immediate" | "noop";
export interface PlanTransitionInput {
  tier: TierSlot;
  /** Days, or null = lifetime (paid tiers only; standard ignores). */
  duration_days: number | null;
  price_idr?: number | null;
  /** Downgrades only: scheduled (default) or immediate forfeit. */
  mode?: "scheduled" | "immediate";
  /** Explicit confirmation to discard an existing scheduled paid
   *  plan (pending Premium/VIP). Without it, a transition that would
   *  drop/replace that plan is rejected — never silently overwritten
   *  (P0-A). Assigning Standard immediately is the other explicit
   *  reset and needs no flag. */
  replace_pending?: boolean;
  old_daily_price?: number | null;
  new_daily_price?: number | null;
  /** Stored credit days (ledger replay): honored verbatim instead
   *  of recomputing from today's offer prices. */
  credit_days?: number | null;
}
export interface PlanTransition {
  action: PlanAction;
  tier: TierSlot;
  expires_at: string | null;
  pending_tier: TierSlot | null;
  pending_duration_days: number | null;
  pending_starts_at: string | null;
  pending_price_idr: number | null;
  price_idr: number | null;
  duration_days: number | null;
  credit_days: number;
  remaining_days: number;
  explanation: string;
}
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface ScheduledPaidPlan {
  tier: TierSlot; duration_days: number | null;
  starts_at: string | null; price_idr: number | null;
}
/** The scheduled paid-tier plan waiting behind the current one
 *  (e.g. Premium bought to start when VIP expires), or null. A
 *  pending Standard is free and needs no protection. */
export function scheduledPaidPlan(
  planRaw: PlanState, now = new Date(),
): ScheduledPaidPlan | null {
  const plan = resolvePlan(planRaw, now);
  if (!plan.pending_tier || tierRank(plan.pending_tier) === 0) return null;
  return { tier: plan.pending_tier, duration_days: plan.pending_duration_days,
    starts_at: plan.pending_starts_at, price_idr: plan.pending_price_idr };
}
/** Member/admin-facing description of the scheduled paid plan. */
export function pendingPaidPlanWarning(
  planRaw: PlanState, now = new Date(),
): string | null {
  const pending = scheduledPaidPlan(planRaw, now);
  if (!pending) return null;
  const length = pending.duration_days === null ? "lifetime" : `${pending.duration_days} days`;
  const starts = pending.starts_at ? ` starting ${longDate(pending.starts_at)}` : "";
  const paid = pending.price_idr ? ` (${formatIdr(pending.price_idr)} paid)` : "";
  return `A scheduled ${TIER_LABELS[pending.tier]} plan (${length}${starts})${paid} is already in place.`;
}

/** P0-A guard: a scheduled paid plan is never silently dropped.
 *  Lossless outcomes pass (kept as-is, shifted to the new expiry on
 *  a same-plan extend, or replaced by a longer plan of the same
 *  tier); anything else throws unless the caller explicitly
 *  confirmed replacement (replace_pending) or an immediate Standard
 *  reset (explicit_reset), in which case the explanation says the
 *  scheduled plan is removed. Also applied to checkout snapshots at
 *  fulfillment, where the plan may have changed since checkout. */
export function assertPendingPaidPlanKept(
  currentRaw: PlanState, transition: PlanTransition,
  opts: { replace_pending?: boolean; explicit_reset?: boolean; now?: Date } = {},
): PlanTransition {
  const now = opts.now ?? new Date();
  const current = resolvePlan(currentRaw, now);
  const pending = scheduledPaidPlan(current, now);
  if (!pending) return transition;
  const kept = transition.pending_tier === pending.tier
    && (transition.pending_duration_days === null
      || (pending.duration_days !== null
        && transition.pending_duration_days >= pending.duration_days));
  if (kept) {
    const longer = transition.pending_duration_days === null
      ? pending.duration_days !== null
      : pending.duration_days !== null
        && transition.pending_duration_days > pending.duration_days;
    return longer
      ? { ...transition, explanation: `${transition.explanation} This replaces the scheduled ${TIER_LABELS[pending.tier]} plan (${pending.duration_days} days) with a longer one.` }
      : transition;
  }
  if (opts.replace_pending || opts.explicit_reset)
    return { ...transition,
      explanation: `${transition.explanation} The scheduled ${TIER_LABELS[pending.tier]} plan is removed.` };
  // Same-plan extend: the scheduled plan simply starts later.
  if (!transition.pending_tier && transition.tier === current.tier
      && transition.expires_at && current.expires_at
      && transition.expires_at > current.expires_at)
    return { ...transition,
      pending_tier: pending.tier, pending_duration_days: pending.duration_days,
      pending_starts_at: transition.expires_at, pending_price_idr: pending.price_idr,
      explanation: `${transition.explanation} Your scheduled ${TIER_LABELS[pending.tier]} plan then starts ${longDate(transition.expires_at)}.` };
  // No-op (e.g. lifetime already active): keep the scheduled plan.
  if (transition.action === "noop" && transition.tier === current.tier)
    return { ...transition,
      pending_tier: pending.tier, pending_duration_days: pending.duration_days,
      pending_starts_at: pending.starts_at, pending_price_idr: pending.price_idr };
  throw new Error(`${pendingPaidPlanWarning(current, now)} `
    + "This change would remove it, so it was not applied. "
    + "Cancel the scheduled plan on Plans first if you really want to replace it.");
}

/** The one plan transition: renew / upgrade-with-credit / downgrade.
 *  Guarded by assertPendingPaidPlanKept: no grant path (payment,
 *  referral, invite, assign, bulk) can silently overwrite a
 *  scheduled paid plan. */
export function planTransition(
  currentRaw: PlanState, incoming: PlanTransitionInput, now = new Date(),
): PlanTransition {
  const current = resolvePlan(currentRaw, now);
  const pending = scheduledPaidPlan(current, now);
  // Re-scheduling the same tier for no longer than the scheduled
  // plan adds nothing and would consume the new grant (e.g. a
  // referral reward) for zero gain: reject so the grant stays
  // claimable later instead of replacing paid time with itself.
  if (pending && !incoming.replace_pending && incoming.mode !== "immediate"
      && incoming.tier === pending.tier
      && tierRank(incoming.tier) < tierRank(current.tier)) {
    const duration = requireExplicitDuration(incoming.duration_days);
    const longer = duration === null ? pending.duration_days !== null
      : pending.duration_days !== null && duration > pending.duration_days;
    if (!longer)
      throw new Error(`${pendingPaidPlanWarning(current, now)} `
        + `Scheduling ${TIER_LABELS[incoming.tier]} again for `
        + `${duration === null ? "lifetime" : `${duration} days`} would replace it `
        + "without adding time, so it was not applied. "
        + "Cancel the scheduled plan on Plans first if you really want to replace it.");
  }
  return assertPendingPaidPlanKept(current,
    planTransitionRaw(current, incoming, now),
    { replace_pending: incoming.replace_pending, now,
      explicit_reset: incoming.tier === "standard" && incoming.mode === "immediate" });
}

function planTransitionRaw(
  currentRaw: PlanState, incoming: PlanTransitionInput, now = new Date(),
): PlanTransition {
  const current = resolvePlan(currentRaw, now);
  const base = {
    pending_tier: null, pending_duration_days: null, pending_starts_at: null,
    pending_price_idr: null, credit_days: 0, remaining_days: 0,
  } as const;
  const remaining = current.tier !== "standard" && current.expires_at && !current.read_only
    ? Math.max(0, (new Date(current.expires_at).getTime() - now.getTime()) / DAY_MS) : 0;
  // Downgrade to free Standard.
  if (incoming.tier === "standard") {
    if (current.tier === "standard")
      return { ...base, action: "noop", tier: "standard", expires_at: null,
        price_idr: null, duration_days: null, explanation: "Already on Standard." };
    if (incoming.mode !== "immediate" && !current.read_only) {
      if (current.expires_at === null)
        throw new Error("Lifetime plan has no expiry to schedule after. Confirm an immediate downgrade to forfeit it.");
      return { action: "downgrade-scheduled", tier: current.tier, expires_at: current.expires_at,
        pending_tier: "standard", pending_duration_days: null,
        pending_starts_at: current.expires_at, pending_price_idr: null,
        price_idr: current.price_idr, duration_days: current.duration_days,
        credit_days: 0, remaining_days: round2(remaining),
        explanation: `${TIER_LABELS[current.tier]} until ${longDate(current.expires_at)}, then Standard.` };
    }
    return { ...base, action: "downgrade-immediate", tier: "standard", expires_at: null,
      price_idr: null, duration_days: null, remaining_days: round2(remaining),
      explanation: "Standard starts now; remaining paid time is forfeited." };
  }
  const duration = requireExplicitDuration(incoming.duration_days);
  const price = incoming.price_idr ?? null;
  // Same plan: extend from expiry (from now when in grace / expired).
  if (incoming.tier === current.tier) {
    if (current.expires_at === null && !current.read_only)
      return { ...base, action: "noop", tier: current.tier, expires_at: null,
        price_idr: current.price_idr, duration_days: current.duration_days,
        explanation: `Lifetime ${TIER_LABELS[current.tier]} already active.` };
    if (duration === null)
      return { ...base, action: "extend", tier: current.tier, expires_at: null,
        price_idr: price, duration_days: null, remaining_days: round2(remaining),
        explanation: `${TIER_LABELS[current.tier]} becomes lifetime.` };
    const from = current.read_only || !current.expires_at
      ? now.getTime() : Math.max(now.getTime(), new Date(current.expires_at).getTime());
    const expires = new Date(from + duration * DAY_MS).toISOString();
    return { ...base, action: "extend", tier: current.tier, expires_at: expires,
      price_idr: price ?? current.price_idr, duration_days: duration,
      remaining_days: round2(remaining),
      explanation: `${TIER_LABELS[current.tier]} extended to ${longDate(expires)}.` };
  }
  // Upgrade: active now, remaining value converts to credit days.
  if (tierRank(incoming.tier) > tierRank(current.tier)) {
    if (duration === null)
      return { ...base, action: "upgrade", tier: incoming.tier, expires_at: null,
        price_idr: price, duration_days: null, remaining_days: round2(remaining),
        explanation: `Lifetime ${TIER_LABELS[incoming.tier]} starts now.` };
    if (current.tier !== "standard" && current.expires_at === null)
      throw new Error(`You have lifetime ${TIER_LABELS[current.tier]} — only a lifetime ${TIER_LABELS[incoming.tier]} keeps that.`);
    const oldDaily = incoming.old_daily_price ?? dailyPrice(current.price_idr, current.duration_days);
    const newDaily = incoming.new_daily_price ?? dailyPrice(price, duration);
    const credit = incoming.credit_days !== null && incoming.credit_days !== undefined
      ? Math.max(0, incoming.credit_days)
      : remaining > 0 && oldDaily && newDaily
        ? remaining * oldDaily / newDaily : 0;
    const expires = new Date(now.getTime() + (duration + credit) * DAY_MS).toISOString();
    return { ...base, action: "upgrade", tier: incoming.tier, expires_at: expires,
      price_idr: price, duration_days: duration,
      credit_days: round2(credit), remaining_days: round2(remaining),
      explanation: credit > 0
        ? `${TIER_LABELS[incoming.tier]} starts now: ${duration} days + ${round2(credit)} credit days from your remaining ${round2(remaining)} ${TIER_LABELS[current.tier]} days = until ${longDate(expires)}.`
        : `${TIER_LABELS[incoming.tier]} starts now for ${duration} days, until ${longDate(expires)}.` };
  }
  // Downgrade to a lower paid plan.
  if (incoming.mode === "immediate" || current.read_only) {
    const expires = duration === null ? null
      : new Date(now.getTime() + duration * DAY_MS).toISOString();
    return { ...base, action: "downgrade-immediate", tier: incoming.tier, expires_at: expires,
      price_idr: price, duration_days: duration, remaining_days: round2(remaining),
      explanation: `${TIER_LABELS[incoming.tier]} starts now; remaining ${TIER_LABELS[current.tier]} time is forfeited.` };
  }
  if (current.expires_at === null)
    throw new Error("Lifetime plan has no expiry to schedule after. Confirm an immediate downgrade to forfeit it.");
  return { action: "downgrade-scheduled", tier: current.tier, expires_at: current.expires_at,
    pending_tier: incoming.tier, pending_duration_days: duration,
    pending_starts_at: current.expires_at, pending_price_idr: price,
    price_idr: current.price_idr, duration_days: current.duration_days,
    credit_days: 0, remaining_days: round2(remaining),
    explanation: `${TIER_LABELS[current.tier]} until ${longDate(current.expires_at)}, then ${TIER_LABELS[incoming.tier]}${duration === null ? " lifetime" : ` for ${duration} days`}.` };
}

export interface ReplayGrant {
  tier: string; duration_days: number | null; amount_idr?: number | null;
  created_at: string; revoked_at?: string | null;
  /** Ledger event kind (v58); absent = a plain grant row. */
  kind?: string | null;
  /** Transition action recorded at grant time (mode fidelity). */
  action?: string | null;
  /** Credit days stored at grant time; replay never reprices. */
  credit_days?: number | null;
  source?: string | null; source_ref?: string | null;
  /** Ledger total order; falls back to created_at. */
  seq?: number | null;
}
/** Rebuild the one plan from the entitlement event ledger (refund
 *  door, v58): walk grant/schedule/cancel/revoke events in ledger
 *  order, skipping revoked/refunded grants. Refunding one order
 *  therefore removes only that order's contribution — earlier paid
 *  time, other grants and later purchases survive — and a plan the
 *  member/admin later cancelled or scheduled away is NEVER
 *  resurrected by the replay. Stored credit_days/action are honored
 *  verbatim, never recomputed from today's offers. A grant whose
 *  transition no longer applies is skipped, never thrown. */
export function replayPlanGrants(
  grants: ReplayGrant[], offers: OfferRow[] = [], now = new Date(),
): ResolvedPlan {
  let state: PlanState = { tier: "standard", expires_at: null };
  const refunded = new Set(grants
    .filter((g) => g.kind === "refund" && g.source_ref)
    .map((g) => `${g.source ?? ""}:${g.source_ref}`));
  const ordered = [...grants].sort((a, b) =>
    (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER)
    || a.created_at.localeCompare(b.created_at));
  for (const g of ordered) {
    const at = new Date(g.created_at);
    if (Number.isNaN(at.getTime())) continue;
    const kind = g.kind ?? "grant";
    try {
      if (kind === "refund") continue; // grant excluded below
      if (kind === "revoke") {
        state = { tier: "standard", expires_at: null };
        continue;
      }
      if (kind === "cancel") {
        const cur = resolvePlan(state, at);
        state = { ...cur, pending_tier: null, pending_duration_days: null,
          pending_starts_at: null, pending_price_idr: null };
        continue;
      }
      if (kind === "schedule") {
        const cur = resolvePlan(state, at);
        if (cur.tier !== "standard" && cur.expires_at)
          state = { ...cur, pending_tier: "standard",
            pending_duration_days: null, pending_starts_at: cur.expires_at,
            pending_price_idr: null };
        continue;
      }
      // grant
      if (g.revoked_at || tierRank(g.tier) === 0 || g.action === "noop") continue;
      if (g.source_ref && refunded.has(`${g.source ?? ""}:${g.source_ref}`)) continue;
      const current = resolvePlan(state, at);
      state = planTransition(current, {
        // Replay reconstructs the ledger as it was applied, including
        // a grant that historically superseded a scheduled plan;
        // the P0-A guard governs new grants, not history.
        replace_pending: true,
        tier: asTier(g.tier), duration_days: g.duration_days,
        price_idr: g.amount_idr ?? null,
        mode: g.action === "downgrade-immediate" ? "immediate" : undefined,
        credit_days: g.credit_days ?? null,
        old_daily_price: dailyPrice(current.price_idr, current.duration_days)
          ?? offerDailyPrice(offers, current.tier),
        new_daily_price: dailyPrice(g.amount_idr, g.duration_days)
          ?? offerDailyPrice(offers, g.tier),
      }, at);
    } catch { /* event no longer applicable against replayed plan */ }
  }
  return resolvePlan(state, now);
}

/** v17 migration of stacked grants to one plan (fair, documented):
 *  highest active tier wins; per-tier latest expiry captures same-tier
 *  stacking. A lower timed tier's remaining value converts to credit
 *  days on the highest tier when offer prices are known; without
 *  prices it becomes a pending plan preserving the furthest expiry.
 *  A lower lifetime tier becomes a pending lifetime plan at the
 *  highest tier's expiry (its value cannot convert to finite days).
 *  Grant rows themselves are kept as history. */
export function migrateStackedGrants(
  grants: EntitlementGrant[], offers: OfferRow[], now = new Date(),
): PlanTransition {
  const usable = grants.filter((g) => !g.revoked_at && tierRank(g.tier) > 0);
  const active = usable.filter((g) => g.expires_at === null || new Date(g.expires_at) > now);
  const pool = active.length ? active
    : usable.filter((g) => g.expires_at && new Date(g.expires_at).getTime() + PLAN_GRACE_DAYS * DAY_MS > now.getTime());
  if (!pool.length)
    return { action: "noop", tier: "standard", expires_at: null, pending_tier: null,
      pending_duration_days: null, pending_starts_at: null, pending_price_idr: null,
      price_idr: null, duration_days: null, credit_days: 0, remaining_days: 0,
      explanation: "No active grant; Standard." };
  const byTier = new Map<TierSlot, string | null>();
  for (const g of pool) {
    const tier = asTier(g.tier);
    const prev = byTier.get(tier);
    if (prev === undefined || (prev !== null && (g.expires_at === null || g.expires_at > prev)))
      byTier.set(tier, g.expires_at);
  }
  const tiersDesc = [...byTier.keys()].sort((a, b) => tierRank(b) - tierRank(a));
  const top = tiersDesc[0];
  const topExpiry = byTier.get(top) ?? null;
  const basisOffer = offers.find((o) => o.tier === top && o.active === 1 && o.duration_days === 30 && o.price_idr > 0)
    ?? offers.find((o) => o.tier === top && o.active === 1 && o.duration_days && o.price_idr > 0);
  const out: PlanTransition = {
    action: "activate", tier: top, expires_at: topExpiry,
    pending_tier: null, pending_duration_days: null, pending_starts_at: null,
    pending_price_idr: null, price_idr: basisOffer?.price_idr ?? null,
    duration_days: basisOffer?.duration_days ?? null,
    credit_days: 0, remaining_days: 0,
    explanation: `Migrated to one plan: ${TIER_LABELS[top]}${topExpiry ? ` until ${longDate(topExpiry)}` : " lifetime"}.`,
  };
  if (topExpiry === null) return out; // lifetime top covers everything
  for (const lower of tiersDesc.slice(1)) {
    const lowerExpiry = byTier.get(lower) ?? null;
    if (lowerExpiry === null) {
      out.pending_tier = lower; out.pending_duration_days = null;
      out.pending_starts_at = topExpiry;
      out.explanation += ` Lifetime ${TIER_LABELS[lower]} is scheduled after it.`;
      break;
    }
    const remainingLower = Math.max(0, (new Date(lowerExpiry).getTime() - now.getTime()) / DAY_MS);
    const lowerDaily = offerDailyPrice(offers, lower);
    const topDaily = offerDailyPrice(offers, top);
    if (remainingLower > 0 && lowerDaily && topDaily) {
      const credit = remainingLower * lowerDaily / topDaily;
      out.credit_days = round2(credit);
      out.expires_at = new Date(new Date(topExpiry).getTime() + credit * DAY_MS).toISOString();
      out.explanation += ` Remaining ${TIER_LABELS[lower]} value converted to ${round2(credit)} ${TIER_LABELS[top]} credit days (until ${longDate(out.expires_at)}).`;
    } else if (new Date(lowerExpiry) > new Date(topExpiry)) {
      out.pending_tier = lower;
      out.pending_duration_days = round2((new Date(lowerExpiry).getTime() - new Date(topExpiry).getTime()) / DAY_MS);
      out.pending_starts_at = topExpiry;
      out.explanation += ` ${TIER_LABELS[lower]} is scheduled until ${longDate(lowerExpiry)} (furthest expiry preserved).`;
    }
    break; // only the highest lower tier can be pending/converted
  }
  return out;
}

/** No silent lifetime: a grant duration must be chosen — positive days
 *  or explicit null (lifetime). Undefined/invalid throws. */
export function requireExplicitDuration(v: unknown): number | null {
  if (v === null) return null;
  if (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 3650) return v;
  throw new Error("Choose an access duration (30 days, 365 days, or lifetime).");
}

/** Whether redeeming an invite adds anything under one-plan rules. */
export function inviteGrantNeeded(
  planRaw: PlanState, slot: string, durationDays: number | null, now = new Date(),
): boolean {
  if (tierRank(slot) === 0) return false;
  const plan = resolvePlan(planRaw, now);
  if (plan.tier !== "standard" && plan.expires_at === null) {
    // Lifetime current: covered at/above; a timed higher invite would
    // destroy the lifetime plan, only lifetime higher adds anything.
    return tierRank(slot) > tierRank(plan.tier) && durationDays === null;
  }
  if (plan.pending_tier && tierRank(plan.pending_tier) >= tierRank(slot)
      && (plan.pending_duration_days === null
        || (durationDays !== null && plan.pending_duration_days >= durationDays)
        || tierRank(plan.pending_tier) > tierRank(slot)))
    return false;
  return true;
}
/** Email recap cadence per plan (v54): none | weekly | daily. */
export const RECAP_CADENCES = ["none", "weekly", "daily"] as const;
export type RecapCadence = typeof RECAP_CADENCES[number];
export const parseRecapCadence = (v: unknown): RecapCadence =>
  (RECAP_CADENCES as readonly string[]).includes(v as string)
    ? (v as RecapCadence) : "none";
export interface TierRow {
  slot: TierSlot;
  benefits: string;
  recap_cadence: RecapCadence;
  /** JSON array of hidden system-benefit categories (owner-selected). */
  benefit_hidden: string;
  active: number;
  member_count: number;
}

export const tierInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  action: z.enum(MANAGE_ACTIONS.tiers),
  slot: z.enum(TIER_SLOTS).optional(),
  price_idr: z.number().int().min(0).max(100_000_000).optional(),
  benefits: z.string().trim().max(2000).refine(
    (v) => v.split("\n").filter(Boolean).length <= 8
      && v.split("\n").every((l) => l.trim().length <= 120),
    "max 8 benefit lines, 120 characters each").optional(),
  active: z.boolean().optional(),
  benefit_hidden: z.array(z.enum(["courses", "categories", "quests", "events", "feed", "quota_priority", "recap"])).max(7).optional(),
  recap_cadence: z.enum(["none", "weekly", "daily"]).optional(),
  user_id: z.string().max(80).optional(),
  resource_type: z.string().trim().max(40).optional(),
  resource_id: z.string().trim().max(80).optional(),
  offer_id: z.string().max(80).optional(),
  duration_days: z.number().int().positive().max(3650).nullable().optional(),
  // Assign downgrade mode: scheduled (default) or immediate forfeit.
  mode: z.enum(["scheduled", "immediate"]).optional(),
});


// ---------- Conversion gate (Stage 1): one model, every surface ----------
// gate_tier: free (visitor) | member (active member) | standard/premium/vip.
// gate_level: 0-9 minimum XP level. gate_mode: inherit | custom; lesson
// inherits module, module inherits course, course default member.
export const GATE_TIERS = ["free", "member", "standard", "premium", "vip"] as const;
export type GateTier = (typeof GATE_TIERS)[number];
export interface EffectiveGate { tier: GateTier; level: number }
export type GateDenyReason = "login" | "join" | "tier:premium" | "tier:vip" | `level:${number}`;
export interface GateActor {
  loggedIn: boolean; activeMember: boolean; tier: string;
  level: number; staff?: boolean; override?: boolean;
}
export interface GateResult { allowed: boolean; gate: EffectiveGate; denyReason: GateDenyReason | null }
const normGateTier = (v: string | null | undefined): GateTier =>
  (GATE_TIERS as readonly string[]).includes(v ?? "") ? (v as GateTier) : "member";
/** THE one gate-tier rank (Kontrak E): every door asks this or the
 *  gate answer below — no rank table lives anywhere else. Unknown
 *  non-empty tier = member (stricter, same as normGateTier); null/''
 *  = absent = free. Plan-slot rank stays tierRank in constants. */
export const GATE_TIER_RANK: Record<GateTier, number> = {
  free: 0, member: 1, standard: 1, premium: 2, vip: 3,
};
export const gateTierRank = (tier: string | null | undefined): number =>
  tier ? GATE_TIER_RANK[normGateTier(tier)] : GATE_TIER_RANK.free;
/** SQL twin generated from GATE_TIER_RANK (feed list/search clause,
 *  benefits buckets): ELSE is the member rank, covering member,
 *  standard and any unknown stored tier — never free. */
export const gateTierRankSql = (col: string): string =>
  `(CASE WHEN ${col} IS NULL OR ${col} = '' OR ${col} = 'free' THEN ${GATE_TIER_RANK.free}`
  + ` WHEN ${col} = 'premium' THEN ${GATE_TIER_RANK.premium}`
  + ` WHEN ${col} = 'vip' THEN ${GATE_TIER_RANK.vip} ELSE ${GATE_TIER_RANK.member} END)`;
/** Access-owner predicates (tier one-owner contract 2026-12-23):
 *  surfaces ask these instead of concluding paid/public/private or
 *  the standard alias from raw tier/visibility values. */
export const isPaidTier = (tier: string | null | undefined): tier is "premium" | "vip" =>
  tier === "premium" || tier === "vip";
export const isPublicGate = (gate: EffectiveGate): boolean =>
  gate.tier === "free" && gate.level === 0;
export const isPublicCommunity = (
  community: { visibility: string } | string | null | undefined,
): boolean =>
  (typeof community === "string" ? community : community?.visibility) === "public";
/** "standard" is the legacy alias of the member gate, normalized in
 *  this one place; every other value passes through untouched. */
export function normalizeGateTierAlias<T extends string | null | undefined>(tier: T): T | "member" {
  return tier === "standard" ? "member" : tier;
}
/** SQL twin of the Standard filter: gates a Standard member opens
 *  (unset/free/member/standard), generated from the rank table. */
export const standardGateSqlClause = (col: string): string => {
  const tiers = GATE_TIERS.filter((t) => GATE_TIER_RANK[t] <= GATE_TIER_RANK.member);
  return `(${col} IS NULL OR ${col} IN (${tiers.map((t) => `'${t}'`).join(", ")}))`;
};
/** Nearest custom ancestor wins; chain is [course, module?, lesson?].
 *  A course with no gate set defaults to member. sourceIndex is the
 *  chain position the gate came from (admin "from course/module" label). */
export function effectiveGateWithSource(
  chain: GateFields[],
): EffectiveGate & { sourceIndex: number } {
  for (let i = chain.length - 1; i >= 0; i--) {
    const node = chain[i];
    if (!node) continue;
    if (node.gate_mode === "custom" || i === 0) {
      const tier = node.gate_tier ? normGateTier(node.gate_tier) : "member";
      return { tier, level: Math.min(9, Math.max(0, node.gate_level ?? 0)), sourceIndex: i };
    }
  }
  return { tier: "member", level: 0, sourceIndex: 0 };
}
export function effectiveGate(chain: GateFields[]): EffectiveGate {
  const { tier, level } = effectiveGateWithSource(chain);
  return { tier, level };
}
/** One owner for the admin outline badge decision: a module/lesson
 *  shows its gate badge only when its effective gate differs from its
 *  parent's, compared by tier RANK (standard/member are one rank) and
 *  level — never by tier string. Chain is [course, module?, lesson?]. */
export function gateDiffersFromParent(chain: GateFields[]): boolean {
  if (chain.length < 2) return false;
  const child = effectiveGate(chain);
  const parent = effectiveGate(chain.slice(0, -1));
  return gateTierRank(child.tier) !== gateTierRank(parent.tier)
    || child.level !== parent.level;
}

// ---------- Gate Stage 2: one-click admin gate.set ----------
export type GateTarget = "course" | "module" | "lesson";
export interface GateSetInput {
  gate_tier?: string | null; gate_level?: number | null; gate_mode?: string | null;
}
export interface NormalizedGate { gate_tier: GateTier | null; gate_level: number; gate_mode: "inherit" | "custom" }
/** Pure normalization for gate.set. Course is always custom (nothing to
 *  inherit from); module/lesson inherit clears tier+level so the parent
 *  gate is the single source. "standard" is the legacy alias of "member"
 *  (segmented control shows Members). Level clamps to 0-9. */
export function normalizeGateInput(target: GateTarget, input: GateSetInput): NormalizedGate {
  if (target !== "course" && input.gate_mode === "inherit")
    return { gate_tier: null, gate_level: 0, gate_mode: "inherit" };
  const raw = normalizeGateTierAlias(input.gate_tier);
  return {
    gate_tier: normGateTier(raw),
    gate_level: Math.min(9, Math.max(0, Math.floor(input.gate_level ?? 0))),
    gate_mode: "custom",
  };
}
// Gate capability truth lives in admin-team.ts (canSetGate = owner
// only, canViewGates = staff). The old role-only canSetGate here said
// staff could set gates while every server route required the owner
// (C2) — do not re-add a role-only gate predicate.
/** Plan slot a gate belongs to (badges/filters): premium/vip gates
 *  are that plan's; free/member/standard gates are Standard's. */
export function tierSlotForGate(tier: string | null | undefined): TierSlot {
  return isPaidTier(tier) ? (tier as TierSlot) : "standard";
}
export function gateLabel(gate: EffectiveGate): string {
  const base = gate.tier === "free" ? "Free" : gate.tier === "member" ? "Members"
    : TIER_LABELS[gate.tier as TierSlot];
  return gate.level > 0 ? `${base} · Level ${gate.level}` : base;
}
/** Server-side entitlement: staff/override bypass; free passes visitors;
 *  everything else needs an active member meeting tier AND level. */
export function resolveGate(
  chain: GateFields[], actor: GateActor,
): GateResult {
  const gate = effectiveGate(chain);
  if (actor.staff || actor.override) return { allowed: true, gate, denyReason: null };
  if (isPublicGate(gate)) return { allowed: true, gate, denyReason: null };
  if (!actor.loggedIn) return { allowed: false, gate, denyReason: "login" };
  if (!actor.activeMember) return { allowed: false, gate, denyReason: "join" };
  if (isPaidTier(gate.tier)
      && tierRank(actor.tier) < tierRank(gate.tier))
    return { allowed: false, gate, denyReason: `tier:${gate.tier}` };
  if (actor.level < gate.level)
    return { allowed: false, gate, denyReason: `level:${gate.level}` };
  return { allowed: true, gate, denyReason: null };
}
/**
 * One gate answer for an already-effective gate (postGate/effectiveGate
 * output): matrix, mention recipients and email audience all ask this
 * instead of re-implementing tier/level/staff/override checks. The
 * actor must carry staff/override truth — omitting them is how
 * mention/email used to disagree with the read gate.
 */
export function resolveEffectiveGate(
  gate: EffectiveGate, actor: GateActor,
): GateResult {
  return resolveGate(
    [{ gate_tier: gate.tier, gate_level: gate.level, gate_mode: "custom" }], actor);
}
export function effectiveGateAllows(
  gate: EffectiveGate,
  actor: { tier: string; level: number; staff?: boolean; override?: boolean;
    activeMember?: boolean },
): boolean {
  return resolveEffectiveGate(gate,
    { loggedIn: true, activeMember: actor.activeMember ?? true,
      tier: actor.tier, level: actor.level,
      staff: actor.staff, override: actor.override }).allowed;
}
// ---------- Unified resource gate + derived plan benefits (v17) ----------
// One gate {audience, level} for course/module/lesson/quest/event/
// category/post. Audience: free (visitor) | member (Standard+) |
// premium | vip (category/post default free/inherit is stored
// explicitly in gate_tier).
export type ResourceKind = "course" | "module" | "lesson" | "quest" | "event" | "category" | "post";
export const RESOURCE_KINDS: ResourceKind[] = ["course", "module", "lesson", "quest", "event", "category", "post"];
export function gateForResource(row: {
  gate_tier?: string | null; gate_level?: number | null;
}): EffectiveGate {
  const tier = row.gate_tier ? normGateTier(normalizeGateTierAlias(row.gate_tier))
    : "member";
  return { tier, level: Math.min(9, Math.max(0, row.gate_level ?? 0)) };
}
/** Batch A redaction owner: a locked event's details never leave
 *  the server in any form — no excerpt teaser. Calendar and MCP are
 *  consumers; neither re-implements which fields are secret. */
export function redactLockedEvent<T extends Record<string, unknown>>(
  row: T, allowed: boolean,
): T {
  if (allowed) return row;
  const { join_url: _join, ...rest } = row;
  return { ...rest, description: "", description_pt: null,
    location: "" } as unknown as T;
}
/** Post gate: the stricter of per-post audience and category gate.
 *  A member-chosen audience can narrow a post, never widen it past
 *  the category the admin gated (no Free post inside Premium). */
export function postGate(post: {
  gate_tier?: string | null; gate_level?: number | null;
  category_gate_tier?: string | null; category_gate_level?: number | null;
}): EffectiveGate {
  const norm = (t?: string | null) => t ? normGateTier(normalizeGateTierAlias(t)) : null;
  const postTier = norm(post.gate_tier);
  const catTier = norm(post.category_gate_tier);
  const tier = gateTierRank(postTier) >= gateTierRank(catTier)
    ? (postTier ?? catTier ?? "free") : (catTier ?? "free");
  const level = Math.min(9, Math.max(0,
    post.gate_tier ? (post.gate_level ?? 0) : 0,
    post.category_gate_tier ? (post.category_gate_level ?? 0) : 0));
  return { tier, level };
}
export interface ResourceGateRow {
  kind: ResourceKind; id: string; title: string;
  gate_tier: string | null; gate_level: number; gate_mode?: string | null;
  read_only?: boolean; status?: string;
  stored_gate_tier?: string | null;
  /** Effective (stricter-of / inherited) gate when it differs from the
   *  stored one; gate_tier/gate_level already carry the effective
   *  values, stored_* carry what the matrix select edits. */
  effective_gate_tier?: string | null; effective_gate_level?: number;
  stored_gate_level?: number;
  ends_at?: string | null; parent_gate_tier?: string | null;
}
export interface DerivedBenefits {
  counts: Record<ResourceKind, number>;
  names: Record<ResourceKind, string[]>;
  levelGated?: Record<ResourceKind, boolean>;
  /** Quota/priority lines from real config (tier-experience). */
  experience?: string[];
  /** Email recap cadence from the tier row (v54). */
  recapCadence?: RecapCadence;
}
const BENEFIT_LABEL: Record<ResourceKind, [string, string]> = {
  course: ["course", "courses"], module: ["module", "modules"], lesson: ["lesson", "lessons"],
  quest: ["quest", "quests"], event: ["event", "events"], category: ["category", "categories"],
  post: ["post", "posts"],
};
/** Plan benefits derived from the real gates: a resource is promised
 *  to a tier only when that tier's audience actually unlocks it.
 *  Level-gated resources are named with their level so the promise
 *  stays honest. Admin supplementary text is appended by callers. */
export function derivedBenefits(
  resources: ResourceGateRow[], now: Date = new Date(),
): Record<TierSlot, DerivedBenefits> {
  const out = {} as Record<TierSlot, DerivedBenefits>;
  for (const slot of TIER_SLOTS) {
    const counts = Object.fromEntries(RESOURCE_KINDS.map((k) => [k, 0])) as Record<ResourceKind, number>;
    const names = Object.fromEntries(RESOURCE_KINDS.map((k) => [k, [] as string[]])) as Record<ResourceKind, string[]>;
    const levelGated = Object.fromEntries(RESOURCE_KINDS.map((k) => [k, false])) as Record<ResourceKind, boolean>;
    for (const r of resources) {
      if (r.gate_mode === "inherit") continue; // opens with its parent, counted there
      if (r.kind === "event" && r.ends_at && new Date(r.ends_at) <= now) continue; // past event is not a benefit
      if (r.kind === "post" && r.stored_gate_tier === null) continue; // inherits category, counted there
      if ((r.kind === "module" || r.kind === "lesson") && r.parent_gate_tier
        && gateTierRank(r.gate_tier ?? "member") <= gateTierRank(r.parent_gate_tier)) continue; // inside counted course
      if (gateTierRank(r.gate_tier ?? "member") > tierRank(slot) + 1) continue;
      counts[r.kind]++;
      const level = r.effective_gate_level ?? r.gate_level;
      if (level > 1) levelGated[r.kind] = true;
      names[r.kind].push(level > 1 ? `${r.title} (Level ${level})` : r.title);
    }
    // No pre-rendered lines here: planBenefitLines() is the one
    // surface format, derived from counts + levelGated.
    out[slot] = { counts, names, levelGated, experience: [] };
  }
  return out;
}
// ---------- Plan benefit summary (one list, every surface) ----------
// Plans sells a comparison summary; Classroom is the catalog. System
// benefits are tier-labelled counts ("50 Premium courses"), never
// "+N courses" and never a name list that breaks at scale. The owner
// selects which categories show; manual lines are additional, below
// the selected system lines, never a replacement.
export const BENEFIT_CATEGORIES = ["courses", "categories", "quests", "events", "feed", "quota_priority", "recap"] as const;
export type BenefitCategory = typeof BENEFIT_CATEGORIES[number];
export const BENEFIT_CATEGORY_LABELS: Record<BenefitCategory, string> = {
  courses: "Courses", categories: "Categories", quests: "Quests",
  events: "Events", feed: "Feed access", quota_priority: "Quota & priority",
  recap: "Email recap",
};
export function parseBenefitHidden(raw: string | string[] | null | undefined): BenefitCategory[] {
  let v: unknown = raw;
  if (typeof raw === "string") { try { v = JSON.parse(raw || "[]"); } catch { v = []; } }
  return Array.isArray(v)
    ? [...new Set(v.filter((x): x is BenefitCategory =>
        (BENEFIT_CATEGORIES as readonly string[]).includes(x as string)))]
    : [];
}
const BENEFIT_KIND: [BenefitCategory, ResourceKind][] = [
  ["courses", "course"], ["categories", "category"],
  ["quests", "quest"], ["events", "event"],
];
export function planBenefitLines(
  slot: TierSlot,
  derived: Record<TierSlot, DerivedBenefits> | null | undefined,
  opts: { hidden?: string | string[] | null; manual?: string | null; soldSlots?: TierSlot[] } = {},
): string[] {
  const hidden = new Set(parseBenefitHidden(opts.hidden));
  const sold = opts.soldSlots ?? TIER_SLOTS;
  const below: TierSlot | null = slot === "standard" ? null
    : slot === "vip" && sold.includes("premium") ? "premium" : "standard";
  const lines: string[] = [];
  if (below) lines.push(`Everything in ${TIER_LABELS[below]}`);
  let levelNoteUsed = false;
  for (const [cat, kind] of BENEFIT_KIND) {
    if (hidden.has(cat) || !derived) continue;
    const total = derived[slot]?.counts[kind] ?? 0;
    const n = below ? total - (derived[below]?.counts[kind] ?? 0) : total;
    if (n <= 0) continue;
    const [one, many] = BENEFIT_LABEL[kind];
    const tierWord = slot === "standard" ? (kind === "course" ? "free " : "") : `${TIER_LABELS[slot]} `;
    let line = `${n} ${tierWord}${n === 1 ? one : many}`;
    if (!levelNoteUsed && derived[slot]?.levelGated?.[kind]) {
      line += " (some at higher levels)"; levelNoteUsed = true;
    }
    lines.push(line);
  }
  if (slot === "standard" && !hidden.has("feed")) lines.push("Feed access");
  if (!hidden.has("quota_priority"))
    lines.push(...(derived?.[slot]?.experience ?? []));
  const recapCadence = derived?.[slot]?.recapCadence;
  const belowCadence = below ? derived?.[below]?.recapCadence : undefined;
  if (!hidden.has("recap") && recapCadence && recapCadence !== "none"
      && recapCadence !== belowCadence)
    lines.push(recapCadence === "daily"
      ? "Daily email recap" : "Weekly email recap");
  // Manual = additional, below the selected system lines — but never a
  // repeat of one. Exact repeats dedupe via supplementaryBenefits;
  // the common legacy manual lines that restate a system line in other
  // words ("All Premium courses", "All courses included", "Community
  // feed access" inherited via "Everything in …") drop too. A manual
  // line naming a higher tier than this slot is not a duplicate.
  const tierWords = ["standard", "premium", "vip"].slice(0, tierRank(slot) + 1);
  const restatesSystem = (line: string): boolean => {
    const l = line.trim().toLowerCase().replace(/[.!]+$/, "");
    if (/^(community )?feed access$/.test(l))
      return slot !== "standard" || !hidden.has("feed");
    const all = l.match(/^all (?:(free|standard|premium|vip) )?(courses?|categories|quests?|events?)( included)?$/);
    if (!all) return false;
    if (all[1] && all[1] !== "free" && !tierWords.includes(all[1])) return false;
    const kind = { course: "course", courses: "course", categories: "category",
      quest: "quest", quests: "quest", event: "event", events: "event" }[all[2]];
    const cat = BENEFIT_KIND.find(([, k]) => k === kind)?.[0];
    // Duplicate only when that kind's system line (or the tier below
    // it, via "Everything in …") is actually shown.
    return !!cat && !hidden.has(cat) && !!derived
      && (derived[slot]?.counts[kind as ResourceKind] ?? 0) > 0;
  };
  lines.push(...supplementaryBenefits(opts.manual, lines)
    .filter((line) => !restatesSystem(line)));
  return lines;
}
export const resourceInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  action: z.enum(MANAGE_ACTIONS.resources),
  kind: z.enum(["course", "module", "lesson", "quest", "event", "category", "post"]).optional(),
  id: z.string().max(80).optional(),
  items: z.array(z.object({
    kind: z.enum(["course", "module", "lesson", "quest", "event", "category", "post"]),
    id: z.string().max(80),
  })).max(500).optional(),
  // null gate_tier = inherit (module/lesson/post only).
  gate_tier: z.enum(["free", "member", "premium", "vip"]).nullable().optional(),
  gate_level: z.number().int().min(0).max(9).optional(),
  gate_read_only: z.boolean().optional(),
  // Pagination phase 3: per-group pager/search (ResourcesTab).
  group: z.enum(["course", "module", "lesson", "quest", "event", "category", "post"]).optional(),
  page: z.number().int().min(1).max(100000).optional(),
  pages: z.record(z.string(), z.number().int().min(1).max(100000)).optional(),
  page_size: z.number().int().min(1).max(100).optional(),
  q: z.string().trim().max(200).optional(),
});

// ---------- Invites (Slice 4) ----------

export interface InviteRow {
  id: string;
  code: string;
  tier: TierSlot;
  email: string | null;
  max_uses: number;
  uses: number;
  status: string;
  created_at: string;
  expires_at: string | null;
  // Access duration granted on redeem: days, or null = lifetime.
  // Legacy invites (pre-A2) read null: they were a lifetime promise.
  duration_days: number | null;
}

export const inviteInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  action: z.enum(MANAGE_ACTIONS.invites),
  ids: z.array(z.string().max(80)).max(500).optional(),
  tier: z.enum(TIER_SLOTS).optional(),
  email: z.string().trim().email().max(254).optional(),
  max_uses: z.number().int().min(1).max(1000).optional(),
  id: z.string().max(80).optional(),
  expires_days: z.number().int().min(0).max(365).optional(),
  // Explicit access duration for a paid-tier invite (null = lifetime);
  // required on create/email for premium/vip, never silently lifetime.
  duration_days: z.number().int().positive().max(3650).nullable().optional(),
  status: z.enum(["active", "revoked"]).optional(),
  search: z.string().trim().max(120).optional(),
  page: z.number().int().min(1).max(100000).optional(),
});

// Pure invite validity: active, uses left, email match when bound.
/** Invite expiry (bug hunt 2): omitted -> 30 days, explicit 0 -> never. */
export function inviteExpiresAt(expiresDays: number | undefined, now: Date = new Date()): string | null {
  if (expiresDays === 0) return null;
  return new Date(now.getTime() + (expiresDays ?? 30) * 24 * 3600 * 1000).toISOString();
}

export function inviteUsable(
  invite: { status: string; uses: number; max_uses: number; email: string | null; expires_at?: string | null },
  userEmail: string,
  now: Date = new Date(),
): boolean {
  if (invite.status !== "active") return false;
  if (invite.expires_at && new Date(invite.expires_at) <= now) return false;
  if (invite.uses >= invite.max_uses) return false;
  if (invite.email && invite.email.toLowerCase() !== userEmail.toLowerCase()) return false;
  return true;
}

// ---------- Classroom (Slice 5) ----------

export interface GateFields {
  gate_tier?: string | null;
  gate_level?: number | null;
  gate_mode?: string | null;
}
export interface CourseRow extends GateFields {
  id: string;
  title: string;
  description: string;
  description_pt?: string;
  cover_url: string;
  status: string;
  sort_order: number;
  outcome?: string;
  prerequisite_course_id?: string | null;
  bloom?: BloomLevel | null;
  teaser_mode?: TeaserMode | null;
  topics?: TopicRef[];
  lesson_count: number;
  done_count: number;
  completions: number;
  /** Server gate answer for the grant-picker member (list-admin
   *  with user_id): resolveGate, never computed in the browser. */
  member_has_access?: boolean;
}

export interface ModuleRow extends GateFields {
  id: string;
  course_id: string;
  title: string;
}

export interface LessonRow extends GateFields {
  id: string;
  course_id: string;
  module_id: string | null;
  title: string;
  body?: string;
  body_pt?: string;
  video_url: string;
  video_aspect?: string;
  bloom?: BloomLevel | null;
  teaser_mode?: TeaserMode | null;
  done: boolean;
}

export const classroomInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  action: z.enum(MANAGE_ACTIONS.classroom),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  description_pt: z.string().max(120000).optional(),
  course_id: z.string().max(80).optional(),
  lesson_id: z.string().max(80).optional(),
  body: z.string().trim().max(20000).optional(),
  // Link or whole iframe embed code; canonicalized at the
  // classroom door, raw HTML never stored.
  video_url: z.string().trim().max(4000).refine((v) => !v
    || (MEDIA_PATH_RE.test(v) && kindFromSrc(v) === "video")
    || parseEmbedInput(v, "lesson-header").ok,
  `Video must be a ${providerLabels("lesson-header")} link or embed code`).optional(),
  cover_url: z.string().trim().max(500).refine((v) => isSafeUrl(v), "Cover must be an http(s) or site-relative URL").optional(),
  module_id: z.string().max(80).optional(),
  body_pt: z.string().max(200000).optional(),
  status: z.enum(["draft", "published"]).optional(),
  target: z.enum(["course", "module", "lesson"]).optional(),
  target_id: z.string().max(80).optional(),
  direction: z.enum(["up", "down"]).optional(),
  // Stage 3: admin list search/filter/pagination, drag reorder, bulk.
  search: z.string().trim().max(200).optional(),
  tier: z.enum(TIER_SLOTS).optional(),
  // Fase 2: server-side topic filter for the admin course list
  // (category id, kind='course'); kills the per-page client filter.
  topic_id: z.string().max(80).optional(),
  // Grant picker: annotate member_has_access for this member.
  user_id: z.string().max(80).optional(),
  page: z.number().int().min(1).max(100000).optional(),
  page_size: z.number().int().min(1).max(100).optional(),
  before_id: z.string().max(80).nullable().optional(),
  ids: z.array(z.string().max(80)).max(100).optional(),
  bulk_action: z.enum(["publish", "unpublish", "delete"]).optional(),
  // Gate Stage 2: one-click gate.set (target/target_id name the row).
  gate_tier: z.enum(GATE_TIERS).optional(),
  gate_level: z.number().int().min(0).max(9).optional(),
  gate_mode: z.enum(["inherit", "custom"]).optional(),
  apply_to_children: z.boolean().optional(),
  // Phase B taxonomy/Bloom (data, never a gate).
  outcome: z.string().trim().max(300).optional(),
  prerequisite_course_id: z.string().max(80).nullable().optional(),
  bloom: bloomSchema,
  teaser_mode: teaserSchema,
  category_ids: z.array(z.string().max(80)).max(20).optional(),
});

// ---------- Membership gate (P0 security) ----------
// Sign-in IS joining (Henry, 2026-12-17): auto-join only for a
// public, open community. Private or invite-only communities require
// an explicit join (valid invite when join_mode=invite); opening a
// tab there must never create membership.
export interface GateCommunity { visibility: string; join_mode: string }
export type GateUser = { role?: number } | null | undefined;
const isStaffGate = (user: GateUser) => canRoleNumber(user?.role, "gate.view");
export function autoJoinAllowed(c: GateCommunity): boolean {
  return !isPrivateCommunity(c) && c.join_mode !== "invite";
}
/** Feed/About read: public content is world-readable, private needs an
 *  active membership; banned/left accounts read nothing while signed in. */
export function canReadPublic(c: GateCommunity, user: GateUser, status: string | null): boolean {
  if (isStaffGate(user)) return true;
  if (status && status !== "active") return false;
  if (isPrivateCommunity(c)) return status === "active";
  return true;
}
/** The readable-by door for public surfaces (About/feed): same
 *  answer as canReadPublic, named for surface callers. */
export function communityReadableBy(
  c: GateCommunity, user: GateUser, status: string | null,
): boolean {
  return canReadPublic(c, user, status);
}
/** Inside tabs (classroom/calendar/members/plans/quests/leaderboard/post):
 *  private OR invite-only needs active membership; public+open stays
 *  browsable, but banned/left are blocked everywhere. */
export function canReadInside(c: GateCommunity, user: GateUser, status: string | null): boolean {
  if (isStaffGate(user)) return true;
  if (status && status !== "active") return false;
  if (isPrivateCommunity(c) || c.join_mode === "invite") return status === "active";
  return true;
}
/** Every member write requires an active membership (staff bypass). */
export function writeAllowed(role: number, status: string | null): boolean {
  return canRoleNumber(role, "gate.view") || status === "active";
}
/** Invite redeem is never a ban/leave bypass: active members only (P1-8). */
export function inviteRedeemAllowed(status: string | null | undefined): boolean {
  return status === "active";
}
// P1-13: only allowlisted, human-written messages reach the client.
// DB/driver/Zod internals (SQL text, constraint names, schema paths)
// collapse to a generic fallback; the real error stays server-side.
const USER_FACING_ERRORS = new Set([
  "Another category already uses that name", "Category label needs letters or numbers",
  "Topic not found", "Course not found", "Slowmode only applies to feed categories",
  "A course cannot be its own prerequisite",
  "Cover must be a URL", "Email is not configured yet. Set up Mailketing first.",
  "End must be after start", "Event not found", "Join link must start with https://",
  "Lesson not found", "Link must start with https://", "Parent comment not found",
  "Post not found", "Quest already approved — points earned", "Quest not found",
  "Rating must be 1-5", "Submission already reviewed", "Submission is too long",
  "Submission not found", "Only a pending submission can be withdrawn",
  "This course is for a higher tier", "This event is for a higher tier",
  "This invite is no longer active", "This quest is for a higher tier",
  "Title is required", "Title, start and end are required",
  "Write your submission or add a link", "Your membership is not active.",
  "Standard is free — no payment needed.", "That plan is not available.",
  "You already have this plan or a higher one.",
  "You already have lifetime access to this plan.",
  "Online payment price is not set for this plan yet. Contact the admin.",
  "Bank account is not configured yet. Contact the admin before paying.",
  "Could not allocate a unique payment amount. Try again shortly.",
  "Only email invites can be resent",
  "Choose an access duration (30 days, 365 days, or lifetime).",
  "Offers are 30 days, 365 days, or lifetime.",
  "That member is not active.",
  "Lifetime plan has no expiry to schedule after. Confirm an immediate downgrade to forfeit it.",
  "Your plan is in its 3-day grace period (read-only). Renew to post, comment, or submit again.",
  "This category is read-only.",
  "This post is for a higher tier",
  "This category is for a higher tier",
  "That downgrade is already scheduled. Cancel it on Plans first if you want to change it.",
  "Choose a category.", "Write a comment first.",
  "Comment is too long — max 5,000 characters.",
]);
export function safeErrorMessage(e: unknown, fallback: string): string {
  if (e instanceof Error && e.name === "ZodError")
    return "Please check your input and try again.";
  if (e instanceof Error && USER_FACING_ERRORS.has(e.message)) return e.message;
  if (e instanceof Error && /^You have lifetime (Premium|VIP) — only a lifetime (Premium|VIP) keeps that\.$/.test(e.message))
    return e.message;
  if (e instanceof Error && /^Reach Level [1-9] to (post|comment) — \d+ points? to go\.$/.test(e.message))
    return e.message;
  if (e instanceof Error && /^Slowmode: wait \d+s before posting in this category again\.$/.test(e.message))
    return e.message;
  if (e instanceof Error && /^Daily post limit reached: your (Standard|Premium|VIP) plan allows \d+ posts? per day\. Try again tomorrow \(Asia\/Makassar\)(, or upgrade your plan for a higher limit\.|\.)$/.test(e.message))
    return e.message;
  return fallback;
}
// ---------- Calendar (Slice 6): Skool events, tier-gated like courses ----------

export interface EventRow {
  id: string;
  title: string;
  description: string;
  description_pt?: string;
  starts_at: string;
  ends_at: string;
  timezone: string;
  location: string;
  join_url: string;
  cover_url: string;
  gate_tier?: string | null;
  gate_level?: number | null;
  status: string;
  // v26 Stage 4: participant cap set by admin (null/0 = unlimited).
  capacity?: number | null;
  going_count: number;
  my_rsvp: string | null;
}

export const eventInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  action: z.enum(MANAGE_ACTIONS.events),
  id: z.string().max(80).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).optional(),
  description_pt: z.string().max(120000).optional(),
  starts_at: z.string().trim().max(40).optional(),
  ends_at: z.string().trim().max(40).optional(),
  timezone: z.string().trim().min(1).max(60).optional(),
  location: z.string().trim().max(300).optional(),
  join_url: z.string().trim().max(500).refine((v) => isSafeUrl(v, { httpsOnly: true }), "Join link must start with https://").optional(),
  cover_url: z.string().trim().max(500).refine((v) => isSafeUrl(v), "Cover must be an http(s) or site-relative URL").optional(),
  gate_tier: z.enum(["free", "member", "premium", "vip"]).optional(),
  gate_level: z.number().int().min(0).max(9).optional(),
  // Participant quota (null/0 = unlimited seats).
  capacity: z.number().int().min(0).max(100000).nullable().optional(),
  status: z.enum(["draft", "published"]).optional(),
  page: z.number().int().min(1).max(100000).optional(),
});
export type EventInput = z.infer<typeof eventInputSchema>;

// Pure month-grid cells (Mon-first, Skool/21st pattern): 42 cells covering
// the month, each with its YYYY-MM-DD key in the event timezone-agnostic
// UTC calendar the page groups by.
export function monthCells(year: number, month: number): { key: string; day: number; inMonth: boolean }[] {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const start = Date.UTC(year, month - 1, 1 - lead);
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start + i * 86400000);
    return {
      key: d.toISOString().slice(0, 10),
      day: d.getUTCDate(),
      inMonth: d.getUTCMonth() === month - 1,
    };
  });
}

export function validEventTimes(startsAt: string, endsAt: string): boolean {
  const s = new Date(startsAt).getTime();
  const e = new Date(endsAt).getTime();
  return Number.isFinite(s) && Number.isFinite(e) && e > s;
}

// Add-to-calendar links (Skool modal pattern): Google/Outlook/Yahoo URLs
// + a downloadable .ics data URI (Apple/Other). Pure + unit-tested.
const calStamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsEscape = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
export function addToCalendarLinks(e: { communityName?: string;
  id: string; title: string; description: string; starts_at: string; ends_at: string;
  location: string; join_url: string;
}): { google: string; outlook: string; yahoo: string; ics: string } {
  const details = [e.description, e.join_url].filter(Boolean).join("\n");
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:-//${e.communityName || siteConfig.community.name}//Calendar//EN`,
    "BEGIN:VEVENT", `UID:${e.id}@${siteConfig.domain}`,
    `DTSTAMP:${calStamp(new Date().toISOString())}`,
    `DTSTART:${calStamp(e.starts_at)}`, `DTEND:${calStamp(e.ends_at)}`,
    `SUMMARY:${icsEscape(e.title)}`,
    ...(details ? [`DESCRIPTION:${icsEscape(details)}`] : []),
    ...(e.location ? [`LOCATION:${icsEscape(e.location)}`] : []),
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  return {
    google: `https://calendar.google.com/calendar/render?${q({ action: "TEMPLATE", text: e.title, dates: `${calStamp(e.starts_at)}/${calStamp(e.ends_at)}`, details, location: e.location })}`,
    outlook: `https://outlook.live.com/calendar/0/deeplink/compose?${q({ path: "/calendar/action/compose", rru: "addevent", subject: e.title, startdt: e.starts_at, enddt: e.ends_at, body: details, location: e.location })}`,
    yahoo: `https://calendar.yahoo.com/?${q({ v: "60", title: e.title, st: calStamp(e.starts_at), et: calStamp(e.ends_at), desc: details, in_loc: e.location })}`,
    ics: `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`,
  };
}

// ---------- Gamification (Slice 7): points, levels, quests ----------
// Skool: +1 per like received. Differentiation (owner): quest submissions
// reviewed by a human mentor grant points; lessons grant small points.
// Skool-scale thresholds (verified live Clief Notes points modal).
// Quest points are admin-set and larger than likes, so levels stay
// meaningful even though quests accelerate progress.
// Config + defaults are defined with the Community types above; the
// functions below take the owner's config (default = pre-slice values).
export function levelTitle(level: number, config: LevelConfig = DEFAULT_LEVEL_CONFIG): string {
  return config.titles[Math.min(9, Math.max(1, level)) - 1];
}
export function levelForPoints(points: number, config: LevelConfig = DEFAULT_LEVEL_CONFIG): number {
  let level = 1;
  config.thresholds.forEach((t, i) => { if (points >= t) level = i + 1; });
  return level;
}
export function pointsToNextLevel(points: number, config: LevelConfig = DEFAULT_LEVEL_CONFIG): number | null {
  const next = config.thresholds[levelForPoints(points, config)];
  return next === undefined ? null : Math.max(0, next - points);
}
/** One progress shape for self card / rail / gate CTAs. */
export function levelProgress(points: number, config: LevelConfig = DEFAULT_LEVEL_CONFIG) {
  const level = levelForPoints(points, config);
  const floor = config.thresholds[level - 1];
  const ceil = config.thresholds[level] as number | undefined;
  return {
    points, level, title: levelTitle(level, config), floor, ceil: ceil ?? null,
    toNext: ceil === undefined ? null : Math.max(0, ceil - points),
    pct: ceil === undefined ? 100
      : Math.min(100, Math.max(0, Math.round(((points - floor) / (ceil - floor)) * 100))),
  };
}
// ---------- Gate Stage 3: level gates on actions + leaderboard ----------
// Admin settings on the community row, default 0 = off (every member).
// Staff always bypass, same bar as every other gate.
export function normalizeMinLevel(value: unknown): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(9, Math.max(0, n)) : 0;
}
export function actionLevelAllowed(role: number, level: number, minLevel: number): boolean {
  return canRoleNumber(role, "gate.view") || normalizeMinLevel(minLevel) === 0 || level >= normalizeMinLevel(minLevel);
}
/** Points still needed to reach a gate level (0 when already there). */
export function pointsToLevel(points: number, targetLevel: number, config: LevelConfig = DEFAULT_LEVEL_CONFIG): number {
  const t = config.thresholds[Math.min(9, Math.max(1, targetLevel)) - 1];
  return Math.max(0, t - points);
}
export function levelGateMessage(action: "post" | "comment", minLevel: number, points: number, config: LevelConfig = DEFAULT_LEVEL_CONFIG): string {
  const need = pointsToLevel(points, minLevel, config);
  return `Reach Level ${minLevel} to ${action} — ${need} point${need === 1 ? "" : "s"} to go.`;
}
export type UnlockKind = "course" | "module" | "lesson" | "quest" | "event";
export interface UnlockRow { gate_level: number; kind: UnlockKind; n: number }
const UNLOCK_PLURAL: Record<UnlockKind, string> = {
  course: "courses", module: "modules", lesson: "lessons", quest: "quests", event: "events",
};
/** Ladder labels per level, e.g. { 2: ["1 course", "3 lessons"] }.
 *  Level 0/1 gates open for everyone, so they are not "unlocks". */
export function summarizeUnlocks(rows: UnlockRow[]): Record<number, string[]> {
  const out: Record<number, string[]> = {};
  for (const r of rows) {
    const level = normalizeMinLevel(r.gate_level);
    if (level <= 1 || r.n <= 0) continue;
    (out[level] ??= []).push(r.n === 1 ? `1 ${r.kind}` : `${r.n} ${UNLOCK_PLURAL[r.kind]}`);
  }
  return out;
}
export interface DirectoryMember {
  user_id: string; display_name: string; avatar_url?: string; bio: string; tier: string;
  joined_at: string; points: number; post_count: number;
  comment_count: number; lessons_done: number; is_owner: number;
  /** Label only: live EmDash role, set by gamification. */
  live_role: number;
}
// Directory label from live membership role. Display only.
export function directoryRoleLabel(isOwner: number, liveRole: number): string | null {
  if (isOwner === 1) return "(Owner)";
  if (canRoleNumber(liveRole, "classroom.manage")) return "(Editor)";
  if (canRoleNumber(liveRole, "gate.view")) return "(Moderator)";
  return null;
}
export interface LeaderboardRow {
  user_id: string; display_name: string; avatar_url?: string; tier: string;
  points: number; total_points: number; is_owner: number;
  level?: number; level_title?: string;
}
export interface QuestRow {
  id: string; title: string; description: string; description_pt?: string; points: number;
  gate_tier?: string | null; gate_level?: number | null;
  sort_order?: number; related_course_id?: string | null;
  bloom?: BloomLevel | null; topics?: TopicRef[];
  status: string; created_at: string;
  submission_count: number; approved_count: number;
  my_status: string | null; my_note: string | null; my_submission_id?: string | null;
  my_body?: string | null; my_body_pt?: string | null; my_link_url?: string | null;
}
export interface SubmissionRow {
  id: string; quest_id: string; quest_title: string; quest_points: number;
  user_id: string; display_name: string; body: string; body_pt?: string; link_url: string;
  status: string; review_note: string; created_at: string; reviewed_at: string | null;
}
export const questInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  action: z.enum(MANAGE_ACTIONS.quests),
  id: z.string().max(80).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).optional(),
  description_pt: z.string().max(120000).optional(),
  points: z.number().int().min(1).max(1000).optional(),
  gate_tier: z.enum(["free", "member", "premium", "vip"]).optional(),
  gate_level: z.number().int().min(0).max(9).optional(),
  status: z.enum(["draft", "published"]).optional(),
  submission_id: z.string().max(80).optional(),
  decision: z.enum(["approved", "rejected"]).optional(),
  review_note: z.string().trim().max(500).optional(),
  sort_order: z.number().int().min(0).max(100000).optional(),
  related_course_id: z.string().max(80).nullable().optional(),
  bloom: bloomSchema,
  category_ids: z.array(z.string().max(80)).max(20).optional(),
  page: z.number().int().min(1).max(100000).optional(),
  queue_page: z.number().int().min(1).max(100000).optional(),
});
export type QuestInput = z.infer<typeof questInputSchema>;

/** Only http(s) (and site-relative) URLs may be stored/rendered for
 * lesson links, images and video embeds — blocks javascript:/data: XSS. */
export function isSafeUrl(raw: string, opts?: { httpsOnly?: boolean }): boolean {
  const url = (raw ?? "").trim();
  if (!url) return true;
  if (!opts?.httpsOnly && url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password || !parsed.hostname) return false;
    return opts?.httpsOnly
      ? parsed.protocol === "https:"
      : parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch { return false; }
}

/** Profile photos (Google sign-in): only a plain https URL may be stored
 *  in community_profiles.avatar_url or rendered as an <img src>. Anything
 *  else (http, data:, javascript:, credentials-in-URL, over-long) -> "".
 *  Returns the trimmed URL when valid so callers store/render one form. */
export function safeAvatarUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const url = raw.trim();
  if (!url || url.length > 500) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return "";
    return url;
  } catch { return ""; }
}

/** Defensively read a profile photo off an auth identity. EmDash's
 *  locals.user is @emdash-cms/auth `User` with `avatarUrl` (Google OAuth
 *  maps the OIDC `picture` claim onto it at account creation); the other
 *  spellings cover other providers/shapes so a rename never breaks sync.
 *  Always returns a safeAvatarUrl()-validated string ("" when absent). */
export function avatarUrlFromIdentity(user: unknown): string {
  if (!user || typeof user !== "object") return "";
  const u = user as Record<string, unknown>;
  for (const key of ["avatarUrl", "avatar_url", "picture", "image", "photoURL", "photo_url"]) {
    const value = u[key];
    const direct = safeAvatarUrl(value);
    if (direct) return direct;
    if (value && typeof value === "object") {
      const nested = value as Record<string, unknown>;
      const fromNested = safeAvatarUrl(nested.src) || safeAvatarUrl(nested.url);
      if (fromNested) return fromNested;
    }
  }
  return "";
}

/** Walk Tiptap JSON and reject unsafe link/image URLs. */
export function tiptapUrlsSafe(node: unknown): boolean {
  if (!node || typeof node !== "object") return true;
  const n = node as { attrs?: Record<string, unknown>; marks?: unknown[]; content?: unknown[] };
  for (const key of ["href", "src"]) {
    const v = n.attrs?.[key];
    if (typeof v === "string" && !isSafeUrl(v)) return false;
  }
  for (const mark of n.marks ?? []) if (!tiptapUrlsSafe(mark)) return false;
  for (const child of n.content ?? []) if (!tiptapUrlsSafe(child)) return false;
  return true;
}

// Critical settings guard: visibility/joining changes need the
// emailed confirmation flow (owner-only, enforced by the caller).
export function criticalChanges(
  current: { visibility: string; join_mode: string },
  update: { visibility?: string; join_mode?: string },
): Record<string, string> {
  const out: Record<string, string> = {};
  if (update.visibility && update.visibility !== current.visibility) out.visibility = update.visibility;
  if (update.join_mode && update.join_mode !== current.join_mode) out.join_mode = update.join_mode;
  return out;
}
// ---------- Contract 2: trust & new-member gate ----------
// One owner-facing posting gate. Legacy post_min_level/moderation_default
// are kept in sync (store.updateCommunity) so older surfaces stay truthful.
export type PostingGate = "off" | "first-post" | "level2" | "level3";
export const POSTING_GATES: { key: PostingGate; label: string; tradeoff: string }[] = [
  { key: "off", label: "Open posting", tradeoff: "Fastest growth, most spam risk. Spam filter and reports still apply." },
  { key: "first-post", label: "First posts approved", tradeoff: "Balanced: new members post, a moderator approves until they are trusted (3 approvals). Queue work for your team." },
  { key: "level2", label: "Unlock posting at Level 2", tradeoff: "New members help in comments first (5 points). Strong anti-spam, slower first post." },
  { key: "level3", label: "Unlock posting at Level 3", tradeoff: "Strictest: 20 points before posting. Best for large free groups, highest drop-off." },
];
export function postingGateLevel(gate: string | null | undefined): number {
  return gate === "level2" ? 2 : gate === "level3" ? 3 : 0;
}
export function normalizePostingGate(v: unknown): PostingGate {
  return v === "off" || v === "level2" || v === "level3" ? v : "first-post";
}
/** Approvals needed before a member is trusted automatically. */
export const TRUST_APPROVALS = 3;
export function trustAfterApproval(approvedCount: number): { count: number; trusted: boolean } {
  const count = Math.max(0, Math.floor(approvedCount)) + 1;
  return { count, trusted: count >= TRUST_APPROVALS };
}
/** Sandbox until trusted or Level 2: at most 1 link and 2 @mentions per
 *  item; excess is HELD for review, never silently dropped. */
export const SANDBOX_LINK_LIMIT = 1;
export const SANDBOX_MENTION_LIMIT = 2;
/** The one mention counter (sandbox + AutoMod): @name mentions; emails
 *  (name@host) do not count (preceded by a word char or @). */
export function countMentions(text: string): number {
  return (text.match(/(?<![\w@])@[A-Za-z0-9_][A-Za-z0-9_.-]{0,30}/g) ?? []).length;
}
export function sandboxVerdict(input: {
  text: string; links: number; trusted: boolean; level: number; role: number;
  /** Validated Portable Text mention count (ED-21); replaces text regex. */
  mentions?: number;
}): { hold: boolean; reason: string } {
  if (canRoleNumber(input.role, "gate.view") || input.trusted || input.level >= 2) return { hold: false, reason: "" };
  if (input.links > SANDBOX_LINK_LIMIT)
    return { hold: true, reason: `sandbox: new member link limit (${SANDBOX_LINK_LIMIT})` };
  if ((input.mentions ?? countMentions(input.text)) > SANDBOX_MENTION_LIMIT)
    return { hold: true, reason: `sandbox: new member mention limit (${SANDBOX_MENTION_LIMIT})` };
  return { hold: false, reason: "" };
}
export const SLOWMODE_PRESETS = [0,60,300,900,3600] as const;
export function normalizeSlowmode(s:number){return (SLOWMODE_PRESETS as readonly number[]).includes(s)?s:0;}
/** Henry decision: paid bypasses the POSTING level gate only —
 *  comment/leaderboard level gates and resource (course/quest/event/
 *  category) level gates still apply to paid members. Paid buys
 *  trust speed, not immunity. */
export function paidBypassesPostingLevelGate(tier:string, readOnly=false){return !readOnly && (tier==="premium"||tier==="vip");}
export function annualFreeMonths(monthly:number, annual:number){ if(monthly<=0||annual<=0) return 0; return Math.round((12-annual/monthly)*10)/10; }
/** Seconds left in a category slowmode window (0 = may post now). */
export function slowmodeRemaining(lastAt: string | null, slowmodeSeconds: number, nowMs: number): number {
  if (!lastAt || slowmodeSeconds <= 0) return 0;
  const elapsed = (nowMs - new Date(lastAt).getTime()) / 1000;
  return Math.max(0, Math.ceil(slowmodeSeconds - elapsed));
}

/** Admin supplementary benefit lines, cleaned and de-duplicated against
 *  derived lines so Plans never promises the same thing twice. */
export function supplementaryBenefits(text: string | null | undefined, derived: string[] = []): string[] {
  const seen = new Set(derived.map((l) => l.trim().toLowerCase()));
  const out: string[] = [];
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.trim().replace(/^[✓✔\-•*]\s*/, "").slice(0, 120);
    if (!line || seen.has(line.toLowerCase())) continue;
    seen.add(line.toLowerCase()); out.push(line);
    if (out.length >= 8) break;
  }
  return out;
}
