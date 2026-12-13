// MCP tool declarations (Contract 1: member read tools).
// Official EmDash pattern: each tool references a private JSON route with
// an explicit permission and a Zod input schema. Tool names surface as
// community__<name> on the site MCP server; callers need the
// mcp:tools:community OAuth scope plus the route permission, and handlers
// still enforce membership/tier/level gates per user.
import { z } from "astro/zod";
import { errorResult, resolveCaller } from "./guard";
import { memberReadHandlers, type MemberReadTool } from "./member-read";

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

const routeName = (tool: MemberReadTool) => `mcp/${tool}`;

/** Private routes backing the MCP tools. One thin route per tool. */
export function memberReadRoutes() {
  const routes: Record<string, unknown> = {};
  for (const tool of Object.keys(memberReadHandlers) as MemberReadTool[]) {
    const schema = memberReadSchemas[tool];
    const handler = memberReadHandlers[tool] as (
      caller: Awaited<ReturnType<typeof resolveCaller>>,
      input: any,
      ctx: any,
    ) => Promise<unknown>;
    routes[routeName(tool)] = {
      input: schema,
      permission: "content:read",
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

/** mcp.tools declaration for definePlugin(). All Contract 1 tools are
 *  read-only, so destructive is false across the board. */
export function memberReadTools() {
  const tools: Record<string, unknown> = {};
  for (const tool of Object.keys(memberReadHandlers) as MemberReadTool[]) {
    tools[tool] = {
      description: DESCRIPTIONS[tool],
      route: routeName(tool),
      input: memberReadSchemas[tool],
      destructive: false,
    };
  }
  return tools;
}
