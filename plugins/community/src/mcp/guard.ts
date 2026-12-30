// MCP guard: caller gates + sensitive-field filtering for the
// personal-token door. Identity comes only from the token.
// No auto-join: calling a read tool never creates a membership.
import { ADMIN_ROLE, COMMUNITY_ID, COMMUNITY_PATH, COMMUNITY_SLUG } from "../constants";
import { canRoleNumber, isOwnerPerson, type Capability } from "../capability";
import {
  canReadInside, canReadPublic, gateForResource, isPaidTier, postGate, resolveEffectiveGate, resolveGate, safeErrorMessage,
  type Community, type CourseRow, type EventRow, type GateActor,
  type LessonRow, type ModuleRow, type PostRow, type CommentRow,
} from "../rules";
import { currentOwnerId, getCommunityBySlug, getDb, membershipStatus } from "../store";
import type { D1DatabaseLike } from "../schema";
import { parsePortableText, type PortableText } from "../portable";
import { gateContext, type GateContext } from "../tiers";
import { MEDIA_PATH_RE, kindFromSrc, parseEmbedInput } from "../media/registry";
import { sha256 } from "../../../../src/lib/format";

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

/** Lesson video: a recognized VIDEO provider link or whole
 *  iframe embed code (Slides/Canva presentation embeds belong
 *  in the lesson body), or a video file uploaded to this
 *  community. Nothing else; canonicalized at the classroom
 *  door, raw HTML never stored. */
export function isLessonVideoUrl(value: string): boolean {
  const src = value.trim();
  return src === "" || parseEmbedInput(src, "lesson-header").ok
    || (MEDIA_PATH_RE.test(src) && kindFromSrc(src) === "video");
}

export interface Caller {
  /** Person id = membership.user_id, the domain key. */
  userId: string;
  personId: string;
  /** Membership role number; owner carries ADMIN_ROLE. */
  role: number;
  staff: boolean;
  /** Assigned moderator categories ('' = global), [] when none. */
  moderatorCategories?: string[];
  door?: "community-oauth" | "community-token";
  community: Community;
  /** Membership status row: active | banned | left | removed | null. */
  status: string | null;
  activeMember: boolean;
  gate: GateContext;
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
    fail("FORBIDDEN", `Sign in required: ${COMMUNITY_PATH}/sign-in`);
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

/** Staff gate for write tools. Staff+ set = gate.view row,
 *  owner identity included. */
export function assertStaffCaller(c: Caller): void {
  if (!callerCan(c, "gate.view"))
    fail("FORBIDDEN", "Staff only.");
}

/** Generic capability gate (Fase 4): the ONE door every MCP
 *  handler asks "may this caller do X" through — the capability
 *  table decides, owner identity included (community row first,
 *  DB re-check so a stale caller community never locks the owner
 *  out; a DB failure answers with the table alone, never an
 *  internal error in place of an honest refusal). */
export async function assertCapabilityCaller(
  c: Caller, capability: Capability, message: string,
  db?: D1DatabaseLike,
): Promise<void> {
  if (callerCan(c, capability)) return;
  const ownerId = await currentOwnerId(db).catch(() => null);
  if (!canRoleNumber(c.role, capability, {
    isOwner: isOwnerPerson(c.personId, ownerId),
    moderatorCategories: c.moderatorCategories,
  }))
    fail("FORBIDDEN", message);
}

/** Classroom manager gate: the classroom.manage capability row
 *  (owner/admin/editor), same row Manage reads; generic staff are
 *  refused here even though they keep other staff tools. */
export async function assertClassroomManagerCaller(
  c: Caller, db?: D1DatabaseLike,
): Promise<void> {
  return assertCapabilityCaller(
    c, "classroom.manage", "Classroom managers only.", db);
}

/** Manage-door adapter (Fase 4): MCP admin reads/writes ride the
 *  SAME handleManageRoute door the human panel uses, so gate
 *  authority, validation, and audit live in one owner. Refusals
 *  map to honest MCP codes preserving the domain message:
 *  ManageRouteError 403/401 -> FORBIDDEN, 404 -> NOT_FOUND,
 *  400 -> INVALID_INPUT; plain domain errors classify by their
 *  message (authority -> FORBIDDEN, missing row -> NOT_FOUND,
 *  the rest INVALID_INPUT). Zod issue arrays never leak. */
export async function manageDoor(
  c: Caller, route: string, body: Record<string, unknown>,
): Promise<any> {
  const { handleManageRoute } = await import("../manage-routes");
  try {
    return await handleManageRoute(route, body,
      { id: c.userId, role: c.role });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    const status = (e as { status?: unknown })?.status;
    const clean = message && !message.startsWith("[")
      ? message : "Please check your input and try again.";
    if (status === 403 || status === 401) fail("FORBIDDEN", clean);
    if (status === 404) fail("NOT_FOUND", clean);
    if (typeof status === "number") fail("INVALID_INPUT", clean);
    if (/^(Only|Team|Moderators|Editors)\b/.test(message)
      || /cannot review your own/i.test(message))
      fail("FORBIDDEN", clean);
    if (/not found/i.test(message)) fail("NOT_FOUND", clean);
    fail("INVALID_INPUT", clean);
  }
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

export const isPaidGateTier = isPaidTier;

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

// ---------- Token-scope defense ----------
// Community MCP OAuth scopes are mcp:read|mcp:write (Cloudflare
// Workers OAuth Provider is the only token issuer). A read-scoped
// grant can never write, even for the owner. Handler capability
// checks decide member vs staff vs owner from live D1 role.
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

/** Require mcp:write when scopes are exposed. */
export function assertWriteScope(ctx: any, _level: "member" | "staff" | "owner"): void {
  const scopes = tokenScopesFromCtx(ctx);
  if (!scopes) return;
  if (scopes.includes("mcp:write")) return;
  fail("FORBIDDEN",
    "This connection is read-only; reconnect and approve mcp:write scope to make changes.");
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
export function publicCourse(
  course: CourseRow & { has_preview?: number; topics?: unknown },
  c: Caller,
) {
  const gate = resolveGate([course], gateActor(c, c.gate.overrides.has(`course:${course.id}`)));
  return {
    id: course.id,
    title: course.title,
    description: course.description,
    description_pt: portableOrNull(course.description_pt),
    cover_url: course.cover_url,
    outcome: course.outcome ?? "",
    prerequisite_course_id: course.prerequisite_course_id ?? null,
    bloom: course.bloom ?? null,
    topics: course.topics ?? [],
    has_preview: course.has_preview === 1,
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
    bloom: lesson.bloom ?? null,
    done: lesson.done,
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

