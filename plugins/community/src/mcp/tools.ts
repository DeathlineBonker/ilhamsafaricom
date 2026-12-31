// MCP tool declarations (Contract 1: member read tools; Stages 1-3:
// member/staff/owner write tools).
// Official EmDash pattern: each tool references a private JSON route with
// an explicit permission and a Zod input schema. Tool names surface as
// community__<name> on the site MCP server; callers need the
// mcp:tools:community OAuth scope plus the route permission, and handlers
// still enforce membership/tier/level gates per user. Identity is only
// ctx.user; no write schema accepts an actor user_id.
import { z } from "astro/zod";
import {
  canRoleNumber, isOwnerPerson, type Capability,
} from "../capability";
import {
  bloomSchema, isSafeUrl, teaserSchema, updateInputSchema,
} from "../rules";
import {
  errorResult, isLessonVideoUrl, isOwnMediaImageUrl, type Caller,
} from "./guard";
import { providerLabels, providersForSurface } from "../media/registry";
import {
  memberReadHandlers, staffReadHandlers,
  type MemberReadTool, type StaffReadTool,
} from "./member-read";
import { sensitiveHandlers, SENSITIVE_ACTIONS, type SensitiveTool } from "./sensitive";
import {
  classroomWriteHandlers, memberWriteHandlers, staffWriteHandlers,
  type ClassroomWriteTool, type MemberWriteTool, type StaffWriteTool,
} from "./write";

const empty = z.object({}).strict();
const id = z.string().trim().min(1).max(80);
const page = z.number().int().min(1).max(100000).optional();
// Pagination phase 3: formerly unbounded lists take page +
// page_size (default 50, max 100) and return total/pages/has_next.
const pageSize = z.number().int().min(1).max(100).optional();
const paged = z.object({ page, page_size: pageSize }).strict();

export const memberReadSchemas: Record<MemberReadTool, z.ZodTypeAny> = {
  get_my_profile: empty,
  get_my_level: empty,
  list_categories: z.object({
    kind: z.enum(["feed", "course", "quest"]).optional(),
    search: z.string().trim().max(120).optional(),
    page, page_size: pageSize,
  }).strict(),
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
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z.string().trim().min(1).max(512).optional(),
  }).strict(),
  search_community: z.object({
    q: z.string().trim().min(1).max(100),
    type: z.enum(["community", "classroom", "members"]).optional(),
    page,
  }).strict(),
  list_reviews: z.object({
    sort: z.enum(["top", "recent"]).optional(),
    page,
  }).strict(),
  list_courses: paged,
  get_course: z.object({ course_id: id, page, page_size: pageSize }).strict(),
  get_lesson: z.object({ lesson_id: id }).strict(),
  list_events: z.object({ page }).strict(),
  get_event: z.object({ event_id: id }).strict(),
  get_event_calendar_links: z.object({ event_id: id }).strict(),
  list_quests: empty,
  get_leaderboard: z.object({
    period: z.enum(["7d", "30d", "all"]).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }).strict(),
  list_members: z.object({
    q: z.string().trim().max(80).optional(),
    type: z.enum(["members", "team", "admin"]).optional(),
    page,
  }).strict(),
  get_member_profile: z.object({ user_id: id }).strict(),
  list_plans: empty,
  list_notifications: z.object({
    page, unread_only: z.boolean().optional(),
  }).strict(),
  get_my_referral: empty,
  list_connected_agents: empty,
  get_email_preferences: empty,
  get_share_link: z.object({
    target_type: z.enum(["post", "course", "community", "module", "lesson"]),
    id: z.string().trim().min(1).max(120).optional(),
    course_id: id.optional(),
  }).strict().refine(
    (v) => v.target_type === "community"
      || (v.target_type === "module" ? !!v.id && !!v.course_id : !!v.id),
    "id is required for post, course, and lesson share links; " +
    "module share links also need course_id",
  ),
};

const DESCRIPTIONS: Record<MemberReadTool, string> = {
  get_my_profile:
    "Read the signed-in user's own community profile: membership status, tier, joined date, owner flag, points, level, and email preference summary. Read-only; never joins the community.",
  get_my_level:
    "Read the signed-in user's points and level progress (level 1-9, title, floor, ceiling, points to next level).",
  list_categories:
    "List categories with slug, label, kind, sort order, gate, slowmode, and post/assignment count. kind feed (default), course topics, or quest topics; optional label/slug search. Paged: page + page_size (default 50, max 100), with exact total/pages/has_next. Staff admin view of every kind at once is list_categories_admin.",
  list_posts:
    "List published community feed posts, 30 per page. Optional category slug, search query q (max 100 chars), sort default/new/top, and page starting at 1. Use page + has_next for the next page; there is no cursor.",
  get_post:
    "Read one published post by slug or id. Non-published posts are visible to staff only.",
  list_comments:
    "List comments on a post, paginated by top-level thread: limit threads per page (default 50, max 100), each with up to 50 replies and reply_total. Pass next_cursor as cursor for the next page; has_more says whether more threads exist.",
  search_community:
    "Search the community, 20 results per page. type community (default) searches posts, classroom searches courses, members searches member display names. Use page + has_next/total for more results. Member email is never searched or returned.",
  list_reviews:
    "List visible community reviews, 20 per page, sorted top (default) or recent, with average rating, total count, pages and has_next.",
  list_courses:
    "List published courses with tier/level gate, outcome, prerequisite_course_id, bloom, topics, has_preview, whether the signed-in user may open each course, lesson count, and the user's progress. Paged: page + page_size (default 50, max 100), with exact total/pages/has_next.",
  get_course:
    "Read one course with its modules and lessons in reading order, progress, position, and prev/next lesson ids. Lessons are paged (page + page_size, default 50, max 100; lessons_total/lessons_pages/lessons_has_next say what remains). Locked lessons never include video_url.",
  get_lesson:
    "Read one lesson. If the user's tier/level passes the gate, returns the full body and video_url. If denied, returns the locked teaser preview (first paragraph by default, media/video never included), deny_reason, and an upgrade/join call to action, without video_url.",
  list_events:
    "List published events from the last 7 days onward, 100 per page (page + has_next), with RSVP state. join_url is included only when the user's tier passes the event gate.",
  get_event:
    "Read one published event by id. join_url is included only when the user's tier passes the event gate.",
  get_event_calendar_links:
    "Get add-to-calendar links (Google, Outlook, Yahoo, .ics) for one event. The join link is embedded only when the user's tier passes the event gate.",
  list_quests:
    "List published quests (max 100, newest first) with points, required tier, and the signed-in user's latest submission status per quest.",
  get_leaderboard:
    "Read the points leaderboard for period 7d, 30d (default), or all; limit default 10, max 50. Includes the level distribution.",
  list_members:
    "List active members, 50 per page, ordered by points, with exact total/pages/has_next. Optional name search q and type members (default) or team. Email is never returned.",
  get_member_profile:
    "Read one active member's public profile: name, bio, tier, level, points, joined date, counts, and Owner/Editor/Moderator label. Email is never returned.",
  list_plans:
    "List membership plans (standard, premium, vip) with price, benefits, active flag, member count, and the signed-in user's current tier.",
  list_notifications:
    "List the signed-in user's in-app notifications, 30 per page, newest first, with unread_count. unread_only=true filters server-side; mark read with mark_notification_read / mark_notifications_read.",
  get_my_referral:
    "Read the signed-in member's own referral: enabled, reward days, share code and join link, joined/paying counts, days earned. Reward only when a referred friend first pays; joining alone earns nothing.",
  list_connected_agents:
    "List the signed-in person's own connected AI agents (OAuth grants for this community MCP): id, client name, scopes, created date. Same list as Profile; revoke one with revoke_connected_agent.",
  get_email_preferences:
    "Read the signed-in user's email preferences: recap_enabled, recap_excluded_category_ids (feed categories left out of the recap; empty = all subscribed), announcements, plus recap_status (plan cadence none/weekly/daily and schedule).",
  get_share_link:
    "Get a share URL and title for a post, course, module (id + course_id), lesson, or the community itself (no id needed). Read-only; nothing is recorded.",
};

type Handler = (caller: Caller, input: any, ctx: any) => Promise<unknown>;

const readDestructive = Object.fromEntries(
  Object.keys(memberReadHandlers).map((t) => [t, false]));

// ---------- Stages 1-3: write tools ----------

export type WriteTool = MemberWriteTool | StaffWriteTool | SensitiveTool
  | StaffReadTool | ClassroomWriteTool;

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
// Fase 2 taxonomy (rules.ts owns the values): course outcome /
// prerequisite / Bloom / topic category ids; lesson Bloom.
const outcome = z.string().trim().max(300).optional();
const prerequisiteCourseId = id.nullable().optional();
const categoryIds = z.array(id).max(20).optional();
// Media R4: cover/image/video enter only through the media
// registry (own uploads; lesson video may also be a recognized
// video provider embed). External hotlinks are refused for
// new writes; values already stored are untouched.
const coverUrl = z.string().trim().max(500)
  .refine(isOwnMediaImageUrl,
    "Cover must be an image uploaded to this community " +
    "(/api/community/media/...); external image links are not accepted")
  .optional();
const imageUrl = z.string().trim().max(300)
  .refine(isOwnMediaImageUrl,
    "Image must be uploaded to this community first " +
    "(/api/community/media/...); external image links are not accepted")
  .optional();
const videoUrl = z.string().trim().max(4000)
  .refine(isLessonVideoUrl,
    `Video must be a ${providerLabels("lesson-header")} link or embed code, ` +
    "or a video uploaded to this community (/api/community/media/...)")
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

const analyticsSettingValue =
  z.string().trim().max(500).nullable().optional();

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
  edit_post: z.object({
    post_id: id,
    title: z.string().trim().min(1).max(200),
    body: bodyText,
    body_pt: bodyPt,
    image_url: imageUrl,
    reason,
  }).strict(),
  delete_post: z.object({ post_id: id, reason }).strict(),
  edit_comment: z.object({
    comment_id: id,
    body: z.string().trim().max(5000).optional(),
    body_pt: bodyPt,
    reason,
  }).strict().refine(
    (v) => !!(v.body?.trim() || v.body_pt), "body or body_pt is required"),
  delete_comment: z.object({ comment_id: id, reason }).strict(),
  report_content: z.object({
    target_type: z.enum(["post", "comment"]),
    target_id: id,
    reason_code: z.enum(["spam", "harassment", "hate", "sexual",
      "violence", "misinformation", "other"]).optional(),
    reason,
  }).strict(),
  pin_comment: z.object({
    post_id: id,
    comment_id: id.nullable().optional(),
    reason,
  }).strict(),
  mark_notification_read: z.object({
    notification_id: id, reason,
  }).strict(),
  mark_notifications_read: z.object({ reason }).strict(),
  update_my_profile: z.object({
    bio: z.string().trim().max(280).nullable().optional(),
    avatar_url: z.string().trim().max(500).nullable().optional(),
    reason,
  }).strict().refine(
    (v) => v.bio !== undefined || v.avatar_url !== undefined,
    "bio or avatar_url is required"),
  revoke_connected_agent: z.object({ agent_id: id, reason }).strict(),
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
    // Recap + announcements only; strict() rejects every other key.
    recap_enabled: prefBool,
    announcements: prefBool,
    recap_excluded_category_ids: z.array(
      z.string().min(1).max(80)).max(100).optional(),
    reason,
  }).strict().refine(
    (v) => v.recap_enabled !== undefined || v.announcements !== undefined
      || v.recap_excluded_category_ids !== undefined,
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
    outcome,
    prerequisite_course_id: prerequisiteCourseId,
    bloom: bloomSchema,
    teaser_mode: teaserSchema,
    category_ids: categoryIds,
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
    sort_order: z.number().int().min(0).max(100000).optional(),
    related_course_id: id.nullable().optional(),
    bloom: bloomSchema,
    category_ids: categoryIds,
    reason,
  }).strict(),
  create_category: z.object({
    label: z.string().trim().min(1).max(60),
    kind: z.enum(["feed", "course", "quest"]).optional(),
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    gate_read_only: z.boolean().optional(),
    reason,
  }).strict().refine(
    // Course/quest topics are labels only; gates live on the
    // course/quest itself, never on its topic category.
    (v) => !v.kind || v.kind === "feed"
      || (v.gate_tier === undefined && v.gate_level === undefined
        && v.gate_read_only === undefined),
    "gate_tier/gate_level/gate_read_only apply to feed categories only"),
  publish_announcement: z.object({
    title: z.string().trim().min(1).max(200),
    body: bodyText,
    body_pt: bodyPt,
    image_url: imageUrl,
    reason,
  }).strict(),

  // P0-C: classroom admin reads (drafts/lesson bodies are
  // classroom-manager-only; handler checks classroom.manage).
  list_courses_admin: z.object({
    search: z.string().trim().max(120).optional(),
    q: z.string().trim().max(120).optional(),
    status: z.enum(["draft", "published"]).optional(),
    tier: z.enum(["free", "member", "standard", "premium", "vip"]).optional(),
    gate_tier: z.enum(["free", "member", "standard", "premium", "vip"]).optional(),
    topic_id: id.optional(),
    page,
    page_size: z.number().int().min(1).max(100).optional(),
  }).strict(),
  get_course_admin: z.object({
    course_id: id,
    search: z.string().trim().max(120).optional(),
    page, page_size: pageSize,
  }).strict(),
  // P0-C: classroom writes (Editor 40+). Paid/level gate, paid-course
  // status change, and paid-content deletes are owner-confirm;
  // plain deletes are staff confirm (two-step, same tool).
  update_course: z.object({
    course_id: id,
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).optional(),
    description_pt: bodyPt,
    cover_url: coverUrl,
    status: publishStatus,
    outcome,
    prerequisite_course_id: prerequisiteCourseId,
    bloom: bloomSchema,
    teaser_mode: teaserSchema,
    category_ids: categoryIds,
    confirm_token: confirmToken,
    reason,
  }).strict().refine(
    (v) => ["title", "description", "description_pt", "cover_url",
      "status", "outcome", "prerequisite_course_id", "bloom",
      "teaser_mode", "category_ids"].some((k) => (v as any)[k] !== undefined),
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
    bloom: bloomSchema,
    teaser_mode: teaserSchema,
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
    bloom: bloomSchema,
    teaser_mode: teaserSchema,
    module_id: id.nullable().optional(),
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    gate_mode: gateMode,
    confirm_token: confirmToken,
    reason,
  }).strict().refine(completeGate, gateRefine.message).refine(
    (v) => ["title", "body", "body_pt", "video_url", "bloom",
      "teaser_mode", "module_id", "gate_tier", "gate_level", "gate_mode"]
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
  // Fase 2: classroom parity (module gate, moves, bulk, resource
  // search) + category admin. Staff reads take no reason, same as
  // list_courses_admin/get_course_admin/list_payment_orders.
  set_module_gate: z.object({
    course_id: id,
    module_id: id,
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    gate_mode: gateMode,
    apply_to_children: z.boolean().optional(),
    reason,
  }).strict().refine(
    (v) => v.gate_mode === "inherit"
      ? v.gate_tier === undefined && v.gate_level === undefined
      : v.gate_tier !== undefined && v.gate_level !== undefined,
    gateRefine.message),
  move_course: z.object({
    course_id: id,
    before_course_id: id.nullable(),
    reason,
  }).strict(),
  move_module: z.object({
    course_id: id,
    module_id: id,
    before_module_id: id.nullable(),
    reason,
  }).strict(),
  bulk_courses: z.object({
    course_ids: z.array(id).min(1).max(100)
      .refine((ids) => new Set(ids).size === ids.length,
        "course_ids must not contain duplicates"),
    action: z.enum(["publish", "unpublish", "delete"]),
    confirm_token: confirmToken,
    reason,
  }).strict(),
  search_resources: z.object({
    search: z.string().trim().max(120).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }).strict(),
  list_categories_admin: z.object({
    kind: z.enum(["feed", "course", "quest"]).optional(),
    search: z.string().trim().max(120).optional(),
    page,
    page_size: pageSize,
  }).strict(),
  rename_category: z.object({
    category_id: id,
    label: z.string().trim().min(1).max(60),
    reason,
  }).strict(),
  reorder_category: z.object({
    category_id: id,
    direction: z.enum(["up", "down"]),
    reason,
  }).strict(),
  delete_category: z.object({
    category_id: id,
    confirm_token: confirmToken,
    reason,
  }).strict(),
  // Fase 4 events/quests parity. Admin reads take no reason,
  // same as the other staff reads. Update gate is complete or
  // absent (gate_tier + gate_level together), never a silent
  // level reset; at least one field must actually change.
  list_events_admin: z.object({ page }).strict(),
  get_event_admin: z.object({ event_id: id }).strict(),
  update_event: z.object({
    event_id: id,
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(4000).optional(),
    description_pt: bodyPt,
    starts_at: z.string().trim().min(1).max(40).optional(),
    ends_at: z.string().trim().min(1).max(40).optional(),
    timezone: z.string().trim().min(1).max(60).optional(),
    location: z.string().trim().max(300).optional(),
    join_url: z.string().trim().max(500).refine((v) => isSafeUrl(v, { httpsOnly: true }), "Join link must start with https://").optional(),
    cover_url: coverUrl,
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    capacity: z.number().int().min(0).max(100000).nullable().optional(),
    status: publishStatus,
    reason,
  }).strict().refine(completeGate, gateRefine.message).refine(
    (v) => ["title", "description", "description_pt", "starts_at",
      "ends_at", "timezone", "location", "join_url", "cover_url",
      "gate_tier", "gate_level", "capacity", "status"]
      .some((k) => (v as any)[k] !== undefined),
    "at least one event field is required"),
  delete_event: z.object({
    event_id: id,
    confirm_token: confirmToken,
    reason,
  }).strict(),
  list_quests_admin: z.object({ page }).strict(),
  get_quest_admin: z.object({ quest_id: id }).strict(),
  list_quest_submissions: z.object({ page }).strict(),
  update_quest: z.object({
    quest_id: id,
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(4000).optional(),
    description_pt: bodyPt,
    points: z.number().int().min(1).max(1000).optional(),
    gate_tier: gateTier.optional(),
    gate_level: gateLevel,
    status: publishStatus,
    sort_order: z.number().int().min(0).max(100000).optional(),
    related_course_id: id.nullable().optional(),
    bloom: bloomSchema,
    category_ids: categoryIds,
    reason,
  }).strict().refine(completeGate, gateRefine.message).refine(
    (v) => ["title", "description", "description_pt", "points",
      "gate_tier", "gate_level", "status", "sort_order",
      "related_course_id", "bloom", "category_ids"]
      .some((k) => (v as any)[k] !== undefined),
    "at least one quest field is required"),
  delete_quest: z.object({
    quest_id: id,
    confirm_token: confirmToken,
    reason,
  }).strict(),
  reorder_quest: z.object({
    quest_id: id,
    direction: z.enum(["up", "down"]),
    reason,
  }).strict(),
  review_quest_submission: z.object({
    submission_id: id,
    decision: z.enum(["approved", "rejected"]),
    review_note: z.string().trim().max(500).optional(),
    reason,
  }).strict(),
  withdraw_quest_submission: z.object({
    submission_id: id,
    reason,
  }).strict(),
  // Fase 5 kategori/moderation/overview. Staff reads take no
  // reason, same as the other staff reads.
  set_category_slowmode: z.object({
    category_id: id,
    slowmode_seconds: z.union([z.literal(0), z.literal(60),
      z.literal(300), z.literal(900), z.literal(3600)]),
    reason,
  }).strict(),
  list_moderation_queue: z.object({ page }).strict(),
  list_hidden_content: z.object({ page }).strict(),
  bulk_moderate: z.object({
    action: z.enum(["approve", "hide"]),
    items: z.array(z.object({
      target_type: z.enum(["post", "comment"]),
      target_id: id,
    }).strict()).min(1).max(500),
    reason,
  }).strict(),
  dismiss_review_signal: z.object({
    signal_id: id,
    reason,
  }).strict(),
  get_overview_stats: empty,
  list_admin_log: z.object({
    page,
    filter: z.string().trim().max(120).optional(),
  }).strict(),
  list_reviews_admin: z.object({ page }).strict(),
  set_review_status: z.object({
    review_id: id,
    status: z.enum(["visible", "hidden"]),
    reason,
  }).strict(),
  get_email_outbox_status: z.object({
    community_held_page: page,
    payment_held_page: page,
  }).strict(),
  requeue_email_outbox: z.object({
    scope: z.enum(["community", "payment"]),
    id: z.string().trim().min(1).max(100).optional(),
    reason,
  }).strict(),
  cleanup_orphan_uploads: z.object({
    dry_run: z.boolean().optional(),
    confirm_token: confirmToken,
    reason,
  }).strict(),
  // Fase 6 members admin (Manage members door; assigned
  // moderators see names, never emails — the door redacts).
  list_members_admin: z.object({
    search: z.string().trim().max(120).optional(),
    tier: z.enum(["standard", "premium", "vip"]).optional(),
    status: z.enum(["active", "banned", "removed"]).optional(),
    trusted: z.boolean().optional(),
    sort: z.enum(["newest", "oldest", "name"]).optional(),
    page, page_size: pageSize,
  }).strict(),
  get_member_admin: z.object({ member_id: id }).strict(),
  list_team_admin: empty,
  set_member_trusted: z.object({
    member_id: id, trusted: z.boolean(), reason,
  }).strict(),
  reinstate_member: z.object({ member_id: id, reason }).strict(),
  // Fase 7 plans/invites/access matrix (Manage tiers/invites/
  // resources doors; team gate.view, owner-only decisions inside
  // the doors + preview_sensitive_action for money/access).
  list_plans_admin: empty,
  list_invites: z.object({
    status: z.enum(["active", "revoked"]).optional(),
    tier: z.enum(["standard", "premium", "vip"]).optional(),
    search: z.string().trim().max(120).optional(),
    page,
  }).strict(),
  create_invite: z.object({
    // Paid tiers are accepted here only so the refusal is honest:
    // staff are rejected, the owner is sent to the confirm step
    // (create_paid_invite). Standard executes directly.
    tier: z.enum(["standard", "premium", "vip"]).optional(),
    email: z.string().trim().email().max(254).optional(),
    max_uses: z.number().int().min(1).max(1000).optional(),
    expires_days: z.number().int().min(0).max(365).optional(),
    reason,
  }).strict().refine(
    (v) => !v.email || v.max_uses === undefined || v.max_uses === 1,
    "an email-bound invite is always single-use; omit max_uses"),
  revoke_invite: z.object({ invite_id: id, reason }).strict(),
  resend_invite: z.object({ invite_id: id, reason }).strict(),
  list_access_resources: z.object({
    // Reading mirrors the human matrix (every kind); setting a
    // course/module/lesson gate here would duplicate the Fase 2
    // classroom gate tools, so set_resource_gate excludes them.
    group: z.enum(["course", "module", "lesson", "quest",
      "event", "category", "post"]).optional(),
    page,
    pages: z.record(z.string(),
      z.number().int().min(1).max(100000)).optional(),
    page_size: pageSize,
    q: z.string().trim().max(200).optional(),
  }).strict(),
  set_resource_gate: z.object({
    kind: z.enum(["quest", "event", "category", "post"]),
    id,
    // Complete gate or explicit post inherit (gate_tier null):
    // a partial gate would silently reset the level.
    gate_tier: z.enum(["free", "member", "premium", "vip"])
      .nullable().optional(),
    gate_level: z.number().int().min(0).max(9).optional(),
    gate_read_only: z.boolean().optional(),
    reason,
  }).strict().refine((v) => v.kind === "post"
      ? (v.gate_tier === null
        ? v.gate_level === undefined && !v.gate_read_only
        : v.gate_tier !== undefined && v.gate_level !== undefined
          && !v.gate_read_only)
      : v.gate_tier != null && v.gate_level !== undefined
        && (v.kind === "category" || !v.gate_read_only),
    "quest/event/category need gate_tier + gate_level together "
    + "(gate_read_only is category-only); post needs gate_tier "
    + "+ gate_level, or gate_tier null to inherit its category"),
  // Fase 2 comprehensive staff tools.
  get_community_settings: empty,
  get_analytics_settings: empty,
  list_payment_orders: z.object({
    status: z.enum(["pending", "paid", "expired", "cancelled", "refunded"]).optional(),
    seller: z.string().trim().min(1).max(80).optional(),
    search: z.string().trim().max(120).optional(),
    page,
  }).strict(),
  // Fase 9 payment desk complete: audit/check/test/proof are
  // team work; cashier settings are owner-only direct (secrets
  // write-only, never through a confirm payload).
  get_payment_order_audit: z.object({ order_id: id, page }).strict(),
  check_payments: z.object({ reason }).strict(),
  test_payment_connection: empty,
  get_cashier_settings: empty,
  update_cashier_settings: z.object({
    settings: z.object({
      bankName: z.string().trim().max(80).optional(),
      bankAccountNumber: z.string().trim().max(40).optional(),
      bankAccountName: z.string().trim().max(120).optional(),
      apiBase: z.string().trim().max(300).optional(),
      alertEmails: z.string().trim().max(1000).optional(),
      bankTransferEnabled: z.boolean().optional(),
      apiToken: z.string().trim().max(500).nullable().optional(),
      webhookSecret: z.string().trim().max(500).nullable().optional(),
    }).strict().refine(
      (v) => Object.keys(v).length > 0,
      "at least one cashier setting is required"),
    reason,
  }).strict(),
  get_payment_proof: z.object({ order_id: id }).strict(),
  upload_asset: z.object({
    filename: z.string().trim().min(1).max(200),
    mime: z.string().trim().min(1).max(100),
    data_base64: z.string().min(1).max(70_000_000),
    reason,
  }).strict(),
  // Fase 8: settings schema derives from the one Manage owner
  // (rules.updateInputSchema) so MCP can never drift from the
  // human form again (name/links limits, brand-media rules, and
  // every advanced field: description_pt, level gates, posting
  // gate, quotas, referral, AutoMod, broadcast cadence, level
  // config). Partial: omitted fields keep current values in the
  // handler merge; unknown keys are rejected, never stripped.
  update_community_settings: updateInputSchema.partial().strict().refine(
    (v) => Object.keys(v).some((k) => k !== "reason"),
    "at least one setting is required"),
  // Fase 8: analytics settings are named, never a free record.
  // Exactly the 16 SETTINGS_SCHEMA keys of the analytics owner
  // (pinned by test); unknown keys are rejected here and again
  // at the analytics door. Secrets are write-only: blank keeps
  // the saved secret, null revokes it, a value replaces it.
  // Non-secret empty/null clears the ID (provider off).
  update_analytics_settings: z.object({
    settings: z.object({
      mode: z.enum(["direct", "gtm"]).optional(),
      ga4Id: analyticsSettingValue,
      ga4ApiSecret: analyticsSettingValue,
      stagingGa4Id: analyticsSettingValue,
      metaDatasetId: analyticsSettingValue,
      metaToken: analyticsSettingValue,
      metaTestCode: analyticsSettingValue,
      tiktokPixelId: analyticsSettingValue,
      tiktokToken: analyticsSettingValue,
      tiktokTestCode: analyticsSettingValue,
      googleAdsId: analyticsSettingValue,
      googleAdsConversionLabel: analyticsSettingValue,
      stagingGoogleAdsId: analyticsSettingValue,
      gtmId: analyticsSettingValue,
      searchConsoleVerification: analyticsSettingValue,
      bingVerification: analyticsSettingValue,
    }).strict().refine(
      (v) => Object.keys(v).length > 0,
      "at least one analytics setting is required"),
    reason,
  }).strict(),
  get_analytics_report: z.object({
    days: z.number().int().min(1).max(365).optional(),
  }).strict(),
  send_analytics_test_event: z.object({ reason }).strict(),
  payment_order_action: z.object({
    action: z.enum(["mark-paid", "reject-proof", "cancel", "retry-fulfillment"]),
    order_id: id,
    reason,
  }).strict(),
  // Stage 3: owner-sensitive, two-step. Payload is validated against
  // the per-action schema in sensitive.ts at preview and confirm.
  preview_sensitive_action: z.object({
    action: z.enum(SENSITIVE_ACTIONS),
    payload: z.record(z.string(), z.unknown()),
  }).strict(),
  confirm_sensitive_action: z.object({
    confirm_token: z.string().trim().min(32).max(128),
  }).strict(),
};


/** destructive per EmDash docs: publish / hide / charge-class actions
 *  are true; reversible member actions, pin, category, and the
 *  reversible steps are false. Preview executes ban/mute/broadcast
 *  in-role and confirm executes the owner sensitive action, so
 *  both are true. */
export const writeDestructive: Record<WriteTool, boolean> = {
  create_post: false,
  create_comment: false,
  edit_post: false,
  delete_post: true,
  edit_comment: false,
  delete_comment: true,
  report_content: false,
  pin_comment: false,
  mark_notification_read: false,
  mark_notifications_read: false,
  update_my_profile: false,
  revoke_connected_agent: true,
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
  publish_announcement: true,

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
  set_module_gate: true,
  move_course: false,
  move_module: false,
  bulk_courses: true,
  search_resources: false,
  list_categories_admin: false,
  rename_category: false,
  reorder_category: false,
  delete_category: true,
  list_events_admin: false,
  get_event_admin: false,
  update_event: true,
  delete_event: true,
  list_quests_admin: false,
  get_quest_admin: false,
  list_quest_submissions: false,
  update_quest: true,
  delete_quest: true,
  reorder_quest: false,
  review_quest_submission: true,
  withdraw_quest_submission: false,
  set_category_slowmode: false,
  list_moderation_queue: false,
  list_hidden_content: false,
  bulk_moderate: true,
  dismiss_review_signal: false,
  get_overview_stats: false,
  list_admin_log: false,
  list_reviews_admin: false,
  set_review_status: true,
  get_email_outbox_status: false,
  requeue_email_outbox: false,
  cleanup_orphan_uploads: true,
  list_members_admin: false,
  get_member_admin: false,
  list_team_admin: false,
  set_member_trusted: false,
  reinstate_member: false,
  list_plans_admin: false,
  list_invites: false,
  create_invite: false,
  revoke_invite: true,
  resend_invite: true,
  list_access_resources: false,
  set_resource_gate: true,
  get_community_settings: false,
  get_analytics_settings: false,
  list_payment_orders: false,
  get_payment_order_audit: false,
  check_payments: true,
  test_payment_connection: false,
  get_cashier_settings: false,
  update_cashier_settings: true,
  get_payment_proof: false,
  upload_asset: false,
  update_community_settings: true,
  update_analytics_settings: true,
  get_analytics_report: false,
  send_analytics_test_event: true,
  payment_order_action: true,
  preview_sensitive_action: true,
  confirm_sensitive_action: true,
};

const WRITE_DESCRIPTIONS: Record<WriteTool, string> = {
  create_post:
    "Create a feed post as the signed-in member. Plain body is converted to Portable Text server-side (or pass body_pt). Same category gate, quota, slowmode, and moderation verdict as the web composer; untrusted members may land in the approval queue (status pending). Never emails members.",
  create_comment:
    "Comment on a published post as the signed-in member, optionally replying to parent_id. Same gates and moderation verdict as the web; may land pending.",
  edit_post:
    "Edit the signed-in member's own post (title, body/body_pt, image_url). Author only, exactly like the web composer; a spam/new-link edit of a published post goes back to the approval queue (status pending).",
  delete_post:
    "Delete a post as its author (staff may delete any post, same as the web). Soft delete: hidden with deleted_at, comments stay for moderation history.",
  edit_comment:
    "Edit the signed-in member's own comment (body/body_pt). Author only; a spam/new-link edit of a published comment goes back to the approval queue.",
  delete_comment:
    "Delete a comment as its author (staff may delete any comment, same as the web).",
  report_content:
    "Report a post or comment to the moderation queue as the signed-in member, with reason_code spam/harassment/hate/sexual/violence/misinformation/other. Deduped while open; enough reporter weight auto-hides pending review. Own content cannot be reported.",
  pin_comment:
    "Pin one top-level comment to the top of its post (post author or staff), or unpin with comment_id null/omitted.",
  mark_notification_read:
    "Mark one of the signed-in member's own notifications read. Returns the remaining unread_count.",
  mark_notifications_read:
    "Mark all of the signed-in member's own notifications read.",
  update_my_profile:
    "Update the signed-in member's own bio (max 280) and/or avatar_url (an image uploaded to this community via upload_asset, or a plain https photo URL; null clears). Omitted fields keep current values.",
  revoke_connected_agent:
    "Revoke one of the signed-in person's own connected AI agents by agent_id from list_connected_agents. That agent's tokens stop working immediately, including this connection if it revokes itself. Another person's grant cannot be revoked.",
  toggle_like:
    "Like or unlike a published post or comment as the signed-in member. Returns the new liked state and like_count.",
  rsvp_event:
    "RSVP going or not_going to a published event as the signed-in member. Tier gate and capacity enforced server-side.",
  submit_quest:
    "Submit work for a published quest as the signed-in member (body and/or https link_url) for mentor review. Replaces a pending submission; an approved quest is locked.",
  mark_lesson_done:
    "Mark a lesson done (default) or not done (done=false) for the signed-in member. Idempotent; gate enforced when marking done. Returns course progress.",
  update_email_preferences:
    "Update the signed-in member's own email preferences: recap_enabled, recap_excluded_category_ids (feed category ids to leave out of the recap; empty array subscribes to all), and/or announcements. Recap cadence comes from the member's plan.",
  moderate:
    "Moderation: approve, hide, dismiss reports on, or restore a post/comment, or trust a member (target_type member, approves their queued content). Staff/owner act globally; assigned moderators only inside their category (global moderators everywhere). Same category scope and audit as Manage.",
  pin_post:
    "Staff: pin (default) or unpin (pinned=false) a published post. At most 3 pinned posts.",
  create_event:
    "Editors and the owner only (moderators cannot): create a calendar event, draft by default (status published to publish immediately). Setting an explicit free, paid-tier, or level access gate is an owner decision: editors are rejected (nothing executes, nothing is queued); the owner proceeds directly. Omitting gate_tier keeps the default. Returns the full admin event including join_url.",
  create_course:
    "Staff: create a course, draft by default (status published to publish immediately), with optional outcome (max 300), prerequisite_course_id (nullable), bloom (remember/understand/apply/analyze/evaluate/create, nullable), teaser_mode (locked-lesson teaser default for the course: first_paragraph default, percent_30, or none; null resets to first_paragraph), and category_ids (up to 20 course-topic category ids). An explicit free or premium/vip gate_tier is an owner decision: staff are rejected (nothing executes, nothing is queued); the owner proceeds directly. Omitting gate_tier keeps the default.",
  create_quest:
    "Editors and the owner only (moderators review, they do not create): create a quest, draft by default (status published to publish immediately), with optional sort_order (curated position; omitted appends at the end), related_course_id (nullable), bloom (nullable), and category_ids (up to 20 quest-topic category ids). Setting an explicit free, paid-tier, or level access gate is an owner decision: editors are rejected (nothing executes, nothing is queued); the owner proceeds directly. Omitting gate_tier keeps the default. Returns the full admin quest.",
  create_category:
    "Staff: create a category (label max 60), kind feed (default), course, or quest; course/quest kinds are topic labels only and take no gate fields. For feed, an explicit free, paid-tier, level, or read-only gate is an owner decision: staff are rejected; omitting gate_tier keeps the default and returns the category list.",
  publish_announcement:
    "Staff: publish a post in the Announcements category WITHOUT emailing anyone. To email members, staff run broadcast_announcement via preview_sensitive_action with this post_id (broadcast is staff+, moderators cannot; the fixed frequency brake applies to everyone).",

  list_courses_admin:
    "Staff: list all courses including drafts, with gate, status, outcome, prerequisite, bloom, topics, has_preview, and lesson count. Optional search (or q), status draft/published, tier/gate_tier filter, topic_id (course-topic category id, filtered server-side), page and page_size (max 100).",
  get_course_admin:
    "Staff: read one course (draft or published) with module structure, complete reading_order_ids, and lessons in reading order (paged: page + page_size, default 50, max 100; lessons_total/lessons_pages/lessons_has_next), each gate and bloom explicit, lesson body_pt and video_url included. Optional search (max 120) filters lessons by title server-side.",
  update_course:
    "Staff: update a course title, description (plain or description_pt Portable Text), cover_url (existing media URL), status draft/published, outcome, prerequisite_course_id (null clears), bloom (null clears), teaser_mode (first_paragraph/percent_30/none; null resets to first_paragraph), and/or category_ids (up to 20 course-topic ids, replaces the topic set; [] clears); omitted fields keep current values. Publishing or unpublishing a premium/vip or level-gated course is owner-only: staff are rejected, the owner proceeds directly. Staff publish free/member courses directly.",
  set_course_gate:
    "Staff: set a course gate (gate_tier free/member/premium/vip + gate_level 0-9, both required). If the current gate is premium/vip or level > 0, or the new gate is free, premium/vip, or level > 0, this is owner-only: staff are rejected (nothing queued), the owner proceeds directly. Lessons inheriting the course gate follow it.",
  set_lesson_gate:
    "Staff: set a lesson gate: gate_mode inherit alone, or gate_tier + gate_level together. If the lesson's current effective gate is premium/vip or level > 0, or the new gate is free, premium/vip, or level > 0, this is owner-only: staff are rejected, the owner proceeds directly.",
  create_module:
    "Staff: create a module at the end of a course.",
  rename_module:
    "Staff: rename a module (course_id + module_id).",
  delete_module:
    "Delete a module; its lessons are NOT deleted, they become ungrouped in the same course. Staff delete a free/member module directly in their role. Deleting a module of a paid/level-gated course is owner-only (staff rejected), and the owner confirms first: first call returns summary + confirm_token and deletes nothing; repeat identical fields plus confirm_token within 10 minutes to execute.",
  create_lesson:
    "Staff: create a lesson at the end of a course (optional module_id, body plain or body_pt Portable Text validated server-side - invalid Portable Text is an error, never an empty body - video_url (video provider link or whole iframe embed code, or uploaded community video), optional bloom (nullable), optional teaser_mode (first_paragraph/percent_30/none; null or omitted inherits the course teaser), optional complete gate). An explicit gate inside a paid/level-gated course, or an explicit free/premium/vip/level gate, is owner-only: staff are rejected, the owner proceeds directly.",
  update_lesson:
    "Staff: update a lesson title, body/body_pt (Portable Text validated; invalid is an error and the stored body is untouched), video_url (video provider link or whole iframe embed code, or uploaded community video), bloom (null clears), teaser_mode (first_paragraph/percent_30/none; null inherits the course teaser), module_id (null = ungrouped), and/or complete gate; omitted fields keep current values. A gate change touching free/paid/level access is owner-only: staff are rejected, the owner proceeds directly.",
  delete_lesson:
    "Delete a lesson and its member progress. Staff delete a free/member lesson directly in their role. Deleting a lesson whose effective gate is premium/vip or level > 0 is owner-only (staff rejected), and the owner confirms first: first call returns summary + confirm_token, repeat identical fields plus confirm_token within 10 minutes.",
  delete_course:
    "Delete a course with its modules, lessons, and member progress. Staff delete a free/member course directly in their role. Deleting a premium/vip or level-gated course is owner-only (staff rejected), and the owner confirms first: first call returns summary + confirm_token, repeat identical fields plus confirm_token within 10 minutes.",
  reorder_lessons:
    "Staff: set the exact lesson order of a course in one idempotent call. lesson_ids must list every lesson of the course exactly once (see get_course_admin). Reading order groups lessons by module, so keep module groups together in the list; the response returns reading_order_ids. Repeating the same call changes nothing.",
  move_lesson:
    "Staff: move one lesson to another module (module_id, null = ungrouped) and/or before another lesson (before_lesson_id, null = end of its module) in one idempotent call. before_lesson_id must be in the destination module.",
  duplicate_course:
    "Staff: duplicate a course with its modules and lessons (no member progress). The copy is always a draft with the same gate; publishing a paid-gated copy is owner-class via update_course.",
  duplicate_lesson:
    "Staff: duplicate a lesson at the end of the same course/module with the same gate and body. Lessons have no draft status, so the copy is visible exactly when the course is published and the reader passes the gate.",
  set_module_gate:
    "Staff: set a module gate: gate_mode inherit alone, or gate_tier + gate_level together. apply_to_children=true also overwrites every lesson gate in the module with this same gate. If the module's current effective gate is premium/vip or level > 0, the new gate is free, premium/vip, or level > 0, or apply_to_children would overwrite a free, paid, or level lesson gate, this is owner-only: staff are rejected (nothing queued), the owner proceeds directly without a confirm step.",
  move_course:
    "Staff: move one course before another course in catalog order (before_course_id null = end). Idempotent; repeating the same call changes nothing.",
  move_module:
    "Staff: move one module before another module in the same course (before_module_id null = end). Idempotent; repeating the same call changes nothing.",
  bulk_courses:
    "Staff: publish, unpublish, or delete 1-100 courses by explicit course_ids in one call. Delete also removes each course's modules, lessons, and member progress. If any target is premium/vip or level-gated, this is owner-only: staff are rejected (nothing queued, nothing changes). The owner confirms first for every action: first call returns summary + confirm_token and changes nothing; repeat identical fields plus confirm_token within 10 minutes to execute. Staff bulk free/member courses directly.",
  search_resources:
    "Staff (classroom managers): search courses, modules, lessons, published posts, events, and quests by title or exact id, including draft courses/modules/lessons/events/quests. Returns kind, id, title, path, absolute url, and gate label per hit (limit default 20, max 50; has_more on the envelope when more matches exist). No lesson/post body is returned.",
  list_categories_admin:
    "Staff: list categories of every kind (feed, course topics, quest topics) in admin view, with kind filter, label/slug search, page and page_size (default 50, max 100). Member list_categories shows feed categories only.",
  rename_category:
    "Staff: rename a category of any kind (label max 60). The slug is regenerated from the new label, so old slug links and filters stop matching; a label whose slug another category already uses is rejected. Returns the category list of that kind.",
  reorder_category:
    "Staff: move a category one step up or down within its own kind (swaps with the neighbour). At the top/bottom edge it is a no-op. Returns the category list of that kind.",
  delete_category:
    "Staff: delete a category of any kind. Posts in it are kept but become uncategorized, course/quest topic assignments and moderator assignments for it are removed, and the category itself is gone. A first call may return summary + confirm_token and delete nothing; repeat identical fields plus confirm_token within 10 minutes to execute.",
  list_events_admin:
    "Editors and the owner only: list all events including drafts, 25 per page (page + total/pages/has_next), upcoming first, with status, gate, capacity, going_count, and join_url. Member list_events shows published events only.",
  get_event_admin:
    "Editors and the owner only: read one event (draft or published) in full, including description_pt and join_url.",
  update_event:
    "Editors and the owner only: update an event title, description (plain or description_pt Portable Text), starts_at/ends_at, timezone, location, join_url, cover_url, capacity (null = unlimited), status draft/published, and/or access gate; omitted fields keep current values. A gate change needs gate_tier + gate_level together and is owner-only: editors are rejected for changing who may access, the owner proceeds directly; editing other fields of a paid-gated event is editor work. Changing or cancelling a published event notifies RSVP-going members.",
  delete_event:
    "Editors and the owner only: delete an event with its RSVPs; going members are notified it was cancelled. Editors delete directly in their role, paid gate or not. The owner confirms first: first call returns summary + confirm_token and deletes nothing; repeat identical fields plus confirm_token within 10 minutes to execute.",
  list_quests_admin:
    "Moderators, editors and the owner: list all quests including drafts, 25 per page (page + total/pages/has_next) in curated order, with status, gate, sort_order, related_course_id, bloom, topics, and submission/approved counts. Member list_quests shows published quests only.",
  get_quest_admin:
    "Moderators, editors and the owner: read one quest (draft or published) in full, including description_pt, sort_order, related course, bloom, topics, and counts.",
  list_quest_submissions:
    "Moderators, editors and the owner: the pending quest review queue, oldest first, 25 per page (page + total/pages/has_next), with quest, member, body/body_pt, and link per submission. Only pending submissions are listed, exactly like the Manage queue; decided submissions are not shown.",
  update_quest:
    "Editors and the owner only: update a quest title, description (plain or description_pt Portable Text), points, status draft/published, sort_order, related_course_id (null clears), bloom (null clears), category_ids (up to 20 quest-topic ids, replaces the topic set; [] clears), and/or access gate; omitted fields keep current values. A gate change needs gate_tier + gate_level together and is owner-only: editors are rejected for changing who may access, the owner proceeds directly.",
  delete_quest:
    "Editors and the owner only: delete a quest with its submissions and topic assignments; points already earned stay. Editors delete directly in their role, paid gate or not. The owner confirms first: first call returns summary + confirm_token and deletes nothing; repeat identical fields plus confirm_token within 10 minutes to execute.",
  reorder_quest:
    "Editors and the owner only: move a quest one step up or down in the curated quest order (swaps with its neighbour and renumbers). At the top/bottom edge it is a no-op and returns moved=false. Returns the new quest order ids.",
  review_quest_submission:
    "Moderators, editors and the owner: approve or reject (decision approved/rejected) one pending quest submission, with an optional review_note the member sees. Approval awards the quest points exactly once. Nobody can review their own submission; an already-decided submission is refused.",
  withdraw_quest_submission:
    "Withdraw your own pending quest submission (submission_id from list_quests my_submission_id). Only your own still-pending submission can be withdrawn; afterwards you may submit again fresh. Another member's or an already-decided submission is refused.",
  set_category_slowmode:
    "Staff: set a feed category slowmode in seconds: 0 (off), 60, 300, 900, or 3600 — one post/comment per member per window in that category. Feed categories only; course/quest topics are refused. Returns the feed category list.",
  list_moderation_queue:
    "Moderators and staff: the moderation queue, 20 items per page (page + total/pages/has_next), pending and reported posts/comments with excerpt, category, report count/weight, reports, author history, and hold reason. Category-scoped moderators see only their categories and never identity review signals; staff/global moderators also get open signals (dismiss via dismiss_review_signal).",
  list_hidden_content:
    "Moderators and staff: hidden posts/comments (moderator-hidden, auto-hidden, author-banned), 20 per page (page + total/pages/has_next), scoped to a category moderator's categories. Restore one with moderate action restore.",
  bulk_moderate:
    "Moderators and staff: approve or hide 1-500 queued/reported posts/comments by explicit items [{target_type post|comment, target_id}] in one call, inside your moderation scope. Returns how many were processed.",
  dismiss_review_signal:
    "Staff and global moderators only (category-scoped moderators are refused): dismiss one open identity review signal from list_moderation_queue signals after human review. Clears the member's review hold when no open signal remains; banning stays a separate explicit act.",
  get_overview_stats:
    "Staff: community overview stats — member count, waiting moderation count, courses/published, visibility, active invites, tier counts, recent members (no email), joined last 30 days, and the latest admin log entries. Same numbers as Manage Overview.",
  list_admin_log:
    "Staff: the admin audit log, 20 entries per page (page + total/pages/has_next), newest first, with actor, action, target, detail, and reason. Optional filter matches the start of the action name (e.g. mcp. or moderation.). Member email is never returned.",
  list_reviews_admin:
    "Staff: all community reviews including hidden ones, 20 per page (page + total/pages/has_next), with status per review. Member list_reviews shows visible reviews only. Hide or restore one with set_review_status.",
  set_review_status:
    "Staff: hide a community review (status hidden, removed from the public About list) or restore it (status visible).",
  get_email_outbox_status:
    "Owner only: email outbox health for the community and payment outboxes — pending/sent/failed/held counts, oldest pending age, last drain, held rows (community_held_page/payment_held_page), and cron registration. Staff are refused.",
  requeue_email_outbox:
    "Owner only: requeue failed/held email outbox rows for scope community or payment, optionally one row by id. Returns how many rows were requeued for the next drain.",
  cleanup_orphan_uploads:
    "Staff: find orphan upload files (unreferenced media past the grace window). dry_run defaults to true and deletes nothing, returning scanned/orphans counts. dry_run=false deletes, but every caller confirms first: first call returns summary + confirm_token and deletes nothing; repeat identical fields plus confirm_token within 10 minutes to execute. Referenced media is never touched.",
  list_members_admin:
    "Team and moderators: the Manage members list — search (name, and email for staff), tier/status/trusted filters, sort newest/oldest/name, page + page_size (default 25, max 100) with total. Assigned (category) moderators see names only, email redacted; staff and the owner see email exactly like Manage. Member list_members never shows email or non-active members.",
  get_member_admin:
    "Team and moderators: one member in full Manage detail — status, tier, role, trust, counts, overrides, sanctions, moderator categories, author history. Email is redacted for assigned moderators, visible to staff/owner like Manage.",
  list_team_admin:
    "Team and moderators: editors + owner (admins, transfer candidates) and every moderator assignment (global and per category) in one read. Email redacted for assigned moderators.",
  set_member_trusted:
    "Staff or global moderator: mark a member trusted (trusted=true, posts skip first-post approval) or untrusted. Category-scoped moderators are refused, same as Manage. Returns the member detail.",
  reinstate_member:
    "Team and moderators: bring a banned member back to active (unban) through the same Manage status door. The member is emailed; paid access follows their stored plan state. A removed member has no membership row left and rejoins as a new Standard member instead.",
  list_plans_admin:
    "Team: the Manage Plans admin read — every tier slot (standard/premium/vip) with benefits, benefit_hidden categories, recap_cadence, active flag and member_count, plus every offer including inactive ones (id, tier, duration_days, price_idr, active). Member list_plans shows active offers only. Changing benefits/active/recap_cadence is owner-only via preview_sensitive_action update_plan_tier; deactivating an offer is delete_plan_offer.",
  list_invites:
    "Team: the Manage invites list, 25 per page (page + total/pages/page_size), newest first, with id, code, tier, bound email, max_uses, uses, status, expiry and granted duration_days. Optional status active/revoked, tier, and search (email or code). Invite codes are access credentials: never share them outside the intended invitee.",
  create_invite:
    "Team: create a Standard invite directly — a link invite (max_uses 1-1000, default 1; expires_days omitted = 30 days, 0 = never expires), or email-bound single-use when email is given (the invite email is sent at once). Returns the created invite with its join_path. A paid-tier invite (premium/vip) is an owner money/access decision: staff are rejected (nothing queued), the owner must use preview_sensitive_action create_paid_invite with an explicit duration_days and confirm.",
  revoke_invite:
    "Team: revoke one invite by invite_id (from list_invites) so its code stops working at once. Already-revoked invites return their revoked status honestly; a missing id is NOT_FOUND. Bulk revoke is preview_sensitive_action bulk_revoke_invites (explicit ids).",
  resend_invite:
    "Team: resend the invite email for one active email-bound invite by invite_id. Link invites and revoked invites are refused. Each resend queues a fresh email.",
  list_access_resources:
    "Team: the Manage access matrix — every gated resource grouped by kind (course/module/lesson/quest/event/category/post) with its gate, per-kind totals in groups, and derived plan benefits over all resources. Optional group (one kind), page/pages per kind, page_size (max 100) and title search q. Reading includes classroom kinds; changing course/module/lesson gates uses set_course_gate/set_module_gate/set_lesson_gate, never this matrix.",
  set_resource_gate:
    "Owner only: set the access gate of one quest, event, feed category, or post (kind + id) — gate_tier free/member/premium/vip + gate_level 0-9 together; gate_read_only applies to feed categories only; a post may instead take gate_tier null to inherit its category gate. Staff are rejected for every gate here, free included (nothing queued); the owner proceeds directly without a confirm step. Course/module/lesson kinds are refused: use the classroom gate tools. Returns the updated row plus the refreshed matrix and benefits. Bulk is preview_sensitive_action bulk_set_resource_gate.",
  get_community_settings:
    "Staff: read the full community settings row (identity, description + description_pt, tagline, logo, cover, accent, links, rules, welcome, visibility, join_mode, comment/leaderboard level gates, posting_gate, raid_mode, per-tier quotas, referral, watched words, AutoMod, broadcast cadence, level_config) and your decision rights. Write scope required (staff read).",
  get_analytics_settings:
    "Owner only: read analytics provider configuration. Secret values are write-only and never returned; only set/not-set booleans come back.",
  list_payment_orders:
    "Staff: list payment desk orders (pending/paid/expired/cancelled/refunded), optional seller filter (source plugin id, e.g. community; sellers list in the reply names every seller), search, paged, with queues and your desk permissions. Refund is owner-only via preview_sensitive_action refund_order.",
  get_payment_order_audit:
    "Staff: audit trail for one payment order (order_id from list_payment_orders), paged — every desk/provider transition recorded for that order. Team only, same door as the Manage Payment tab audit view.",
  check_payments:
    "Staff: run the cashier payment check now (polls Moota mutations and applies matches, which can mark orders paid and fulfill them). Same Check payments button as Manage. Returns checked/message/counts honestly; with Moota unconfigured it reports that and changes nothing.",
  test_payment_connection:
    "Staff: test the saved Moota connection (uses the saved token, never a value you pass). Same Test Moota connection button as Manage; reports connected or the honest failure. Changes nothing.",
  get_cashier_settings:
    "Owner only: read cashier settings — bank name/account/holder, Moota API URL, alert emails, bank-transfer enabled, configured flags. Secret values are write-only and never returned; only secretsSet booleans (apiToken/webhookSecret) come back. Staff are rejected.",
  update_cashier_settings:
    "Owner only, direct (no confirm step; secrets never travel in a confirm payload): update cashier settings through the same payment door as Manage — bankName, bankAccountNumber, bankAccountName, apiBase (https Moota URL), alertEmails (comma-separated), bankTransferEnabled. Secrets apiToken/webhookSecret are write-only: blank/omitted keeps the saved secret, null revokes it, a value replaces it; saved secrets are never returned, only secretsSet booleans. Unknown keys are rejected. Staff are rejected, nothing queued.",
  get_payment_proof:
    "Staff: read one order's transfer proof image (order_id from list_payment_orders) as base64 with content_type and byte_length, capped at 5 MB, through the same payment door that serves the human proof link. Orders without proof are an honest error. Proof is buyer evidence: never share it outside the desk team.",
  upload_asset:
    "Upload one file (base64) through the same storeUpload door as the web: images, audio and PDF for members (daily quota 20 files / 50 MB), video and office/ZIP staff-only, staff caps larger. Returns the community media URL to embed in body_pt, cover_url, image_url or avatar_url. Multi-media posts/lessons embed several uploaded URLs in body_pt.",
  update_community_settings:
    "Staff: update any community setting through the same Manage door and schema as the human form — identity/brand (name max 80, description, description_pt, tagline, uploaded logo/cover only, accent_color, up to 12 https links — each {platform website|facebook|instagram|threads|linkedin|pinterest|youtube|tiktok|telegram|custom, label, url, icon_url?} shown as an icon row in the footer and on About (mobile), array order = display order, platform optional (guessed from the hostname), icon_url only for website/custom and only an uploaded media path (upload_asset first), about_media gallery of up to 6 slides — {kind:image|video, src} uploaded media paths only, or {kind:embed, provider " + providersForSurface("about").join("|") + ", providerId}; [] clears it and About falls back to cover_url, rules_pt, welcome_message), comment_min_level, leaderboard_min_level, posting_gate, quota_standard/premium/vip (0 = unlimited), referral_enabled/referral_reward_days, broadcast_min_interval_hours (24/72/168), level_config (9 titles + 9 thresholds), and operational raid_mode, watched_words, automod_enabled, automod_blocked_domains, automod_hold_shorteners, automod_mention_limit. Omitted fields keep current values. Business settings are owner-only: staff changing them are rejected (nothing queued); operational settings are staff work. visibility/join_mode are owner-only AND need the owner to click the emailed confirmation link — the agent cannot complete that step; non-critical fields in the same call save at once and the reply carries pending_confirmation.",
  update_analytics_settings:
    "Owner only: plug in, replace, or revoke analytics credentials write-only through the same Manage door. settings takes only the 16 named keys: mode (direct|gtm), ga4Id, ga4ApiSecret, stagingGa4Id, metaDatasetId, metaToken, metaTestCode, tiktokPixelId, tiktokToken, tiktokTestCode, googleAdsId, googleAdsConversionLabel, stagingGoogleAdsId, gtmId, searchConsoleVerification, bingVerification. Unknown keys are rejected. Secrets (ga4ApiSecret, metaToken, tiktokToken): blank keeps the saved secret, null revokes it, a value replaces it; saved secrets are never returned, only secretsSet booleans. Empty/null ID turns that provider off. Direct providers XOR GTM is enforced by the analytics owner. Editor/staff are rejected.",
  get_analytics_report:
    "Owner only: first-party funnel report for the last days (1-365, default 30) — aggregate rollup only, small groups suppressed, no member content or IDs. Same report as Manage Overview. Editor/staff are rejected.",
  send_analytics_test_event:
    "Owner only: run the analytics test dispatch through the same Manage door — drains the queued provider outbox now and reports which providers are active plus checked/delivered/failed/skipped. On staging only test-code/staging-ID providers receive anything; with no provider configured it honestly reports none active and sends nothing. Editor/staff are rejected.",
  payment_order_action:
    "Staff: payment desk action on one order: mark-paid, reject-proof, cancel, or retry-fulfillment, inside your desk role (moderators may mark paid). Refund is not here: owner-only via preview_sensitive_action refund_order with confirm.",
  preview_sensitive_action:
    "Sensitive action in the connected person's role; there is no approval queue. grant_tier/revoke_tier/upsert_plan_offer/update_plan_tier/delete_plan_offer/set_member_override/create_paid_invite/bulk_set_resource_gate/export_members/set_member_role/refund_order/transfer_owner and bulk_members tier are owner-only: staff are rejected. ban_member/mute_member/remove_member/sanction_member/lift_sanction/bulk_members (trust/untrust/ban/remove)/bulk_revoke_invites/set_category_moderator (editor+owner)/broadcast_announcement inside your capability execute immediately (staff ban/remove permanent + broadcast, moderators ban up to 7 days / mute / warn / timeout, members only, never team or the owner; broadcast staff+ only). The owner instead gets a summary + single-use confirm_token (10 minutes) for confirm_sensitive_action and nothing executes yet. action + payload: grant_tier {user_id, tier, duration_days (days or null=lifetime, required for paid), mode (required for standard: scheduled=Standard at expiry, immediate=end paid access now forfeiting remaining/scheduled paid time, refund manual), reason?} returns before/after/action/explanation server state; revoke_tier {user_id, reason?} is the same door as grant_tier standard immediate; ban_member {user_id, ban_days?, hide_content?, reason}; mute_member {user_id, duration_hours 1|24|168, reason}; broadcast_announcement {post_id} or {title, body, category_slug?}; upsert_plan_offer {tier premium|vip, duration_days 30|365|null, price_idr, active?, reason?}; export_members {status?, tier?, search?, trusted?, reason} returns CSV with emails; set_member_role {user_id, role member|moderator|editor, reason}; refund_order {order_id, amount_idr? (omit = full), reason}; remove_member {user_id, hide_content?, reason}; bulk_members {ids[1-500 explicit], bulk_action tier|trust|untrust|ban|remove, slot?, mode? (required for bulk standard, same scheduled/immediate choice), duration_days?, hide_content?, ban_days?, reason} (no all-filtered) returns count/failed/results per id; transfer_owner {user_id, reason}; set_category_moderator {user_id, category_id? (omit = global), assign, reason}; sanction_member {user_id, kind warn|mute|timeout, duration_hours 1|24|168 (warn: none), reason}; lift_sanction {sanction_id, reason?}; update_plan_tier {slot standard|premium|vip, benefits? (max 8 lines), active?, benefit_hidden? [courses|categories|quests|events|feed|quota_priority|recap], recap_cadence? none|weekly|daily, reason} (Standard cannot be turned off); delete_plan_offer {offer_id, reason} deactivates the offer, it is not a hard delete; set_member_override {user_id, resource_type course|lesson|post|event|quest, resource_id, grant, reason} grants/revokes one member's access to one gated resource and notifies them; create_paid_invite {tier premium|vip, email?, max_uses?, expires_days?, duration_days (days or null=lifetime, required), reason} (email = email-bound single-use + invite email sent on confirm); bulk_revoke_invites {ids[1-500 explicit], reason}; bulk_set_resource_gate {items[{kind quest|event|category|post, id} 1-500 explicit], gate_tier, gate_level, gate_read_only? (category items only), reason} (course/module/lesson refused, use the classroom gate tools). user_id is the target member, never the actor.",
  confirm_sensitive_action:
    "Owner only, step 2 of 2: execute the sensitive action bound to confirm_token from preview_sensitive_action. Single-use, expires in 10 minutes, bound to the same owner and payload; a failed execution consumes the token, preview again. Staff cannot confirm.",
};

const writeHandlers: Record<string, Handler> = {
  ...memberWriteHandlers,
  ...staffWriteHandlers,
  ...staffReadHandlers,
  ...classroomWriteHandlers,
  ...sensitiveHandlers,
} as Record<string, Handler>;


// ---------- One registry, personal-token door ----------

export interface CommunityTool {
  name: string;
  description: string;
  input: z.ZodTypeAny;
  destructive: boolean;
  /** Read annotation: member reads + classroom-manager admin
   *  reads mutate nothing. Scope is stricter than the annotation:
   *  a read-scoped token may call member reads only, never the
   *  privileged admin reads (drafts/lesson bodies). */
  readOnly: boolean;
  /** Staff admin read (drafts): write-scoped token + classroom
   *  manager only, even though it mutates nothing. */
  privilegedRead: boolean;
  /** Capability the caller must hold for this tool to be listed
   *  or called at all; null = any active member. Mirrors the
   *  handler gate, answered by the one capability table — the
   *  handler still enforces per-action/target limits. */
  requires: Capability | "owner" | null;
  handler: Handler;
}

/** Handler-gate mirror per tool group (Batch O): moderate is
 *  moderation.queue (scoped moderators included), the other
 *  staff writes are gate.view, classroom reads/writes (incl.
 *  create_course) are classroom.manage, sensitive preview needs
 *  a ban/mute/broadcast/owner action the caller may run
 *  (member.ban row covers exactly those actors), confirm is the
 *  owner person only. */
function toolRequires(name: string): Capability | "owner" | null {
  // Fase 4 explicit rows (human parity): events are
  // classroom.manage, quest CRUD quest.manage, quest admin
  // reads/review quest.review — the staffRead classroom default
  // below must never swallow the quest reads, and moderators
  // must not see event/quest creation. Withdraw is member work.
  if (["create_event", "list_events_admin", "get_event_admin",
    "update_event", "delete_event"].includes(name))
    return "classroom.manage";
  if (["create_quest", "update_quest", "delete_quest",
    "reorder_quest"].includes(name))
    return "quest.manage";
  if (["list_quests_admin", "get_quest_admin",
    "list_quest_submissions", "review_quest_submission"].includes(name))
    return "quest.review";
  if (name === "withdraw_quest_submission") return null;
  // Fase 5 explicit rows (human parity): moderation reads/bulk/
  // signal are moderation.queue (scoped moderators included);
  // overview/log/reviews/slowmode/cleanup are team work
  // (gate.view); email outbox status + requeue are owner-only
  // inside the Manage overview door.
  if (["list_moderation_queue", "list_hidden_content",
    "bulk_moderate", "dismiss_review_signal"].includes(name))
    return "moderation.queue";
  if (["get_overview_stats", "list_admin_log",
    "list_reviews_admin"].includes(name))
    return "gate.view";
  if (name === "get_email_outbox_status"
    || name === "requeue_email_outbox") return "owner";
  // Fase 6 members admin: member.manage row (owner/editor/
  // moderator incl. assigned; the Manage door redacts email
  // for assigned moderators and limits trust to staff/global).
  if (["list_members_admin", "get_member_admin", "list_team_admin",
    "set_member_trusted", "reinstate_member"].includes(name))
    return "member.manage";
  // Fase 7 plans/invites/access: team work (gate.view, assigned
  // moderators excluded, same as the Manage route base gate);
  // owner-only decisions are enforced inside the doors/handlers.
  if (["list_plans_admin", "list_invites", "create_invite",
    "revoke_invite", "resend_invite", "list_access_resources",
    "set_resource_gate"].includes(name))
    return "gate.view";
  if (name in memberReadHandlers || name in memberWriteHandlers)
    return null;
  if (name === "moderate") return "moderation.queue";
  if (name === "preview_sensitive_action") return "member.ban";
  if (name === "confirm_sensitive_action") return "owner";
  if (name === "get_analytics_settings"
    || name === "update_analytics_settings"
    || name === "get_analytics_report"
    || name === "send_analytics_test_event"
    || name === "get_cashier_settings"
    || name === "update_cashier_settings") return "owner";
  if (name === "list_categories_admin") return "gate.view";
  if (name === "get_community_settings" || name === "list_payment_orders"
    || name === "get_payment_order_audit" || name === "check_payments"
    || name === "test_payment_connection" || name === "get_payment_proof"
    || name === "update_community_settings"
    || name === "payment_order_action") return "gate.view";
  if (name === "create_course" || name in staffReadHandlers
    || name in classroomWriteHandlers)
    return "classroom.manage";
  return "gate.view"; // remaining staff writes
}

/** May this caller see/call the tool at all? One answer for
 *  tools/list and tools/call, from the capability table. */
export function toolVisibleToCaller(
  tool: CommunityTool, caller: Caller,
): boolean {
  if (!tool.requires) return caller.activeMember;
  const owner = isOwnerPerson(
    caller.personId, caller.community?.owner_user_id);
  if (tool.requires === "owner") return owner;
  return canRoleNumber(caller.role, tool.requires, {
    isOwner: owner,
    moderatorCategories: caller.moderatorCategories,
  });
}


/** Parity declaration (operator contract Fase 1): every tool
 *  names the human door it mirrors — "manage:<route>:<action>",
 *  "payment:<PaymentDeskAction>", "member:<surface>" for member
 *  web parity, or "mcp-only:<reason>". The parity guard test
 *  proves every MANAGE_ACTIONS + PaymentDeskAction action has a
 *  tool here or a written shrinking exception, so a new Manage
 *  action without an agent tool fails tests before merge. */
export const TOOL_PARITY: Record<string, string[]> = {
  get_my_profile: ["member:profile"], get_my_level: ["member:profile"],
  list_categories: ["manage:categories:list"],
  list_posts: ["member:feed"], get_post: ["member:feed"],
  list_comments: ["member:feed"], search_community: ["member:search"],
  list_reviews: ["manage:overview:reviews"],
  list_courses: ["member:classroom"], get_course: ["member:classroom"],
  get_lesson: ["manage:classroom:get-lesson"],
  list_events: ["manage:events:list"], get_event: ["manage:events:get"],
  get_event_calendar_links: ["member:calendar"],
  list_quests: ["manage:quests:list"],
  get_leaderboard: ["member:leaderboard"],
  list_members: ["member:members"],
  get_member_profile: ["member:members"],
  list_plans: ["manage:tiers:list"],
  list_notifications: ["member:notifications"],
  get_email_preferences: ["member:settings"],
  get_share_link: ["member:share"],
  create_post: ["member:feed"], create_comment: ["member:feed"],
  edit_post: ["member:feed"], delete_post: ["member:feed"],
  edit_comment: ["member:feed"], delete_comment: ["member:feed"],
  report_content: ["member:feed"], pin_comment: ["member:feed"],
  mark_notification_read: ["member:notifications"],
  mark_notifications_read: ["member:notifications"],
  update_my_profile: ["member:profile"],
  revoke_connected_agent: ["member:profile"],
  get_my_referral: ["member:profile"],
  list_connected_agents: ["member:profile"],
  toggle_like: ["member:feed"], rsvp_event: ["member:calendar"],
  submit_quest: ["member:quests"], mark_lesson_done: ["member:classroom"],
  update_email_preferences: ["member:settings"],
  moderate: ["manage:moderate:approve", "manage:moderate:hide",
    "manage:moderate:trust", "manage:moderate:dismiss",
    "manage:moderate:restore"],
  pin_post: ["manage:moderate:pin", "manage:moderate:unpin"],
  create_event: ["manage:events:create"],
  create_course: ["manage:classroom:create-course"],
  create_quest: ["manage:quests:create"],
  create_category: ["manage:categories:create"],
  publish_announcement: ["member:feed"],
  list_courses_admin: ["manage:classroom:list-admin"],
  get_course_admin: ["manage:classroom:get-course",
    "manage:classroom:list-modules", "manage:classroom:list-lessons"],
  update_course: ["manage:classroom:update-course"],
  set_course_gate: ["manage:classroom:gate.set"],
  set_lesson_gate: ["manage:classroom:gate.set"],
  create_module: ["manage:classroom:create-module"],
  rename_module: ["manage:classroom:rename-module"],
  delete_module: ["manage:classroom:delete-module"],
  create_lesson: ["manage:classroom:create-lesson"],
  update_lesson: ["manage:classroom:update-lesson"],
  delete_lesson: ["manage:classroom:delete-lesson"],
  delete_course: ["manage:classroom:delete-course"],
  reorder_lessons: ["manage:classroom:reorder"],
  move_lesson: ["manage:classroom:move-lesson-module"],
  duplicate_course: ["manage:classroom:duplicate-course"],
  duplicate_lesson: ["manage:classroom:duplicate-lesson"],
  set_module_gate: ["manage:classroom:gate.set"],
  move_course: ["manage:classroom:reorder"],
  move_module: ["manage:classroom:reorder"],
  bulk_courses: ["manage:classroom:bulk-courses"],
  search_resources: ["manage:classroom:resource-search"],
  list_categories_admin: ["manage:categories:list"],
  rename_category: ["manage:categories:rename"],
  reorder_category: ["manage:categories:reorder"],
  delete_category: ["manage:categories:delete"],
  list_events_admin: ["manage:events:list"],
  get_event_admin: ["manage:events:get"],
  update_event: ["manage:events:update"],
  delete_event: ["manage:events:delete"],
  list_quests_admin: ["manage:quests:list"],
  get_quest_admin: ["manage:quests:get"],
  list_quest_submissions: ["manage:quests:list"],
  update_quest: ["manage:quests:update"],
  delete_quest: ["manage:quests:delete"],
  reorder_quest: ["manage:quests:update"],
  review_quest_submission: ["manage:quests:review"],
  withdraw_quest_submission: ["member:quests"],
  set_category_slowmode: ["manage:categories:slowmode"],
  list_moderation_queue: ["manage:moderation:"],
  list_hidden_content: ["manage:moderation:hidden",
    "manage:moderate:hidden"],
  bulk_moderate: ["manage:moderate:bulk-approve",
    "manage:moderate:bulk-hide"],
  dismiss_review_signal: ["manage:moderate:signal-dismiss"],
  get_overview_stats: ["manage:overview:"],
  list_admin_log: ["manage:overview:log"],
  list_reviews_admin: ["manage:overview:reviews"],
  set_review_status: ["manage:overview:review-status"],
  get_email_outbox_status: ["manage:overview:email-status"],
  requeue_email_outbox: ["manage:overview:email-requeue"],
  cleanup_orphan_uploads: ["manage:overview:cleanup-orphans"],
  list_members_admin: ["manage:members:list"],
  get_member_admin: ["manage:members:detail"],
  list_team_admin: ["manage:members:admin-list",
    "manage:members:moderators"],
  set_member_trusted: ["manage:members:trusted"],
  reinstate_member: ["manage:members:status"],
  list_plans_admin: ["manage:tiers:list"],
  list_invites: ["manage:invites:list"],
  create_invite: ["manage:invites:create", "manage:invites:email"],
  revoke_invite: ["manage:invites:revoke"],
  resend_invite: ["manage:invites:resend"],
  list_access_resources: ["manage:resources:list"],
  set_resource_gate: ["manage:resources:set"],
  get_community_settings: ["manage:summary:"],
  get_analytics_settings: ["manage:analytics:view"],
  list_payment_orders: ["mcp-only:payment desk list read"],
  get_payment_order_audit: ["mcp-only:payment desk audit read"],
  check_payments: ["mcp-only:payment desk check"],
  test_payment_connection: ["mcp-only:payment desk test connection"],
  get_cashier_settings: ["mcp-only:cashier settings read"],
  update_cashier_settings: ["mcp-only:cashier settings update"],
  get_payment_proof: ["mcp-only:payment proof read"],
  upload_asset: ["member:upload"],
  update_community_settings: ["manage:update:"],
  update_analytics_settings: ["manage:analytics:save"],
  get_analytics_report: ["manage:analytics:report"],
  send_analytics_test_event: ["manage:analytics:test"],
  payment_order_action: ["payment:mark-paid", "payment:reject-proof",
    "payment:cancel", "payment:retry-fulfillment"],
  preview_sensitive_action: ["manage:tiers:assign",
    "manage:tiers:revoke", "manage:tiers:revoke-tier",
    "manage:tiers:offer-upsert", "manage:members:export",
    "manage:members:set-role", "manage:members:status",
    "manage:members:bulk", "manage:members:transfer-owner",
    "manage:members:moderator", "manage:members:sanction",
    "manage:members:sanction-lift",
    "manage:tiers:update", "manage:tiers:override",
    "manage:tiers:offer-delete",
    "manage:invites:create", "manage:invites:email",
    "manage:invites:bulk-revoke", "manage:resources:bulk-set",
    "payment:refund", "member:broadcast"],
  confirm_sensitive_action: ["mcp-only:confirm step of preview"],
};

export function communityTools(): CommunityTool[] {
  const readNames = new Set([
    ...Object.keys(memberReadHandlers), ...Object.keys(staffReadHandlers),
  ]);
  const all: Record<string, Handler> = {
    ...(memberReadHandlers as Record<string, Handler>), ...writeHandlers,
  };
  const schemas: Record<string, z.ZodTypeAny> = {
    ...memberReadSchemas, ...writeSchemas,
  };
  const descriptions: Record<string, string> = {
    ...DESCRIPTIONS, ...WRITE_DESCRIPTIONS,
  };
  const destructive: Record<string, boolean> = {
    ...readDestructive, ...writeDestructive,
  };
  return Object.keys(all).map((name) => ({
    name,
    description: descriptions[name],
    input: schemas[name],
    destructive: !!destructive[name],
    readOnly: readNames.has(name),
    privilegedRead: name in staffReadHandlers,
    requires: toolRequires(name),
    handler: all[name],
  }));
}

/** Dispatch one tool for an already-resolved caller. Unknown tool
 *  and invalid input are error envelopes, never throws. */
export async function callCommunityTool(
  caller: Caller,
  name: string, input: unknown, ctx: any,
): Promise<Record<string, unknown>> {
  const tool = communityTools().find((t) => t.name === name);
  if (!tool)
    return { ok: false, error: "NOT_FOUND", message: `Unknown tool: ${name}` };
  try {
    const parsed = tool.input.parse(input ?? {});
    const out = await tool.handler(caller, parsed, ctx);
    return (out && typeof out === "object")
      ? out as Record<string, unknown> : { ok: true, result: out };
  } catch (e) {
    return errorResult(e);
  }
}
