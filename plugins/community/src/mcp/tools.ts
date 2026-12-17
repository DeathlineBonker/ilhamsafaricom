// MCP tool declarations (Contract 1: member read tools; Stages 1-3:
// member/staff/owner write tools).
// Official EmDash pattern: each tool references a private JSON route with
// an explicit permission and a Zod input schema. Tool names surface as
// community__<name> on the site MCP server; callers need the
// mcp:tools:community OAuth scope plus the route permission, and handlers
// still enforce membership/tier/level gates per user. Identity is only
// ctx.user; no write schema accepts an actor user_id.
import { z } from "astro/zod";
import { isSafeUrl } from "../rules";
import {
  errorResult, isLessonVideoUrl, isOwnMediaImageUrl, resolveCaller,
} from "./guard";
import {
  memberReadHandlers, staffReadHandlers,
  type MemberReadTool, type StaffReadTool,
} from "./member-read";
import { sensitiveHandlers, SENSITIVE_ACTIONS, type SensitiveTool } from "./sensitive";
import { approvalHandlers, type ApprovalTool } from "./approval";
import {
  classroomWriteHandlers, memberWriteHandlers, staffWriteHandlers,
  type ClassroomWriteTool, type MemberWriteTool, type StaffWriteTool,
} from "./write";

const empty = z.object({}).strict();
const id = z.string().trim().min(1).max(80);
const page = z.number().int().min(1).max(100000).optional();

export const memberReadSchemas: Record<MemberReadTool, z.ZodTypeAny> = {
  get_my_profile: empty,
  get_my_level: empty,
  list_categories: empty,
  list_posts: z.object({
    category: z.string().trim().min(1).max(60).optional(),
    q: z.string().trim().max(100).optional(),
    sort: z.enum(["default", "new", "top"]).optional(),
    page,
  }).strict(),
  get_post: z.object({
    slug: z.string().trim().min(1).max(120).optional(),
    id: id.optional(),
  }).strict().refine((v) => !!(v.slug ?? v.id), "slug or id is required"),
  list_comments: z.object({
    post_id: id,
    limit: z.number().int().min(1).max(500).optional(),
  }).strict(),
  search_community: z.object({
    q: z.string().trim().min(1).max(100),
    type: z.enum(["community", "classroom", "members"]).optional(),
  }).strict(),
  list_reviews: z.object({
    sort: z.enum(["top", "recent"]).optional(),
    page,
  }).strict(),
  list_courses: empty,
  get_course: z.object({ course_id: id }).strict(),
  get_lesson: z.object({ lesson_id: id }).strict(),
  list_events: empty,
  get_event: z.object({ event_id: id }).strict(),
  get_event_calendar_links: z.object({ event_id: id }).strict(),
  list_quests: empty,
  get_leaderboard: z.object({
    period: z.enum(["7d", "30d", "all"]).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }).strict(),
  list_members: z.object({
    q: z.string().trim().max(80).optional(),
    type: z.enum(["members", "admin"]).optional(),
    page,
  }).strict(),
  get_member_profile: z.object({ user_id: id }).strict(),
  list_plans: empty,
  list_notifications: z.object({ page }).strict(),
  get_email_preferences: empty,
  get_share_link: z.object({
    target_type: z.enum(["post", "course", "community"]),
    id: z.string().trim().min(1).max(120).optional(),
  }).strict().refine(
    (v) => v.target_type === "community" || !!v.id,
    "id is required for post and course share links",
  ),
};

const DESCRIPTIONS: Record<MemberReadTool, string> = {
  get_my_profile:
    "Read the signed-in user's own community profile: membership status, tier, joined date, owner flag, points, level, and email preference summary. Read-only; never joins the community.",
  get_my_level:
    "Read the signed-in user's points and level progress (level 1-9, title, floor, ceiling, points to next level).",
  list_categories:
    "List feed categories with slug, label, sort order, and post count.",
  list_posts:
    "List published community feed posts, 30 per page. Optional category slug, search query q (max 100 chars), sort default/new/top, and page starting at 1. Use page + has_next for the next page; there is no cursor.",
  get_post:
    "Read one published post by slug or id. Non-published posts are visible to staff only.",
  list_comments:
    "List comments on a post, paginated by top-level thread: limit threads (default 50, max 500) plus all their replies. Increase limit to load more; has_more says whether more threads exist.",
  search_community:
    "Search the community. type community (default) searches posts, classroom searches courses, members searches member display names. Member email is never searched or returned.",
  list_reviews:
    "List visible community reviews, 20 per page, sorted top (default) or recent, with average rating and total count.",
  list_courses:
    "List published courses with tier/level gate, whether the signed-in user may open each course, lesson count, and the user's progress.",
  get_course:
    "Read one course with its modules and lessons in reading order, progress, and prev/next lesson ids. Locked lessons never include video_url.",
  get_lesson:
    "Read one lesson. If the user's tier/level passes the gate, returns the full body and video_url. If denied, returns a short preview, deny_reason, and an upgrade/join call to action, without video_url.",
  list_events:
    "List published events from the last 7 days onward (max 200), with RSVP state. join_url is included only when the user's tier passes the event gate.",
  get_event:
    "Read one published event by id. join_url is included only when the user's tier passes the event gate.",
  get_event_calendar_links:
    "Get add-to-calendar links (Google, Outlook, Yahoo, .ics) for one event. The join link is embedded only when the user's tier passes the event gate.",
  list_quests:
    "List published quests (max 100, newest first) with points, required tier, and the signed-in user's latest submission status per quest.",
  get_leaderboard:
    "Read the points leaderboard for period 7d, 30d (default), or all; limit default 10, max 50. Includes the level distribution.",
  list_members:
    "List active members, 50 per page, ordered by points. Optional name search q and type members (default) or admin. Email is never returned.",
  get_member_profile:
    "Read one active member's public profile: name, bio, tier, level, points, joined date, counts, and Owner/Admin label. Email is never returned.",
  list_plans:
    "List membership plans (standard, premium, vip) with price, benefits, active flag, member count, and the signed-in user's current tier.",
  list_notifications:
    "List the signed-in user's in-app notifications, 30 per page, newest first, with unread_count.",
  get_email_preferences:
    "Read the signed-in user's email notification preferences. The admin_alerts key is shown to staff only.",
  get_share_link:
    "Get a share URL and title for a post, course, or the community itself. Read-only; nothing is recorded.",
};

const routeName = (tool: string) => `mcp/${tool}`;

type Handler = (
  caller: Awaited<ReturnType<typeof resolveCaller>>,
  input: any,
  ctx: any,
) => Promise<unknown>;

/** Private routes backing the MCP tools. One thin route per tool. */
function makeRoutes(
  handlers: Record<string, Handler>,
  schemas: Record<string, z.ZodTypeAny>,
  permissions: Record<string, string>,
) {
  const routes: Record<string, unknown> = {};
  for (const tool of Object.keys(handlers)) {
    const schema = schemas[tool];
    const handler = handlers[tool];
    routes[routeName(tool)] = {
      input: schema,
      permission: permissions[tool],
      request: { body: "json" },
      handler: async (ctx: any) => {
        try {
          const input = schema.parse(ctx?.input ?? {});
          const caller = await resolveCaller(ctx);
          return await handler(caller, input, ctx);
        } catch (e) {
          return errorResult(e);
        }
      },
    };
  }
  return routes;
}

function makeTools(
  handlers: Record<string, Handler>,
  schemas: Record<string, z.ZodTypeAny>,
  descriptions: Record<string, string>,
  destructive: Record<string, boolean>,
) {
  const tools: Record<string, unknown> = {};
  for (const tool of Object.keys(handlers)) {
    tools[tool] = {
      description: descriptions[tool],
      route: routeName(tool),
      input: schemas[tool],
      destructive: destructive[tool],
    };
  }
  return tools;
}

const readPermissions = Object.fromEntries(
  Object.keys(memberReadHandlers).map((t) => [t, "content:read"]));
const readDestructive = Object.fromEntries(
  Object.keys(memberReadHandlers).map((t) => [t, false]));

export function memberReadRoutes() {
  return makeRoutes(
    memberReadHandlers as Record<string, Handler>,
    memberReadSchemas, readPermissions);
}

/** mcp.tools declaration for definePlugin(). All Contract 1 tools are
 *  read-only, so destructive is false across the board. */
export function memberReadTools() {
  return makeTools(
    memberReadHandlers as Record<string, Handler>,
    memberReadSchemas, DESCRIPTIONS, readDestructive);
}

// ---------- Stages 1-3: write tools ----------

export type WriteTool = MemberWriteTool | StaffWriteTool | SensitiveTool
  | StaffReadTool | ClassroomWriteTool | ApprovalTool;

const reason = z.string().trim().max(500).optional();
const bodyText = z.string().trim().max(10000).optional();
const bodyPt = z.string().max(120000).optional();
const gateTier = z.enum(["free", "member", "premium", "vip"]);
const gateLevel = z.number().int().min(0).max(9).optional();
const publishStatus = z.enum(["draft", "published"]).optional();
const prefBool = z.boolean().optional();
// P0-C classroom: confirm-capable tools take confirm_token on the
// second (identical-fields) call; see write.ts confirmStep.
const confirmToken = z.string().trim().min(32).max(128).optional();
const gateMode = z.enum(["inherit", "custom"]).optional();
// Media R4: cover/image/video enter only through the media
// registry (own uploads; lesson video may also be a recognized
// YouTube/Vimeo/Loom embed). External hotlinks are refused for
// new writes; values already stored are untouched.
const coverUrl = z.string().trim().max(500)
  .refine(isOwnMediaImageUrl,
    "Cover/banner must be an image uploaded to this community " +
    "(/api/community/media/...); external image links are not accepted")
  .optional();
const imageUrl = z.string().trim().max(300)
  .refine(isOwnMediaImageUrl,
    "Image must be uploaded to this community first " +
    "(/api/community/media/...); external image links are not accepted")
  .optional();
const videoUrl = z.string().trim().max(500)
  .refine(isLessonVideoUrl,
    "Video must be a YouTube, Vimeo, or Loom link, or a video " +
    "uploaded to this community (/api/community/media/...)")
  .optional();
/** A gate change is complete or absent: inherit alone, or audience
 *  + level together (never a silent level reset to 0). */
const completeGate = (v: any) => {
  const present = v.gate_tier !== undefined || v.gate_level !== undefined
    || v.gate_mode !== undefined;
  if (!present) return true;
  if (v.gate_mode === "inherit")
    return v.gate_tier === undefined && v.gate_level === undefined;
  return v.gate_tier !== undefined && v.gate_level !== undefined;
};
const gateRefine = {
  message: "Gate change needs gate_mode inherit alone, or gate_tier + gate_level together",
};

export const writeSchemas: Record<WriteTool, z.ZodTypeAny> = {
  // Stage 1: member writes, acting as self only.
  create_post: z.object({
    title: z.string().trim().min(1).max(200),
    body: bodyText,
    body_pt: bodyPt,
    category_slug: z.string().trim().min(1).max(60),
    image_url: imageUrl,
    reason,
  }).strict(),
  create_comment: z.object({
    post_id: id,
    parent_id: id.optional(),
    body: z.string().trim().max(5000).optional(),
    body_pt: bodyPt,
    reason,
  }).strict().refine(
    (v) => !!(v.body?.trim() || v.body_pt), "body or body_pt is required"),
  toggle_like: z.object({
    target_type: z.enum(["post", "comment"]),
    target_id: id,
    reason,
  }).strict(),
  rsvp_event: z.object({
    event_id: id,
    status: z.enum(["going", "not_going"]),
    reason,
  }).strict(),
  submit_quest: z.object({
    quest_id: id,
    body: z.string().trim().max(5000).optional(),
    body_pt: bodyPt,
    link_url: z.string().trim().max(500)
      .refine((v) => isSafeUrl(v, { httpsOnly: true }), "Link must start with https://").optional(),
    reason,
  }).strict().refine(
    (v) => !!(v.body?.trim() || v.body_pt || v.link_url),
    "body, body_pt, or link_url is required"),
  mark_lesson_done: z.object({
    lesson_id: id,
    done: z.boolean().optional(),
    reason,
  }).strict(),
  update_email_preferences: z.object({
    announcements: prefBool,
    quests: prefBool,
    events: prefBool,
    comments: prefBool,
    level_up: prefBool,
    welcome: prefBool,
    email_all: prefBool,
    category_subs: z.array(
      z.string().trim().regex(/^[a-z0-9-]{1,64}$/)).max(50).optional(),
    // Staff only; silently dropped for members in the handler.
    admin_alerts: prefBool,
    admin_reports: prefBool,
    admin_queue: prefBool,
    admin_payments: prefBool,
    admin_quests: prefBool,
    admin_system: prefBool,
    reason,
  }).strict().refine(
    (v) => Object.keys(v).some((k) => k !== "reason"),
    "at least one preference is required"),
  // Stage 2: staff writes.
  moderate: z.object({
    action: z.enum(["approve", "hide", "trust", "dismiss", "restore"]),
    target_type: z.enum(["post", "comment", "member"]),
    target_id: id,
    reason,
  }).strict(),
  pin_post: z.object({
    post_id: id,
    pinned: z.boolean().optional(),
    reason,
  }).strict(),
  create_event: z.object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(4000).optional(),
    description_pt: bodyPt,
    starts_at: z.string().trim().min(1).max(40),
    ends_at: z.string().trim().min(1).max(40),
    timezone: z.string().trim().min(1).max(60).optional(),
    location: z.string().trim().max(300).optional(),
    join_url: z.string().trim().max(500).refine((v) => isSafeUrl(v, { httpsOnly: true }), "Join link must start with https://").optional(),
    cover_url: coverUrl,
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    capacity: z.number().int().min(0).max(100000).nullable().optional(),
    status: publishStatus,
    reason,
  }).strict(),
  create_course: z.object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).optional(),
    description_pt: bodyPt,
    gate_tier: gateTier.optional(),
    cover_url: coverUrl,
    status: publishStatus,
    reason,
  }).strict(),
  create_quest: z.object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(4000).optional(),
    description_pt: bodyPt,
    points: z.number().int().min(1).max(1000).optional(),
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    status: publishStatus,
    reason,
  }).strict(),
  create_category: z.object({
    label: z.string().trim().min(1).max(60),
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    gate_read_only: z.boolean().optional(),
    reason,
  }).strict(),
  create_announcement_draft: z.object({
    title: z.string().trim().min(1).max(200),
    body: bodyText,
    body_pt: bodyPt,
    image_url: imageUrl,
    reason,
  }).strict(),

  // P0-C: classroom admin reads (content:edit_any = Editor 40;
  // drafts and lesson bodies are classroom-manager-only, handler
  // re-checks classroom.manage).
  list_courses_admin: z.object({
    search: z.string().trim().max(120).optional(),
    q: z.string().trim().max(120).optional(),
    status: z.enum(["draft", "published"]).optional(),
    tier: z.enum(["free", "member", "standard", "premium", "vip"]).optional(),
    gate_tier: z.enum(["free", "member", "standard", "premium", "vip"]).optional(),
    page,
    page_size: z.number().int().min(1).max(100).optional(),
  }).strict(),
  get_course_admin: z.object({ course_id: id }).strict(),
  // P0-C: classroom writes (Editor 40+). Paid/level gate, paid-course
  // status change, and paid-content deletes are owner-confirm;
  // plain deletes are staff confirm (two-step, same tool).
  update_course: z.object({
    course_id: id,
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).optional(),
    description_pt: bodyPt,
    cover_url: coverUrl,
    banner_url: coverUrl,
    status: publishStatus,
    confirm_token: confirmToken,
    reason,
  }).strict().refine(
    (v) => ["title", "description", "description_pt", "cover_url",
      "banner_url", "status"].some((k) => (v as any)[k] !== undefined),
    "at least one course field is required"),
  set_course_gate: z.object({
    course_id: id,
    gate_tier: gateTier,
    gate_level: z.number().int().min(0).max(9),
    confirm_token: confirmToken,
    reason,
  }).strict(),
  set_lesson_gate: z.object({
    lesson_id: id,
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    gate_mode: gateMode,
    confirm_token: confirmToken,
    reason,
  }).strict().refine(
    (v) => v.gate_mode === "inherit"
      ? v.gate_tier === undefined && v.gate_level === undefined
      : v.gate_tier !== undefined && v.gate_level !== undefined,
    gateRefine.message),
  create_module: z.object({
    course_id: id,
    title: z.string().trim().min(1).max(200),
    reason,
  }).strict(),
  rename_module: z.object({
    course_id: id,
    module_id: id,
    title: z.string().trim().min(1).max(200),
    reason,
  }).strict(),
  delete_module: z.object({
    course_id: id,
    module_id: id,
    confirm_token: confirmToken,
    reason,
  }).strict(),
  create_lesson: z.object({
    course_id: id,
    module_id: id.nullable().optional(),
    title: z.string().trim().min(1).max(200),
    body: bodyText,
    body_pt: bodyPt,
    video_url: videoUrl,
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    gate_mode: gateMode,
    confirm_token: confirmToken,
    reason,
  }).strict().refine(completeGate, gateRefine.message),
  update_lesson: z.object({
    lesson_id: id,
    title: z.string().trim().min(1).max(200).optional(),
    body: bodyText,
    body_pt: bodyPt,
    video_url: videoUrl,
    module_id: id.nullable().optional(),
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    gate_mode: gateMode,
    confirm_token: confirmToken,
    reason,
  }).strict().refine(completeGate, gateRefine.message).refine(
    (v) => ["title", "body", "body_pt", "video_url", "module_id",
      "gate_tier", "gate_level", "gate_mode"]
      .some((k) => (v as any)[k] !== undefined),
    "at least one lesson field is required"),
  delete_lesson: z.object({
    lesson_id: id,
    confirm_token: confirmToken,
    reason,
  }).strict(),
  delete_course: z.object({
    course_id: id,
    confirm_token: confirmToken,
    reason,
  }).strict(),
  reorder_lessons: z.object({
    course_id: id,
    lesson_ids: z.array(id).min(1).max(500)
      .refine((ids) => new Set(ids).size === ids.length,
        "lesson_ids must not contain duplicates"),
    reason,
  }).strict(),
  move_lesson: z.object({
    lesson_id: id,
    module_id: id.nullable().optional(),
    before_lesson_id: id.nullable().optional(),
    reason,
  }).strict().refine(
    (v) => v.module_id !== undefined || v.before_lesson_id !== undefined,
    "module_id and/or before_lesson_id is required"),
  duplicate_course: z.object({ course_id: id, reason }).strict(),
  duplicate_lesson: z.object({ lesson_id: id, reason }).strict(),
  // Stage 3: owner-sensitive, two-step. Payload is validated against
  // the per-action schema in sensitive.ts at preview and confirm.
  preview_sensitive_action: z.object({
    action: z.enum(SENSITIVE_ACTIONS),
    payload: z.record(z.string(), z.unknown()),
  }).strict(),
  confirm_sensitive_action: z.object({
    confirm_token: z.string().trim().min(32).max(128),
  }).strict(),
  // Approval polling (staff read their own; owner reads all).
  // Deciding is Manage-only: no MCP approve/reject tool exists.
  list_approval_requests: z.object({
    status: z.enum(["pending", "approved", "rejected", "executed", "expired"]).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }).strict(),
  get_approval_request: z.object({ approval_request_id: id }).strict(),
};

/** Route permission per write tool, matched to the handler promise.
 *  Host RBAC (verified @emdash-cms/auth rbac.ts): content:read =
 *  Subscriber (10, the ordinary member role), content:create =
 *  Contributor (20 = community staff threshold), content:edit_any =
 *  Editor (40 = classroom manager, Henry 2026-12-17), plugins:manage
 *  = Admin (50). Member writes therefore use content:read and the
 *  handler enforces active membership (same gate as the web);
 *  staff writes use content:create and the handler enforces staff;
 *  classroom tools use content:edit_any and the handler enforces
 *  classroom.manage (Editor+ or the owner person);
 *  preview_sensitive_action is content:read because an assigned
 *  moderator (member role) may preview a ban/mute within §9.3
 *  limits; the handler enforces the per-action capability row
 *  (broadcast staff+ only, grant/offer staff preview, owner gets
 *  the confirm token instead), while confirm_sensitive_action
 *  stays plugins:manage + owner handler gate. Approval polling is
 *  content:read, scoped to the requester's own requests (owner
 *  reads all); deciding is Manage-only, never an MCP tool.
 *  Previously member tools required Contributor and staff tools
 *  Admin, so ordinary members/staff could never call them. */
export const writePermissions: Record<WriteTool, string> = {
  create_post: "content:read",
  create_comment: "content:read",
  toggle_like: "content:read",
  rsvp_event: "content:read",
  submit_quest: "content:read",
  mark_lesson_done: "content:read",
  update_email_preferences: "content:read",
  moderate: "content:create",
  pin_post: "content:create",
  create_event: "content:create",
  create_course: "content:edit_any",
  create_quest: "content:create",
  create_category: "content:create",
  create_announcement_draft: "content:create",

  list_courses_admin: "content:edit_any",
  get_course_admin: "content:edit_any",
  update_course: "content:edit_any",
  set_course_gate: "content:edit_any",
  set_lesson_gate: "content:edit_any",
  create_module: "content:edit_any",
  rename_module: "content:edit_any",
  delete_module: "content:edit_any",
  create_lesson: "content:edit_any",
  update_lesson: "content:edit_any",
  delete_lesson: "content:edit_any",
  delete_course: "content:edit_any",
  reorder_lessons: "content:edit_any",
  move_lesson: "content:edit_any",
  duplicate_course: "content:edit_any",
  duplicate_lesson: "content:edit_any",
  preview_sensitive_action: "content:read",
  confirm_sensitive_action: "plugins:manage",
  list_approval_requests: "content:read",
  get_approval_request: "content:read",
};

/** destructive per EmDash docs: publish / hide / charge-class actions
 *  are true; reversible member actions, pin, category, and the
 *  no-op preview step are false. Confirm executes the sensitive
 *  action, so it is true. */
export const writeDestructive: Record<WriteTool, boolean> = {
  create_post: false,
  create_comment: false,
  toggle_like: false,
  rsvp_event: false,
  submit_quest: false,
  mark_lesson_done: false,
  update_email_preferences: false,
  moderate: true,
  pin_post: false,
  create_event: true,
  create_course: true,
  create_quest: true,
  create_category: false,
  create_announcement_draft: true,

  list_courses_admin: false,
  get_course_admin: false,
  update_course: true,
  set_course_gate: true,
  set_lesson_gate: true,
  create_module: false,
  rename_module: false,
  delete_module: true,
  create_lesson: false,
  update_lesson: false,
  delete_lesson: true,
  delete_course: true,
  reorder_lessons: false,
  move_lesson: false,
  duplicate_course: false,
  duplicate_lesson: false,
  preview_sensitive_action: false,
  confirm_sensitive_action: true,
  list_approval_requests: false,
  get_approval_request: false,
};

const WRITE_DESCRIPTIONS: Record<WriteTool, string> = {
  create_post:
    "Create a feed post as the signed-in member. Plain body is converted to Portable Text server-side (or pass body_pt). Same category gate, quota, slowmode, and moderation verdict as the web composer; untrusted members may land in the approval queue (status pending). Never emails members.",
  create_comment:
    "Comment on a published post as the signed-in member, optionally replying to parent_id. Same gates and moderation verdict as the web; may land pending.",
  toggle_like:
    "Like or unlike a published post or comment as the signed-in member. Returns the new liked state and like_count.",
  rsvp_event:
    "RSVP going or not_going to a published event as the signed-in member. Tier gate and capacity enforced server-side.",
  submit_quest:
    "Submit work for a published quest as the signed-in member (body and/or https link_url) for mentor review. Replaces a pending submission; an approved quest is locked.",
  mark_lesson_done:
    "Mark a lesson done (default) or not done (done=false) for the signed-in member. Idempotent; gate enforced when marking done. Returns course progress.",
  update_email_preferences:
    "Update the signed-in member's own email preferences (announcements, quests, events, comments, level_up, welcome, email_all master switch, category_subs). Admin alert keys apply to staff only.",
  moderate:
    "Staff moderation: approve, hide, dismiss reports on, or restore a post/comment, or trust a member (target_type member, approves their queued content). Same category scope and audit as Manage.",
  pin_post:
    "Staff: pin (default) or unpin (pinned=false) a published post. At most 3 pinned posts.",
  create_event:
    "Staff: create a calendar event, draft by default (status published to publish immediately). Setting an explicit free, paid-tier, or level access gate is an owner decision: staff get an approval_request_id for the owner to approve in Manage and nothing executes until then; the owner proceeds directly. Omitting gate_tier keeps the default.",
  create_course:
    "Staff: create a course, draft by default (status published to publish immediately). An explicit free or premium/vip gate_tier is an owner decision: staff get an approval_request_id for the owner to approve in Manage and nothing executes until then; the owner proceeds directly. Omitting gate_tier keeps the default.",
  create_quest:
    "Staff: create a quest, draft by default (status published to publish immediately). Setting an explicit free, paid-tier, or level access gate is an owner decision: staff get an approval_request_id for the owner to approve in Manage and nothing executes until then; the owner proceeds directly. Omitting gate_tier keeps the default.",
  create_category:
    "Staff: create a feed category. An explicit free, paid-tier, level, or read-only gate is an owner decision: staff get an approval_request_id for the owner to approve in Manage; omitting gate_tier keeps the default and returns the category list.",
  create_announcement_draft:
    "Staff: publish a post in the Announcements category WITHOUT emailing anyone. To email members, staff run broadcast_announcement via preview_sensitive_action with this post_id (broadcast is staff+, moderators cannot; the fixed frequency brake applies to everyone).",

  list_courses_admin:
    "Staff: list all courses including drafts, with gate, status, and lesson count. Optional search (or q), status draft/published, tier/gate_tier filter, page and page_size (max 100).",
  get_course_admin:
    "Staff: read one course (draft or published) with full module + lesson structure in reading order, each gate explicit, lesson body_pt and video_url included.",
  update_course:
    "Staff: update a course title, description (plain or description_pt Portable Text), cover_url/banner_url (existing media URL), and/or status draft/published; omitted fields keep current values. Publishing or unpublishing a premium/vip or level-gated course is owner-class: staff get an approval_request_id for the owner to approve in Manage (nothing changes until then); the owner uses two-step confirm (first call returns summary + confirm_token, repeat identical fields plus confirm_token to execute). Staff publish free/member courses directly.",
  set_course_gate:
    "Staff: set a course gate (gate_tier free/member/premium/vip + gate_level 0-9, both required). If the current gate is premium/vip or level > 0, or the new gate is free, premium/vip, or level > 0, this is owner-class: staff get an approval_request_id for the owner to approve in Manage (nothing changes until then); the owner uses two-step confirm (first call returns confirm_token, repeat identical fields plus confirm_token). Lessons inheriting the course gate follow it.",
  set_lesson_gate:
    "Staff: set a lesson gate: gate_mode inherit alone, or gate_tier + gate_level together. If the lesson's current effective gate is premium/vip or level > 0, or the new gate is free, premium/vip, or level > 0, this is owner-class: staff get an approval_request_id for the owner to approve in Manage; the owner uses two-step confirm.",
  create_module:
    "Staff: create a module at the end of a course.",
  rename_module:
    "Staff: rename a module (course_id + module_id).",
  delete_module:
    "Staff two-step confirm: first call returns summary + confirm_token and deletes nothing; repeat identical fields plus confirm_token to delete the module. Its lessons are NOT deleted; they become ungrouped in the same course. Deleting a module of a paid/level-gated course is owner-class: staff get an approval_request_id for the owner to approve in Manage instead of a confirm_token.",
  create_lesson:
    "Staff: create a lesson at the end of a course (optional module_id, body plain or body_pt Portable Text validated server-side - invalid Portable Text is an error, never an empty body - video_url (YouTube/Vimeo/Loom link or uploaded community video), optional complete gate). An explicit gate inside a paid/level-gated course, or an explicit free/premium/vip/level gate, is owner-class: staff get an approval_request_id for the owner to approve in Manage; the owner uses two-step confirm.",
  update_lesson:
    "Staff: update a lesson title, body/body_pt (Portable Text validated; invalid is an error and the stored body is untouched), video_url (YouTube/Vimeo/Loom link or uploaded community video), module_id (null = ungrouped), and/or complete gate; omitted fields keep current values. A gate change touching free/paid/level access is owner-class: staff get an approval_request_id for the owner to approve in Manage; the owner uses two-step confirm. All field changes apply together on approval/confirm.",
  delete_lesson:
    "Two-step confirm: first call returns summary + confirm_token and deletes nothing; repeat identical fields plus confirm_token to delete the lesson and its member progress. Deleting a lesson whose effective gate is premium/vip or level > 0 is owner-class: staff get an approval_request_id for the owner to approve in Manage; staff delete free/member lessons with their own confirm_token.",
  delete_course:
    "Two-step confirm: first call returns summary + confirm_token and deletes nothing; repeat identical fields plus confirm_token to delete the course with its modules, lessons, and member progress. Deleting a premium/vip or level-gated course is owner-class: staff get an approval_request_id for the owner to approve in Manage; staff delete free/member courses with their own confirm_token.",
  reorder_lessons:
    "Staff: set the exact lesson order of a course in one idempotent call. lesson_ids must list every lesson of the course exactly once (see get_course_admin). Reading order groups lessons by module, so keep module groups together in the list; the response returns reading_order_ids. Repeating the same call changes nothing.",
  move_lesson:
    "Staff: move one lesson to another module (module_id, null = ungrouped) and/or before another lesson (before_lesson_id, null = end of its module) in one idempotent call. before_lesson_id must be in the destination module.",
  duplicate_course:
    "Staff: duplicate a course with its modules and lessons (no member progress). The copy is always a draft with the same gate; publishing a paid-gated copy is owner-class via update_course.",
  duplicate_lesson:
    "Staff: duplicate a lesson at the end of the same course/module with the same gate and body. Lessons have no draft status, so the copy is visible exactly when the course is published and the reader passes the gate.",
  preview_sensitive_action:
    "Preview of a sensitive action: validates and returns a summary; nothing executes yet. Non-owner staff (and assigned moderators for ban_member up to 7 days / mute_member, members only, never team or the owner) get an approval_request_id (pending, expires in 72 hours) for the owner to approve or reject in Manage, then poll list_approval_requests. Broadcast is staff+ only, moderators cannot broadcast. The owner instead gets a single-use confirm_token (10 minutes) for confirm_sensitive_action. action + payload: grant_tier {user_id, tier, duration_days (days or null=lifetime, required for paid), mode?, reason?}; revoke_tier {user_id, reason?}; ban_member {user_id, ban_days?, hide_content?, reason}; mute_member {user_id, duration_hours 1|24|168, reason}; broadcast_announcement {post_id} or {title, body, category_slug?}; upsert_plan_offer {tier premium|vip, duration_days 30|365|null, price_idr, active?, reason?}. user_id is the target member, never the actor.",
  confirm_sensitive_action:
    "Owner only, step 2 of 2: execute the sensitive action bound to confirm_token from preview_sensitive_action. Single-use, expires in 10 minutes, bound to the same owner and payload; a failed execution consumes the token, preview again. Staff cannot confirm; staff previews are decided by the owner in Manage.",
  list_approval_requests:
    "List your own approval requests (the owner lists all), newest first, optionally filtered by status pending/approved/rejected/executed/expired. Approval requests are created when staff preview an owner-class action; the owner approves or rejects in Manage only - there is no MCP approve tool. Executed requests include their result.",
  get_approval_request:
    "Read one of your own approval requests by approval_request_id (the owner can read any), including status, summary, payload, expiry, and execution result.",
};

const writeHandlers: Record<string, Handler> = {
  ...memberWriteHandlers,
  ...staffWriteHandlers,
  ...staffReadHandlers,
  ...classroomWriteHandlers,
  ...sensitiveHandlers,
  ...approvalHandlers,
} as Record<string, Handler>;

export function writeRoutes() {
  return makeRoutes(writeHandlers, writeSchemas, writePermissions);
}

export function writeTools() {
  return makeTools(writeHandlers, writeSchemas, WRITE_DESCRIPTIONS, writeDestructive);
}
