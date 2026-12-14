// Pure types and validation for the Community plugin. No I/O, no bindings.
// Testable with `bun test plugins/community/tests`.
import { z } from "astro/zod";

export interface Community {
  id: string;
  slug: string;
  name: string;
  description: string;
  visibility: string;
  cover_url: string;
  join_mode: string;
  moderation_default: string;
  // Gate Stage 3: minimum XP level for actions/leaderboard (0 = off).
  post_min_level: number;
  comment_min_level: number;
  leaderboard_min_level: number;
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
  staff_role?: number;
  is_owner?: number;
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
}

export const membersInputSchema = z.object({
  action: z.enum(["list", "detail", "trusted", "status", "export", "bulk", "transfer-owner"]),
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
  // Explicit grant duration for bulk tier: days, or null = lifetime.
  // Required (not defaulted) when bulk_action is "tier" for a paid slot.
  duration_days: z.number().int().positive().max(3650).nullable().optional(),
});

export interface CommunitySummary {
  community: Community;
  member_count: number;
}

export const summaryInputSchema = z.object({}).passthrough();

export const updateInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500),
  visibility: z.enum(["public", "private"]).optional(),
  cover_url: z.string().trim().max(500).optional(),
  join_mode: z.enum(["open", "invite"]).optional(),
  moderation_default: z.enum(["first_time", "all", "none"]).optional(),
  post_min_level: z.number().int().min(0).max(9).optional(),
  comment_min_level: z.number().int().min(0).max(9).optional(),
  leaderboard_min_level: z.number().int().min(0).max(9).optional(),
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
  target: string; target_name: string; created_at: string;
}
export type CommunityUpdate = z.infer<typeof updateInputSchema>;

// The slug is locked at setup; only name and description may change.
export function validateCommunityUpdate(input: unknown): CommunityUpdate {
  return updateInputSchema.parse(input);
}

// ---------- Feed (Slice 2) ----------

export type ContentStatus = "pending" | "published" | "hidden";

export interface Category {
  id: string;
  slug: string;
  label: string;
  sort_order: number;
  post_count?: number;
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
}

export interface CommentRow {
  id: string;
  parent_id: string | null;
  author_id: string;
  author_name: string;
  author_avatar_url?: string;
  body: string;
  status: ContentStatus;
  like_count: number;
  created_at: string;
  deleted_at?: string | null;
  pinned?: number;
}

// Only our own uploaded media may attach to a post (no hotlinking).
export const postImageUrlSchema = z.string().trim().max(300)
  .regex(/^\/api\/community\/media\/community\/[A-Za-z0-9-]+\.(png|jpg|webp|gif)$/)
  .optional().or(z.literal(""));

export const createPostSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(10000).default(""),
  category_slug: z.string().trim().max(60).optional(),
  image_url: postImageUrlSchema,
  email_members: z.boolean().optional(),
});

export const editPostSchema = z.object({
  post_id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(10000).default(""),
  image_url: postImageUrlSchema,
});

// Rich-text capture/render rules live in richtext.ts (pure, client-safe);
// re-exported here so existing imports keep working.
export { extractYouTubeIds, isEmbedLine, linkify, postDisplay, richExcerpt, splitFirstLineTitle, youtubeIdFromUrl } from "./richtext";

export const createCommentSchema = z.object({
  post_id: z.string().min(1).max(80),
  parent_id: z.string().max(80).optional(),
  body: z.string().trim().min(1).max(5000),
});

export const toggleLikeSchema = z.object({
  target_type: z.enum(["post", "comment"]),
  target_id: z.string().min(1).max(80),
});

export const moderationInputSchema = z.object({
  action: z.enum(["approve", "hide", "pin", "unpin", "trust", "bulk-approve", "bulk-hide"]),
  target_type: z.enum(["post", "comment", "member"]).optional(),
  target_id: z.string().min(1).max(80).optional(),
  items: z.array(z.object({
    target_type: z.enum(["post", "comment"]),
    target_id: z.string().min(1).max(80),
  })).max(500).optional(),
});

export const categoryInputSchema = z.object({
  action: z.enum(["list", "create", "delete", "rename", "reorder"]),
  direction: z.enum(["up", "down"]).optional(),
  label: z.string().trim().min(1).max(60).optional(),
  id: z.string().max(80).optional(),
});

// First-time moderation: untrusted members wait in the queue, trusted and
// staff publish immediately. One rule, one place.
export function initialStatus(trusted: boolean, role: number): ContentStatus {
  return trusted || role >= 20 ? "published" : "pending";
}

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

export const TIER_SLOTS = ["standard", "premium", "vip"] as const;
export type TierSlot = (typeof TIER_SLOTS)[number];
export const TIER_LABELS: Record<TierSlot, string> = {
  standard: "Standard",
  premium: "Premium",
  vip: "VIP",
};
export const tierRank = (slot: string): number =>
  Math.max(0, TIER_SLOTS.indexOf(slot as TierSlot));

// One access door: tier rank sufficient, or a per-member override exists.
export function canAccess(
  memberTier: string,
  requiredTier: string,
  hasOverride: boolean,
): boolean {
  return hasOverride || tierRank(memberTier) >= tierRank(requiredTier);
}

export interface OfferRow { id: string; tier: TierSlot; duration_days: number | null; price_idr: number; active: number; sort_order: number }
export function effectiveTier(tier: string, expiresAt: string | null | undefined, now = new Date()): TierSlot {
  const t = (TIER_SLOTS as readonly string[]).includes(tier) ? tier as TierSlot : "standard";
  if (t === "standard" || !expiresAt) return t;
  return new Date(expiresAt).getTime() > now.getTime() ? t : "standard";
}
export function stackedExpiry(currentTier: string, currentExpiry: string | null, slot: string, durationDays: number | null, now = new Date()): string | null {
  if (durationDays === null) return null;
  if (currentTier !== "standard" && !currentExpiry) return null; // lifetime never shortened
  const base = currentTier === slot && currentExpiry && new Date(currentExpiry) > now ? new Date(currentExpiry) : now;
  return new Date(base.getTime() + durationDays * 86400000).toISOString();
}
export const durationLabel = (d: number | null) => d === null ? "Lifetime access" : `${d} days access`;

// ---------- Entitlement grants (A2): one explicit-duration grant model ----
// Every paid-tier grant is a row (community_entitlement_grants): tier +
// expiry (null = lifetime, only ever when explicitly chosen). Effective
// tier = highest-rank grant still active, so a timed VIP grant expiring
// falls back to a lifetime Premium grant instead of Standard, and
// granting a lower tier never downgrades a higher active one.
export interface EntitlementGrant {
  tier: string;
  expires_at: string | null;
  revoked_at?: string | null;
}
export interface EffectiveEntitlement { tier: TierSlot; expires_at: string | null }

const grantActive = (g: EntitlementGrant, now: Date): boolean =>
  !g.revoked_at && tierRank(g.tier) > 0
  && (g.expires_at === null || new Date(g.expires_at).getTime() > now.getTime());

export function effectiveEntitlement(
  grants: EntitlementGrant[], now = new Date(),
): EffectiveEntitlement {
  let best: EffectiveEntitlement = { tier: "standard", expires_at: null };
  for (const g of grants) {
    if (!grantActive(g, now)) continue;
    const rank = tierRank(g.tier);
    if (rank > tierRank(best.tier)) {
      best = { tier: g.tier as TierSlot, expires_at: g.expires_at };
    } else if (rank === tierRank(best.tier) && best.expires_at !== null) {
      // Same tier: lifetime wins, else the latest expiry.
      if (g.expires_at === null || g.expires_at > best.expires_at)
        best = { tier: best.tier, expires_at: g.expires_at };
    }
  }
  return best;
}

/** Ordered access segments from now: current tier until its expiry,
 *  then the fallback tier that takes over, etc. Lets Plans say
 *  "VIP until 2027-01-13, then Premium until 2027-01-20". */
export function entitlementTimeline(
  grants: EntitlementGrant[], now = new Date(),
): EffectiveEntitlement[] {
  const segments: EffectiveEntitlement[] = [];
  let cursor = now;
  for (let i = 0; i < 8; i++) {
    const eff = effectiveEntitlement(grants, cursor);
    if (eff.tier === "standard") break;
    segments.push(eff);
    if (eff.expires_at === null) break;
    cursor = new Date(new Date(eff.expires_at).getTime() + 1000);
  }
  return segments;
}

/** Expiry for a new grant: same-tier renewals stack on the latest active
 *  same-tier expiry; other tiers start now (a lower grant recorded while
 *  a higher tier is active still counts from today — it is fallback
 *  cover, not deferred time). Lifetime is null, explicitly. */
export function grantExpiry(
  grants: EntitlementGrant[], slot: string, durationDays: number | null, now = new Date(),
): string | null {
  if (durationDays === null) return null;
  let base = now.getTime();
  for (const g of grants) {
    if (g.tier !== slot || !grantActive(g, now) || g.expires_at === null) continue;
    base = Math.max(base, new Date(g.expires_at).getTime());
  }
  return new Date(base + durationDays * 86400000).toISOString();
}

/** No silent lifetime: a grant duration must be chosen — positive days
 *  or explicit null (lifetime). Undefined/invalid throws. */
export function requireExplicitDuration(v: unknown): number | null {
  if (v === null) return null;
  if (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 3650) return v;
  throw new Error("Choose an access duration (30 days, 365 days, or lifetime).");
}

/** Whether redeeming an invite grant adds anything. Not needed when a
 *  lifetime grant already covers the invite tier, or a higher timed
 *  grant covers the invite's whole window (the lower grant would never
 *  become effective). Same-tier timed invites stack, so they count. */
export function inviteGrantNeeded(
  grants: EntitlementGrant[], slot: string, durationDays: number | null, now = new Date(),
): boolean {
  if (tierRank(slot) === 0) return false;
  const active = grants.filter((g) => grantActive(g, now));
  if (active.some((g) => g.expires_at === null && tierRank(g.tier) >= tierRank(slot)))
    return false;
  if (durationDays !== null) {
    const newExpiry = now.getTime() + durationDays * 86400000;
    if (active.some((g) => tierRank(g.tier) > tierRank(slot)
      && g.expires_at !== null && new Date(g.expires_at).getTime() >= newExpiry))
      return false;
  }
  return true;
}
export interface TierRow {
  slot: TierSlot;
  price_label: string;
  price_idr: number;
  benefits: string;
  active: number;
  member_count: number;
}

export const tierInputSchema = z.object({
  action: z.enum(["list", "update", "assign", "override", "revoke", "offer-upsert", "offer-delete", "revoke-tier"]),
  slot: z.enum(TIER_SLOTS).optional(),
  price_label: z.string().trim().max(40).optional(),
  price_idr: z.number().int().min(0).max(100_000_000).optional(),
  benefits: z.string().trim().max(2000).optional(),
  active: z.boolean().optional(),
  user_id: z.string().max(80).optional(),
  resource_type: z.string().trim().max(40).optional(),
  resource_id: z.string().trim().max(80).optional(),
  offer_id: z.string().max(80).optional(),
  duration_days: z.number().int().positive().max(3650).nullable().optional(),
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
/** Nearest custom ancestor wins; chain is [course, module?, lesson?].
 *  A course with no gate columns yet falls back to required_tier
 *  (standard -> member, preserving pre-gate behavior). sourceIndex is the
 *  chain position the gate came from (admin "from course/module" label). */
export function effectiveGateWithSource(
  chain: (GateFields & { required_tier?: string })[],
): EffectiveGate & { sourceIndex: number } {
  for (let i = chain.length - 1; i >= 0; i--) {
    const node = chain[i];
    if (!node) continue;
    if (node.gate_mode === "custom" || i === 0) {
      const tier = node.gate_tier ? normGateTier(node.gate_tier)
        : node.required_tier && node.required_tier !== "standard"
          ? normGateTier(node.required_tier) : "member";
      return { tier, level: Math.min(9, Math.max(0, node.gate_level ?? 0)), sourceIndex: i };
    }
  }
  return { tier: "member", level: 0, sourceIndex: 0 };
}
export function effectiveGate(chain: (GateFields & { required_tier?: string })[]): EffectiveGate {
  const { tier, level } = effectiveGateWithSource(chain);
  return { tier, level };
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
  const raw = input.gate_tier === "standard" ? "member" : input.gate_tier;
  return {
    gate_tier: normGateTier(raw),
    gate_level: Math.min(9, Math.max(0, Math.floor(input.gate_level ?? 0))),
    gate_mode: "custom",
  };
}
/** Staff only (Editor/mentor role >= 20, same bar as every staff gate). */
export function canSetGate(role: number): boolean { return role >= 20; }
/** Legacy required_tier mirror of a course gate (filters/badges pre-gate). */
export function requiredTierForGate(tier: GateTier | null): TierSlot {
  return tier === "premium" || tier === "vip" ? tier : "standard";
}
export function gateLabel(gate: EffectiveGate): string {
  const base = gate.tier === "free" ? "Free" : gate.tier === "member" ? "Members"
    : TIER_LABELS[gate.tier as TierSlot];
  return gate.level > 0 ? `${base} · Level ${gate.level}` : base;
}
/** Server-side entitlement: staff/override bypass; free passes visitors;
 *  everything else needs an active member meeting tier AND level. */
export function resolveGate(
  chain: (GateFields & { required_tier?: string })[], actor: GateActor,
): GateResult {
  const gate = effectiveGate(chain);
  if (actor.staff || actor.override) return { allowed: true, gate, denyReason: null };
  if (gate.tier === "free" && gate.level === 0) return { allowed: true, gate, denyReason: null };
  if (!actor.loggedIn) return { allowed: false, gate, denyReason: "login" };
  if (!actor.activeMember) return { allowed: false, gate, denyReason: "join" };
  if ((gate.tier === "premium" || gate.tier === "vip")
      && tierRank(actor.tier) < tierRank(gate.tier))
    return { allowed: false, gate, denyReason: `tier:${gate.tier}` };
  if (actor.level < gate.level)
    return { allowed: false, gate, denyReason: `level:${gate.level}` };
  return { allowed: true, gate, denyReason: null };
}
/** Medium preview: first ~30% of top-level Tiptap blocks (min 2 where
 *  possible, max 40%, never the whole body). Server-truncated: the full
 *  body never reaches a denied reader's HTML. */
export function truncateTiptapPreview<T extends { content?: unknown[] }>(doc: T, ratio = 0.3): T {
  const blocks = Array.isArray(doc?.content) ? doc.content : [];
  if (blocks.length <= 1) return { ...doc, content: blocks.slice(0, 1) };
  const count = Math.min(blocks.length - 1,
    Math.max(2, Math.min(Math.ceil(blocks.length * 0.4), Math.ceil(blocks.length * ratio))));
  return { ...doc, content: blocks.slice(0, count) };
}
export function truncateTextPreview(text: string, ratio = 0.3): string {
  if (!text) return "";
  return text.slice(0, Math.max(1, Math.floor(text.length * ratio)));
}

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
  action: z.enum(["list", "create", "revoke", "email", "bulk-revoke", "resend"]),
  ids: z.array(z.string().max(80)).max(500).optional(),
  tier: z.enum(TIER_SLOTS).optional(),
  email: z.string().trim().email().max(254).optional(),
  max_uses: z.number().int().min(1).max(1000).optional(),
  id: z.string().max(80).optional(),
  expires_days: z.number().int().min(1).max(365).optional(),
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
  cover_url: string;
  required_tier: TierSlot;
  status: string;
  sort_order: number;
  lesson_count: number;
  done_count: number;
  completions: number;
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
  body_json?: string;
  video_url: string;
  done: number;
}

export const classroomInputSchema = z.object({
  action: z.enum(["list", "list-admin", "get-course", "create-course", "update-course", "delete-course", "bulk-courses", "create-lesson", "delete-lesson", "create-module", "rename-module", "delete-module", "list-modules", "list-lessons", "update-lesson", "reorder", "duplicate-course", "duplicate-lesson", "move-lesson-module", "gate.set", "resource-search"]),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  required_tier: z.enum(TIER_SLOTS).optional(),
  course_id: z.string().max(80).optional(),
  lesson_id: z.string().max(80).optional(),
  body: z.string().trim().max(20000).optional(),
  video_url: z.string().trim().max(500).optional(),
  cover_url: z.string().trim().max(500).optional(),
  module_id: z.string().max(80).optional(),
  body_json: z.string().max(200000).optional(),
  status: z.enum(["draft", "published"]).optional(),
  target: z.enum(["course", "module", "lesson"]).optional(),
  target_id: z.string().max(80).optional(),
  direction: z.enum(["up", "down"]).optional(),
  // Stage 3: admin list search/filter/pagination, drag reorder, bulk.
  search: z.string().trim().max(200).optional(),
  tier: z.enum(TIER_SLOTS).optional(),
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
});

// YouTube/Vimeo watch URLs become embed URLs; anything else is rejected.
export function videoEmbedUrl(url: string): string | null {
  const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([\w-]{6,})/);
  if (yt) return `https://www.youtube-nocookie.com/embed/${yt[1]}`;
  const vm = url.match(/vimeo\.com\/(\d+)/);
  if (vm) return `https://player.vimeo.com/video/${vm[1]}`;
  return null;
}

// Private community: only signed-in users see inside; visitors get About only.
// (Legacy helper; page gates use canReadPublic/canReadInside below, which
// also require an ACTIVE membership — P0 security fix.)
export function isPrivateGate(visibility: string, user: unknown): boolean {
  return visibility === "private" && !user;
}

// ---------- Membership gate (P0 security) ----------
// Auto-join on page load only for a public, open community. Private or
// invite-only communities require an explicit join (valid invite when
// join_mode=invite); merely opening a tab must never create membership.
export interface GateCommunity { visibility: string; join_mode: string }
export type GateUser = { role?: number } | null | undefined;
const isStaffGate = (user: GateUser) => (user?.role ?? 0) >= 20;
export function autoJoinAllowed(c: GateCommunity): boolean {
  return c.visibility !== "private" && c.join_mode !== "invite";
}
/** Feed/About read: public content is world-readable, private needs an
 *  active membership; banned/left accounts read nothing while signed in. */
export function canReadPublic(c: GateCommunity, user: GateUser, status: string | null): boolean {
  if (isStaffGate(user)) return true;
  if (status && status !== "active") return false;
  if (c.visibility === "private") return status === "active";
  return true;
}
/** Inside tabs (classroom/calendar/members/plans/quests/leaderboard/post):
 *  private OR invite-only needs active membership; public+open stays
 *  browsable, but banned/left are blocked everywhere. */
export function canReadInside(c: GateCommunity, user: GateUser, status: string | null): boolean {
  if (isStaffGate(user)) return true;
  if (status && status !== "active") return false;
  if (c.visibility === "private" || c.join_mode === "invite") return status === "active";
  return true;
}
/** Every member write requires an active membership (staff bypass). */
export function writeAllowed(role: number, status: string | null): boolean {
  return role >= 20 || status === "active";
}
/** Paid checkout only ever upgrades: buying your current tier or a lower
 *  one is a paid downgrade with no refund path — block it. */
export function checkoutAllowed(currentTier: string, slot: string): boolean {
  return tierRank(slot) >= tierRank(currentTier) && slot !== "standard";
}
/** Invite redeem is never a ban/leave bypass: active members only (P1-8). */
export function inviteRedeemAllowed(status: string | null | undefined): boolean {
  return status === "active";
}
/** Only the owner of a still-pending submission may withdraw it (P1-9). */
export function questWithdrawAllowed(
  sub: { user_id: string; status: string } | null | undefined, userId: string,
): boolean {
  return !!sub && sub.user_id === userId && sub.status === "pending";
}
/** Media route access (P1-11): private-community files need an active
 *  membership (or staff); public files stay world-readable by URL. */
export function mediaAccessAllowed(
  visibility: string, status: string | null, role: number,
): boolean {
  if (visibility !== "private") return true;
  return role >= 20 || status === "active";
}
/** Media response headers: CSP sandbox neutralises script inside a
 *  directly-navigated SVG (stored XSS); private files are never shared-
 *  cached, so revoking membership revokes the image quickly. */
export function mediaHeaders(contentType: string, isPrivate: boolean): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Cache-Control": isPrivate ? "private, max-age=300" : "public, max-age=300, s-maxage=300",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox",
    "Content-Disposition": "inline",
  };
}
// P1-13: only allowlisted, human-written messages reach the client.
// DB/driver/Zod internals (SQL text, constraint names, schema paths)
// collapse to a generic fallback; the real error stays server-side.
const USER_FACING_ERRORS = new Set([
  "Another category already uses that name", "Category label needs letters or numbers",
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
  "That member is not active.",
]);
export function safeErrorMessage(e: unknown, fallback: string): string {
  if (e instanceof Error && e.name === "ZodError")
    return "Please check your input and try again.";
  if (e instanceof Error && USER_FACING_ERRORS.has(e.message)) return e.message;
  if (e instanceof Error && /^Reach Level [1-9] to (post|comment) — \d+ points? to go\.$/.test(e.message))
    return e.message;
  return fallback;
}
export function relativeTime(iso: string, now = Date.now()): string {
  const diff = Math.max(0, now - new Date(iso).getTime());
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

// ---------- Calendar (Slice 6): Skool events, tier-gated like courses ----------

export interface EventRow {
  id: string;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
  timezone: string;
  location: string;
  join_url: string;
  cover_url: string;
  required_tier: TierSlot;
  status: string;
  going_count: number;
  my_rsvp: string | null;
}

export const eventInputSchema = z.object({
  action: z.enum(["list", "create", "update", "delete"]),
  id: z.string().max(80).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).optional(),
  starts_at: z.string().trim().max(40).optional(),
  ends_at: z.string().trim().max(40).optional(),
  timezone: z.string().trim().min(1).max(60).optional(),
  location: z.string().trim().max(300).optional(),
  join_url: z.string().trim().max(500).optional(),
  cover_url: z.string().trim().max(500).optional(),
  required_tier: z.enum(TIER_SLOTS).optional(),
  status: z.enum(["draft", "published"]).optional(),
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
export function addToCalendarLinks(e: {
  id: string; title: string; description: string; starts_at: string; ends_at: string;
  location: string; join_url: string;
}): { google: string; outlook: string; yahoo: string; ics: string } {
  const details = [e.description, e.join_url].filter(Boolean).join("\n");
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Self Dev Quest//Calendar//EN",
    "BEGIN:VEVENT", `UID:${e.id}@ilhamsafari.com`,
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
export const LEVEL_THRESHOLDS = [0, 5, 20, 65, 155, 515, 2015, 8015, 33015] as const;
export const LEVEL_TITLES = [
  "Footnote", "Margin", "Draft", "Bookmark", "Chapter",
  "Index", "Volume", "Archive", "Canon",
] as const;
export function levelTitle(level: number): string {
  return LEVEL_TITLES[Math.min(9, Math.max(1, level)) - 1];
}
export function levelForPoints(points: number): number {
  let level = 1;
  LEVEL_THRESHOLDS.forEach((t, i) => { if (points >= t) level = i + 1; });
  return level;
}
export function pointsToNextLevel(points: number): number | null {
  const next = LEVEL_THRESHOLDS[levelForPoints(points)];
  return next === undefined ? null : Math.max(0, next - points);
}
/** One progress shape for self card / rail / gate CTAs. */
export function levelProgress(points: number) {
  const level = levelForPoints(points);
  const floor = LEVEL_THRESHOLDS[level - 1];
  const ceil = LEVEL_THRESHOLDS[level] as number | undefined;
  return {
    points, level, title: levelTitle(level), floor, ceil: ceil ?? null,
    toNext: ceil === undefined ? null : Math.max(0, ceil - points),
    pct: ceil === undefined ? 100
      : Math.min(100, Math.max(0, Math.round(((points - floor) / (ceil - floor)) * 100))),
  };
}
// ---------- Gate Stage 3: level gates on actions + leaderboard ----------
// Admin settings on the community row, default 0 = off (every member).
// Staff (role >= 20) always bypass, same bar as every other gate.
export function normalizeMinLevel(value: unknown): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(9, Math.max(0, n)) : 0;
}
export function actionLevelAllowed(role: number, level: number, minLevel: number): boolean {
  return role >= 20 || normalizeMinLevel(minLevel) === 0 || level >= normalizeMinLevel(minLevel);
}
/** Points still needed to reach a gate level (0 when already there). */
export function pointsToLevel(points: number, targetLevel: number): number {
  const t = LEVEL_THRESHOLDS[Math.min(9, Math.max(1, targetLevel)) - 1];
  return Math.max(0, t - points);
}
export function levelGateMessage(action: "post" | "comment", minLevel: number, points: number): string {
  const need = pointsToLevel(points, minLevel);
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
  comment_count: number; lessons_done: number; is_owner: number; staff_role: number;
}
// Skool Members: owner first, then staff (EmDash role >= 20) as Admin.
export function directoryRoleLabel(isOwner: number, staffRole: number): string | null {
  if (isOwner === 1) return "(Owner)";
  if (staffRole >= 20) return "(Admin)";
  return null;
}
export function isDirectoryAdmin(isOwner: number, staffRole: number): boolean {
  return isOwner === 1 || staffRole >= 20;
}

export interface LeaderboardRow {
  user_id: string; display_name: string; avatar_url?: string; tier: string;
  points: number; total_points: number; is_owner: number;
}
export interface QuestRow {
  id: string; title: string; description: string; points: number;
  required_tier: TierSlot; status: string; created_at: string;
  submission_count: number; approved_count: number;
  my_status: string | null; my_note: string | null; my_submission_id?: string | null;
  my_body?: string | null; my_link_url?: string | null;
}
export interface SubmissionRow {
  id: string; quest_id: string; quest_title: string; quest_points: number;
  user_id: string; display_name: string; body: string; link_url: string;
  status: string; review_note: string; created_at: string; reviewed_at: string | null;
}
export const questInputSchema = z.object({
  action: z.enum(["list", "create", "update", "delete", "review"]),
  id: z.string().max(80).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).optional(),
  points: z.number().int().min(1).max(1000).optional(),
  required_tier: z.enum(TIER_SLOTS).optional(),
  status: z.enum(["draft", "published"]).optional(),
  submission_id: z.string().max(80).optional(),
  decision: z.enum(["approved", "rejected"]).optional(),
  review_note: z.string().trim().max(500).optional(),
});
export type QuestInput = z.infer<typeof questInputSchema>;

/** Only http(s) (and site-relative) URLs may be stored/rendered for
 * lesson links, images and video embeds — blocks javascript:/data: XSS. */
export function isSafeUrl(raw: string): boolean {
  const url = (raw ?? "").trim();
  if (!url) return true;
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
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

// Critical settings guard: only the highest role (EmDash Admin 50) may
// change visibility/joining, and only via emailed confirmation.
export const CRITICAL_SETTING_MIN_ROLE = 50;
export function canChangeCriticalSettings(role: number): boolean {
  return role >= CRITICAL_SETTING_MIN_ROLE;
}
export function criticalChanges(
  current: { visibility: string; join_mode: string },
  update: { visibility?: string; join_mode?: string },
): Record<string, string> {
  const out: Record<string, string> = {};
  if (update.visibility && update.visibility !== current.visibility) out.visibility = update.visibility;
  if (update.join_mode && update.join_mode !== current.join_mode) out.join_mode = update.join_mode;
  return out;
}
export function confirmationUsable(
  row: { expires_at: string; used_at: string | null } | null, nowIso: string,
): boolean {
  return !!row && !row.used_at && row.expires_at > nowIso;
}
