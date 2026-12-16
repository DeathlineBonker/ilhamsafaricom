// MCP guard: the one place caller identity, membership gates, and
// sensitive-field filtering for MCP tools live. Identity comes only from
// ctx.user (resolved by the EmDash host); never from tool input.
// No auto-join: calling a read tool never creates a membership.
import { COMMUNITY_SLUG, isStaffRole, isAdminRole } from "../constants";
import {
  canReadInside, canReadPublic, gateForResource, postGate, resolveGate, safeErrorMessage,
  type Community, type CourseRow, type EventRow, type GateActor,
  type LessonRow, type ModuleRow, type PostRow, type CommentRow,
} from "../rules";
import { currentOwnerId, getCommunityBySlug, membershipStatus } from "../store";
import { parsePortableText, type PortableText } from "../portable";
import { gateContext, type GateContext } from "../tiers";

export class McpToolError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const fail = (code: string, message: string): never => {
  throw new McpToolError(code, message);
};

/** Stable error envelope for every MCP tool. */
export function errorResult(e: unknown) {
  if (e instanceof McpToolError)
    return { ok: false, error: e.code, message: e.message };
  if (e instanceof Error && e.name === "ZodError")
    return { ok: false, error: "INVALID_INPUT", message: "Please check your input and try again." };
  return {
    ok: false,
    error: "INTERNAL",
    message: safeErrorMessage(e, "Something went wrong. Please try again."),
  };
}

export interface Caller {
  userId: string;
  role: number;
  staff: boolean;
  community: Community;
  /** Membership status row: active | banned | left | removed | null. */
  status: string | null;
  activeMember: boolean;
  gate: GateContext;
}

/** Resolve the caller from ctx.user only. Host role is the authority
 *  truth; the mirrored staff_role column never raises it (a downgraded
 *  host role must lose staff/admin immediately, mirror or not). */
export async function resolveCaller(ctx: any): Promise<Caller> {
  const user = ctx?.user;
  if (!user?.id) fail("UNAUTHENTICATED", "Sign in required.");
  const userId = String(user.id);
  const community = await getCommunityBySlug(COMMUNITY_SLUG);
  if (!community) fail("NOT_FOUND", "Community not found.");
  const [status, gate] = await Promise.all([
    membershipStatus(community!.id, userId),
    gateContext(userId),
  ]);
  const role = Number(user.role ?? 0) || 0;
  return {
    userId,
    role,
    staff: isStaffRole(role),
    community: community!,
    status,
    activeMember: status === "active" || isStaffRole(role),
    gate,
  };
}

/** Feed/search read gate (canReadPublic): banned/left read nothing. */
export function assertCanReadPublic(c: Caller): void {
  if (!canReadPublic(c.community, { role: c.role }, c.status))
    fail("FORBIDDEN", "Your membership does not allow reading this community.");
}

/** Inside-tab read gate (canReadInside): private/invite-only needs an
 *  active membership; banned/left are blocked everywhere. */
export function assertCanReadInside(c: Caller): void {
  if (!canReadInside(c.community, { role: c.role }, c.status))
    fail("FORBIDDEN", "Join the community to read this.");
}

/** Active-member gate for member-only reads (notifications, quests...). */
export function assertActiveMemberCaller(c: Caller): void {
  if (!c.activeMember)
    fail("FORBIDDEN", "Your membership is not active.");
}

/** Staff gate for Stage 2 write tools (handler-level defense in depth;
 *  the route permission content:create is also checked by the host). */
export function assertStaffCaller(c: Caller): void {
  if (!isStaffRole(c.role))
    fail("FORBIDDEN", "Staff only.");
}

/** Owner gate for Stage 3 sensitive tools: EmDash Admin role AND the
 *  explicit community owner (currentOwnerId). Role alone is not enough
 *  — same rule as tier/billing authority in the plugin routes. */
export async function assertOwnerCaller(c: Caller): Promise<string> {
  if (!isAdminRole(c.role))
    fail("FORBIDDEN", "Only the community owner can do this.");
  const ownerId = await currentOwnerId();
  if (!ownerId || c.userId !== ownerId)
    fail("FORBIDDEN", "Only the community owner can do this.");
  return ownerId!;
}

// ---------- Token-scope defense (known host gap) ----------
// Host finding (EmDash mcp route + PluginRouteRegistry, verified in
// node_modules/emdash dist): a plugin MCP tool call is gated only by
// the mcp:tools:community token scope plus hasPermission(role) for the
// route permission. The token's content scopes are NOT checked, so a
// token consented for content:read + mcp:tools:community can call a
// write tool whenever the user's role passes the route permission.
// The route ctx handed to this plugin ({ user, input, request,
// requestMeta, ui, ...host context }) does not expose tokenScopes, so
// we cannot distinguish a read-only token from a write token today.
// Defense: if a future host exposes scopes on ctx (any of the shapes
// below), write handlers require a write scope; while scopes are not
// exposed this is a no-op so the owner flow keeps working. The route
// permission levels (content:create / plugins:manage) remain the
// enforced floor and are asserted in tests/mcp-write.test.ts.
export function tokenScopesFromCtx(ctx: any): string[] | null {
  const raw = ctx?.tokenScopes ?? ctx?.scopes ?? ctx?.auth?.scopes
    ?? ctx?.token?.scopes ?? ctx?.user?.scopes;
  if (Array.isArray(raw)) {
    const scopes = raw.filter((s) => typeof s === "string");
    return scopes.length ? scopes : null;
  }
  if (typeof raw === "string" && raw.trim())
    return raw.trim().split(/\s+/);
  return null;
}

/** Require a write-capable token scope when the host exposes scopes.
 *  Member/staff writes need content:write; owner-sensitive writes
 *  need an admin-class scope. "admin" satisfies both. */
export function assertWriteScope(ctx: any, level: "member" | "staff" | "owner"): void {
  const scopes = tokenScopesFromCtx(ctx);
  if (!scopes) return; // not exposed by host: see gap note above
  // Only scopes a token can actually hold (host VALID_SCOPES):
  // content:write (Contributor+) for member/staff writes,
  // settings:manage/admin (Admin) for owner-sensitive writes.
  // "plugins:manage" is a route permission, never a token scope.
  const required = level === "owner"
    ? ["settings:manage", "admin"]
    : ["content:write", "admin"];
  if (!required.some((s) => scopes.includes(s)))
    fail("FORBIDDEN",
      `This connection is read-only for community writes; reconnect with ${required[0]} scope.`);
}

export function gateActor(c: Caller, override = false): GateActor {
  return {
    loggedIn: true,
    activeMember: c.gate.activeMember,
    tier: c.gate.tier,
    level: c.gate.level,
    staff: c.staff,
    override,
  };
}

// ---------- Sensitive-field filters (server-side, unit-tested) ----------

/** Post shape for MCP: no author email exists on PostRow; keep it that
 *  way by picking fields explicitly instead of spreading the row. */
/** ED-43: API/MCP return plain + parsed Portable Text consistently. */
export const portableOrNull = (ptJson?: string | null): PortableText | null =>
  parsePortableText(ptJson);

export function publicPost(p: PostRow) {
  return {
    id: p.id,
    slug: p.slug ?? null,
    author_id: p.author_id,
    author_name: p.author_name,
    author_tier: p.author_tier ?? "standard",
    author_is_owner: p.author_is_owner === 1,
    category_slug: p.category_slug,
    category_label: p.category_label,
    title: p.title,
    body: p.body,
    body_pt: portableOrNull(p.body_pt),
    status: p.status,
    pinned: p.pinned === 1,
    image_url: p.image_url ?? "",
    like_count: p.like_count,
    comment_count: p.comment_count,
    created_at: p.created_at,
    edited_at: p.edited_at ?? null,
    last_comment_at: p.last_comment_at,
  };
}

export function publicComment(cm: CommentRow) {
  return {
    id: cm.id,
    parent_id: cm.parent_id,
    author_id: cm.author_id,
    author_name: cm.author_name,
    body: cm.body,
    body_pt: cm.deleted_at ? null : portableOrNull(cm.body_pt),
    status: cm.status,
    like_count: cm.like_count,
    pinned: cm.pinned === 1,
    deleted: !!cm.deleted_at,
    created_at: cm.created_at,
  };
}

/** Strip email (and any other non-directory field) from a member row. */
export function publicMember<T extends Record<string, unknown>>(m: T) {
  const { email: _email, ...rest } = m as Record<string, unknown>;
  return rest;
}

/** Catalog shape: title/description/gate/allowed for every published
 *  course (Henry: gated catalog search allowed); lesson content is
 *  gated separately in publicLesson/get_lesson. */
export function publicCourse(course: CourseRow, c: Caller) {
  const gate = resolveGate([course], gateActor(c, c.gate.overrides.has(`course:${course.id}`)));
  return {
    id: course.id,
    title: course.title,
    description: course.description,
    description_pt: portableOrNull(course.description_pt),
    cover_url: course.cover_url,
    gate_tier: course.gate_tier ?? "member",
    gate: gate.gate,
    allowed: gate.allowed,
    deny_reason: gate.denyReason,
    status: course.status,
    lesson_count: course.lesson_count,
    done_count: course.done_count,
    pct: course.lesson_count
      ? Math.round((course.done_count / course.lesson_count) * 100)
      : 0,
  };
}

/** Lesson list row: video_url only when the lesson gate allows it. */
export function publicLesson(
  course: CourseRow,
  module: ModuleRow | undefined,
  lesson: LessonRow,
  c: Caller,
) {
  const gate = resolveGate(
    [course, module ?? {}, lesson],
    gateActor(
      c,
      c.gate.overrides.has(`course:${course.id}`) ||
        c.gate.overrides.has(`lesson:${lesson.id}`),
    ),
  );
  return {
    id: lesson.id,
    course_id: lesson.course_id,
    module_id: lesson.module_id,
    title: lesson.title,
    done: lesson.done === 1,
    gate: gate.gate,
    allowed: gate.allowed,
    deny_reason: gate.denyReason,
    ...(gate.allowed && lesson.video_url ? { video_url: lesson.video_url } : {}),
  };
}

/** Event row: join_url only for staff, override holders, or members whose
 *  tier passes the event gate. Everyone else gets the row without it. */
/** Pure event filter: join_url survives only when allowed. */
export function filterEvent(e: EventRow, allowed: boolean) {
  const { join_url, description_pt, ...rest } = e;
  return { ...rest, description_pt: portableOrNull(description_pt), allowed,
    ...(allowed && join_url ? { join_url } : {}) };
}

export async function publicEvent(e: EventRow, c: Caller) {
  const gate = gateForResource(e);
  const allowed = resolveGate(
    [{ gate_tier: gate.tier, gate_level: gate.level, gate_mode: "custom" }],
    gateActor(c, c.gate.overrides.has(`event:${e.id}`))).allowed;
  return filterEvent(e, allowed);
}

/** Post gate for MCP reads: author/staff/override or unified gate. */
export function postAllowed(p: PostRow, c: Caller): boolean {
  if (c.staff || p.author_id === c.userId) return true;
  const gate = postGate(p);
  return resolveGate(
    [{ gate_tier: gate.tier, gate_level: gate.level, gate_mode: "custom" }],
    gateActor(c, c.gate.overrides.has(`post:${p.id}`))).allowed;
}

/** Batch variant: resolve tier/overrides once for a whole event list. */
export async function publicEvents(events: EventRow[], c: Caller) {
  return events.map((e) => {
    const gate = gateForResource(e);
    const allowed = resolveGate(
      [{ gate_tier: gate.tier, gate_level: gate.level, gate_mode: "custom" }],
      gateActor(c, c.gate.overrides.has(`event:${e.id}`))).allowed;
    return filterEvent(e, allowed);
  });
}

