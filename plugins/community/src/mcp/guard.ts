// MCP guard: the one place caller identity, membership gates, and
// sensitive-field filtering for MCP tools live. Identity comes only from
// ctx.user (resolved by the EmDash host); never from tool input.
// No auto-join: calling a read tool never creates a membership.
import { ADMIN_ROLE, COMMUNITY_ID, COMMUNITY_PATH, COMMUNITY_SLUG } from "../constants";
import { canRoleNumber, isOwnerPerson, type Capability } from "../capability";
import {
  canReadInside, canReadPublic, gateForResource, postGate, resolveEffectiveGate, resolveGate, safeErrorMessage,
  type Community, type CourseRow, type EventRow, type GateActor,
  type LessonRow, type ModuleRow, type PostRow, type CommentRow,
} from "../rules";
import { currentOwnerId, getCommunityBySlug, getDb, membershipStatus } from "../store";
import { personIdForEmDash, provisionExistingEmDashLinks } from "../identity";
import type { D1DatabaseLike } from "../schema";
import { parsePortableText, type PortableText } from "../portable";
import { gateContext, type GateContext } from "../tiers";
import { MEDIA_PATH_RE, kindFromSrc, recognizeEmbed } from "../media/registry";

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

// ---------- Media URL validation (Media R4) ----------
// One registry for web + MCP: hotlinks never enter through a tool.
// Empty string stays valid everywhere it was (clearing a field);
// already-stored values are never rewritten by validation.

/** Cover/banner/post image: only an image uploaded to this
 *  community (its /api/community/media/... path). */
export function isOwnMediaImageUrl(value: string): boolean {
  const src = value.trim();
  return src === "" || (MEDIA_PATH_RE.test(src) && kindFromSrc(src) === "image");
}

/** Lesson video: a recognized YouTube/Vimeo/Loom embed link, or a
 *  video file uploaded to this community. Nothing else. */
export function isLessonVideoUrl(value: string): boolean {
  const src = value.trim();
  return src === "" || recognizeEmbed(src) !== null
    || (MEDIA_PATH_RE.test(src) && kindFromSrc(src) === "video");
}

export interface Caller {
  /** Canonical person_id. Kept as `userId` for every existing domain
   *  touch (membership, gate, confirmations, author checks): the
   *  domain keys on person_id, and existing people have
   *  person_id = EmDash id, so values are unchanged for them. */
  userId: string;
  personId: string;
  /** The EmDash door id the host authenticated (ctx.user.id). */
  emdashUserId: string;
  /** Effective numeric role for legacy domain checks: host role on
   *  the EmDash door, trusted-link live role (else Subscriber) on
   *  the community-token door; the explicit owner person always
   *  carries ADMIN_ROLE here because capability "owner" outranks
   *  every numeric row and domain checks (pin, post) read the
   *  number. Capability answers still come from capability.ts. */
  role: number;
  staff: boolean;
  /** Assigned moderator categories ('' = global), [] when none. */
  moderatorCategories?: string[];
  /** Which MCP door authenticated this caller. */
  door?: "emdash" | "community-token";
  community: Community;
  /** Membership status row: active | banned | left | removed | null. */
  status: string | null;
  activeMember: boolean;
  gate: GateContext;
}

/** Identity half of resolveCaller, split out so tests can drive it
 *  against a fixture database (person != emdash != ba). Maps the
 *  EmDash door id to person_id through community_identity_links,
 *  provisioning existing memberships/owner on first call (this is
 *  what maps any existing staff account). An unlinked STAFF caller with
 *  no membership fails closed with a named error — never a silent
 *  fallback identity (audit §0.3). An unlinked member keeps the
 *  legacy person_id = EmDash id. */
export async function resolveCallerIdentity(input: {
  emdashUserId: string;
  role: number;
  community: Community;
  db: D1DatabaseLike;
  membershipStatusFn?: typeof membershipStatus;
  gateContextFn?: typeof gateContext;
}): Promise<Caller> {
  const { emdashUserId, role, community, db } = input;
  let personId = await personIdForEmDash(emdashUserId, db);
  if (!personId) {
    await provisionExistingEmDashLinks(db);
    personId = await personIdForEmDash(emdashUserId, db);
  }
  if (!personId) {
    // Staff+ set = gate.view row (owner/admin/editor/staff).
    if (canRoleNumber(role, "gate.view"))
      fail("IDENTITY_NOT_LINKED",
        "This staff account has no linked community identity. " +
        "Ask the community owner to link it before using MCP tools.");
    personId = emdashUserId;
  }
  const [status, gate, moderatorCategories] = await Promise.all([
    (input.membershipStatusFn ?? membershipStatus)(community.id, personId!, db),
    (input.gateContextFn ?? gateContext)(personId!),
    moderatorCategoriesFor(personId!, db),
  ]);
  const owner = isOwnerPerson(personId, community.owner_user_id);
  const staff = canRoleNumber(role, "gate.view", { isOwner: owner });
  return {
    userId: personId!,
    personId: personId!,
    emdashUserId,
    role: owner ? Math.max(role, ADMIN_ROLE) : role,
    staff,
    moderatorCategories,
    door: "emdash",
    community,
    status,
    activeMember: status === "active" || staff,
    gate,
  };
}

/** Assigned moderator categories for a person ('' = global).
 *  Missing table (parallel/test database) = no assignments. */
export async function moderatorCategoriesFor(
  personId: string, db: D1DatabaseLike,
): Promise<string[]> {
  try {
    const rows = await db.prepare(
      `SELECT category_id FROM community_moderators
        WHERE community_id = ? AND user_id = ?`,
    ).bind(COMMUNITY_ID, personId).all<{ category_id: string }>();
    return (rows.results ?? []).map((r) => r.category_id);
  } catch { return []; }
}

/** Resolve the caller from ctx.user only. Host role is the authority
 *  truth; no mirror raises it (a downgraded host role must
 *  lose staff/admin immediately).
 *  Identity comes only from the host; never from tool input. */
export async function resolveCaller(ctx: any): Promise<Caller> {
  const user = ctx?.user;
  if (!user?.id) fail("UNAUTHENTICATED", `Sign in required: ${COMMUNITY_PATH}/sign-in`);
  const community = await getCommunityBySlug(COMMUNITY_SLUG);
  if (!community) fail("NOT_FOUND", "Community not found.");
  return resolveCallerIdentity({
    emdashUserId: String(user.id),
    role: Number(user.role ?? 0) || 0,
    community: community!,
    db: await getDb(),
  });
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
    fail("FORBIDDEN", c.status === "banned"
      ? "Your membership is suspended. Contact the admin if you think this is a mistake."
      : c.status === "left"
        ? `Rejoin the community to read this: ${COMMUNITY_PATH}/join`
        : `Join the community to read this: ${COMMUNITY_PATH}/join`);
}

/** Active-member gate for member-only reads (notifications, quests...). */
export function assertActiveMemberCaller(c: Caller): void {
  if (!c.activeMember)
    fail("FORBIDDEN", "Your membership is not active.");
}

/** Capability answer for a caller, from the ONE table. Owner is the
 *  explicit community owner identity; moderator categories are passed
 *  by callers that loaded them (actorContext). */
export function callerCan(
  c: Caller, capability: Capability, moderatorCategories?: string[],
): boolean {
  return canRoleNumber(c.role, capability, {
    isOwner: isOwnerPerson(c.personId, c.community?.owner_user_id),
    moderatorCategories: moderatorCategories ?? c.moderatorCategories,
  });
}

/** Staff gate for Stage 2 write tools. This handler check is the
 *  authority (Stage 5 host route floor is content:read; the numeric
 *  host role cannot express moderator/owner identity).
 *  Staff+ set = gate.view row, owner identity included. */
export function assertStaffCaller(c: Caller): void {
  if (!callerCan(c, "gate.view"))
    fail("FORBIDDEN", "Staff only.");
}

/** Classroom manager gate: the classroom.manage capability row
 *  (owner/admin/editor), same row Manage reads; generic staff are
 *  refused here even though they keep other staff tools. */
export async function assertClassroomManagerCaller(
  c: Caller, db?: D1DatabaseLike,
): Promise<void> {
  if (canRoleNumber(c.role, "classroom.manage")) return;
  const ownerId = await currentOwnerId(db);
  if (!canRoleNumber(c.role, "classroom.manage", {
    isOwner: isOwnerPerson(c.personId, ownerId),
  }))
    fail("FORBIDDEN",
      "Classroom managers only.");
}

/** Owner truth: the explicit community owner identity only
 *  (community.owner_user_id via currentOwnerId, no fallback), compared
 *  as person_id. No role requirement and role alone is never enough —
 *  the same owner definition Manage/payment read (Kontrak D). */
export async function isOwnerCaller(c: Caller, db?: D1DatabaseLike): Promise<boolean> {
  const ownerId = await currentOwnerId(db);
  return isOwnerPerson(c.personId, ownerId);
}

/** Owner gate for Stage 3 sensitive tools. */
export async function assertOwnerCaller(c: Caller): Promise<string> {
  if (!(await isOwnerCaller(c)))
    fail("FORBIDDEN", "Only the community owner can do this.");
  return c.userId;
}

// ---------- Classroom authority classes (P0-C) ----------
// Classroom managers (Editor >=40, or owner) manage classroom content. Deciding paid access is a
// business decision: a premium/vip audience OR a level gate, whether
// it is the current gate being removed or the new gate being set,
// is owner-class. Kontrak H §3d: the owner runs it directly, staff
// are rejected (agent in the person's role; no approval queue).
// Confirm-token below is only the destructive-owner brake.
export interface GateLike {
  gate_tier?: string | null;
  gate_level?: number | null;
  gate_mode?: string | null;
}

export const isPaidGateTier = (tier: string | null | undefined): boolean =>
  tier === "premium" || tier === "vip";

/** Paid/level gate = owner-class (name kept for callers/tests). Inherit carries no gate of
 *  its own (tier null, level 0), so it never triggers this alone;
 *  callers pass the EFFECTIVE current gate when a change would
 *  remove or bypass an existing paid gate. */
export function gateNeedsOwnerConfirm(gate: GateLike): boolean {
  return isPaidGateTier(gate.gate_tier) || (gate.gate_level ?? 0) > 0;
}

/** Setting a NEW gate: explicit free is owner-class too (gate.free,
 *  Henry 2026-12-18 §9.1) — opening content to the public is a
 *  business decision. An EXISTING free gate alone does not make
 *  publish/delete owner-class; only the set-to-free decision does. */
export function gateSetNeedsOwnerConfirm(gate: GateLike): boolean {
  return gateNeedsOwnerConfirm(gate) || gate.gate_tier === "free";
}

// ---------- Two-step confirmation store (one system) ----------
// Shared by Stage 3 sensitive actions (owner) and destructive
// classroom deletes (owner): single-use token, stored hashed in
// community_mcp_confirmations (schema v30), 10-minute expiry, bound
// to actor + action + payload hash. Nothing executes at preview.
export const CONFIRM_TTL_MS = 10 * 60 * 1000;

/** Stable JSON (sorted keys) so the payload hash is order-proof. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

const sha256 = async (text: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

export const payloadHash = (action: string, payload: unknown) =>
  sha256(canonicalJson({ action, payload }));

export interface ConfirmationRow {
  id: string; actor_id: string; action: string; payload_json: string;
  payload_hash: string; summary: string; expires_at: string;
  used_at: string | null;
}

/** Issue a confirm token for an already-validated payload. */
export async function issueConfirmation(
  actorId: string, action: string, payload: unknown, summary: string,
): Promise<{ confirm_token: string; expires_at: string }> {
  const token = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CONFIRM_TTL_MS).toISOString();
  const db = await getDb();
  await db.prepare(
    `INSERT INTO community_mcp_confirmations
       (id, community_id, actor_id, action, payload_json, payload_hash,
        summary, token_hash, expires_at, used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).bind(crypto.randomUUID(), COMMUNITY_ID, actorId, action,
    JSON.stringify(payload), await payloadHash(action, payload), summary,
    await sha256(token), expiresAt, now.toISOString()).run();
  return { confirm_token: token, expires_at: expiresAt };
}

export async function findConfirmation(
  token: string,
): Promise<ConfirmationRow | null> {
  const db = await getDb();
  const row = await db.prepare(
    `SELECT id, actor_id, action, payload_json, payload_hash, summary,
            expires_at, used_at
       FROM community_mcp_confirmations
      WHERE community_id = ? AND token_hash = ?`,
  ).bind(COMMUNITY_ID, await sha256(token)).first<ConfirmationRow>();
  return row ?? null;
}

/** Atomic single-use claim: only the request that flips used_at
 *  executes, even under concurrent confirms. */
export async function claimConfirmation(
  id: string, actorId: string,
): Promise<boolean> {
  const db = await getDb();
  const now = new Date().toISOString();
  const claim = await db.prepare(
    `UPDATE community_mcp_confirmations SET used_at = ?
      WHERE id = ? AND community_id = ? AND actor_id = ?
        AND used_at IS NULL AND expires_at > ?`,
  ).bind(now, id, COMMUNITY_ID, actorId, now).run() as
    { meta?: { changes?: number } };
  return !!claim.meta?.changes;
}

/** Claim a classroom confirm token: the second call must repeat the
 *  identical payload (minus confirm_token) from the preview call.
 *  A failed execution after this still consumes the token. */
export async function claimClassroomConfirmation(
  c: Caller, token: string, action: string, payload: unknown,
): Promise<{ summary: string }> {
  const row = await findConfirmation(token);
  if (!row) fail("NOT_FOUND", "Confirmation token not found.");
  if (row!.actor_id !== c.userId)
    fail("FORBIDDEN", "This confirmation belongs to another actor.");
  if (row!.action !== action)
    fail("INVALID_INPUT", "This confirmation is for a different action. Preview again.");
  if (row!.used_at)
    fail("CONFLICT", "This confirmation was already used. Preview again.");
  if (row!.expires_at <= new Date().toISOString())
    fail("CONFLICT", "This confirmation expired. Preview again.");
  if ((await payloadHash(action, payload)) !== row!.payload_hash)
    fail("CONFLICT",
      "Confirmation payload mismatch: repeat the identical fields from the preview call, plus confirm_token.");
  if (!(await claimConfirmation(row!.id, c.userId)))
    fail("CONFLICT", "This confirmation was already used or expired. Preview again.");
  return { summary: row!.summary };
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
// exposed this is a no-op so the owner flow keeps working. Handler
// capability checks are the enforced authority (Stage 5 lowered
// the host route floor to content:read).
// Kontrak H §3d, stated plainly: host read-only scope is NOT
// enforced today; compensation is the connected person's own role
// (never an owner default) until the host exposes token scopes.
// Stage 5: the community-token door DOES expose scopes
// (community:read/write) and this check enforces them there; a
// read-scoped personal token cannot write even for the owner.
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

/** Require a write-capable token scope when scopes are exposed.
 *  Community personal tokens carry community:read / community:write
 *  (Stage 5 door): community:write satisfies every level because
 *  the handler capability check — not the token scope — decides
 *  member vs staff vs owner; a read token can never write.
 *  Host tokens: member/staff writes need content:write,
 *  owner-sensitive writes an admin-class scope. "admin" both. */
export function assertWriteScope(ctx: any, level: "member" | "staff" | "owner"): void {
  const scopes = tokenScopesFromCtx(ctx);
  if (!scopes) return; // not exposed by host: see gap note above
  if (scopes.includes("community:write")) return;
  // Only scopes a host token can actually hold (VALID_SCOPES):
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
  const allowed = resolveEffectiveGate(gateForResource(e),
    gateActor(c, c.gate.overrides.has(`event:${e.id}`))).allowed;
  return filterEvent(e, allowed);
}

/** Post gate for MCP reads: author/staff/override or unified gate. */
export function postAllowed(p: PostRow, c: Caller): boolean {
  if (c.staff || p.author_id === c.userId) return true;
  return resolveEffectiveGate(postGate(p),
    gateActor(c, c.gate.overrides.has(`post:${p.id}`))).allowed;
}

/** Batch variant: resolve tier/overrides once for a whole event list. */
export async function publicEvents(events: EventRow[], c: Caller) {
  return events.map((e) => {
    const allowed = resolveEffectiveGate(gateForResource(e),
      gateActor(c, c.gate.overrides.has(`event:${e.id}`))).allowed;
    return filterEvent(e, allowed);
  });
}

