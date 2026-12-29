// MCP write tools, Stage 1 (member, acts as self) + Stage 2 (staff).
// Thin handlers over the same domain functions the web UI calls, so
// gates, quotas, moderation verdicts, sanctions, and rate limits are
// identical on both surfaces. Identity comes only from ctx.user via
// resolveCaller (guard.ts); no tool accepts an actor user_id. Plain
// body text is converted to Portable Text inside the domain layer
// (normalizeRichBody); body_pt may be supplied instead/as well.
// Every write is audit-logged as mcp.<tool> with detail via=mcp.
import { can, canRoleNumber, capabilityActorFromLegacy, isOwnerPerson } from "../capability";
import {
  bulkCourses, createCourse, createLesson, createModule, deleteCourse,
  deleteLesson, deleteModule, duplicateCourse, duplicateLesson, gateSetDetail,
  getCourseAdmin, getLessonBody, getLessonWithCourse, listLessons,
  listLessonsAdmin, listModules, moveBefore, moveLessonModule,
  normalizeLessonBody, orderedLessons, renameModule, setGate,
  toggleProgress, updateCourse, updateLesson,
} from "../classroom";
import { normalizeRichBody } from "../portable";
import { effectiveGate, normalizeGateInput } from "../rules";
import { updatePrefs } from "../email";
import { setRsvp } from "../events";
import {
  createComment, createPost, deleteComment, deletePost, editComment,
  editPost, listCategories, moderate, setPinned, setPinnedComment,
  toggleLike,
} from "../feed";
import { submitQuest, withdrawQuest } from "../gamification";
import { COMMUNITY_PATH } from "../constants";
import { getInvite } from "../invites";
import { currentOwnerId, logAdmin } from "../store";
import {
  assertActiveMemberCaller, assertCapabilityCaller,
  assertClassroomManagerCaller,
  assertStaffCaller, assertWriteScope,
  claimClassroomConfirmation, fail, gateNeedsOwnerConfirm,
  gateSetNeedsOwnerConfirm, manageDoor,
  isOwnerCaller, issueConfirmation, type Caller,
} from "./guard";
import { adminCourse, adminEvent, adminQuest } from "./member-read";
import type { Capability } from "../capability";
import { checkRateLimit, getEnv, type RateLimitKind } from "../ratelimit";

/** One audit entry per MCP write, member tools included. */
export async function auditMcp(
  c: Caller, tool: string, target: string, reason = "", detail = "via=mcp",
): Promise<void> {
  await logAdmin(c.userId, `mcp.${tool}`, target, detail, reason);
}

const reasonOf = (input: any) => String(input?.reason ?? "");

/** Access-gate authority mirrors the Manage routes: staff create
 *  content, but deciding who may access it (paid tier / level gate /
 *  read-only category / explicit free-public gate, gate.free) is an
 *  owner decision (Henry 2026-12-18 §9.1). Omitting gate_tier keeps
 *  the domain default and is not a gate decision. Kontrak H §3d:
 *  the agent acts as the person who connected it, inside that
 *  person's role; outside the role it is REJECTED, never queued
 *  for owner approval (the approval system is deleted). */
async function assertGateAuthority(c: Caller, input: any): Promise<void> {
  const gate = input as {
    gate_tier?: string; gate_level?: number; gate_read_only?: boolean;
  };
  const explicitFree = gate.gate_tier === "free";
  const tierGate = gate.gate_tier && gate.gate_tier !== "free" && gate.gate_tier !== "member" && gate.gate_tier !== "standard";
  if (!tierGate && !explicitFree && !(gate.gate_level ?? 0) && !gate.gate_read_only)
    return;
  const ownerId = await currentOwnerId();
  if (canRoleNumber(c.role, explicitFree ? "gate.free" : "business.decide", {
    isOwner: isOwnerPerson(c.userId, ownerId),
  })) return;
  fail("FORBIDDEN",
    "Only the community owner can set access gates. Your agent acts in your role and this is outside it, so it is rejected, not queued. Omit the gate to use the default, or ask the owner to run it with their own MCP connection.");
}

/** Owner-class (non-destructive) step: owner proceeds directly,
 *  staff are rejected. No approval queue, no confirm token for
 *  non-destructive actions (Kontrak H §3d). */
async function assertOwnerClass(c: Caller, what: string): Promise<void> {
  if (await isOwnerCaller(c)) return;
  fail("FORBIDDEN",
    `Only the community owner can ${what}. Your agent acts in your role and this is outside it, so it is rejected, not queued. Ask the owner to run it with their own MCP connection.`);
}

// Same burst brake as the web API (feed.ts route): write 30/min,
// like 60/min, per account. MCP has no client IP, so the account
// bucket is the one that applies; daily quota/slowmode still run in
// the domain layer. Without this an agent could burst unbounded.
export async function rateGate(c: Caller, kind: RateLimitKind = "write"): Promise<void> {
  const rl = await checkRateLimit(await getEnv(), kind, `user:${c.userId}`);
  if (!rl.success)
    fail("RATE_LIMITED", "Too many requests. Please wait a moment and try again.");
}

async function memberGate(c: Caller, ctx: any, kind: RateLimitKind = "write"): Promise<void> {
  assertWriteScope(ctx, "member");
  assertActiveMemberCaller(c);
  await rateGate(c, kind);
}

async function staffGate(c: Caller, ctx: any): Promise<void> {
  assertStaffCaller(c);
  assertWriteScope(ctx, "staff");
  await rateGate(c);
}

/** Classroom writes: Editor (40)+ / owner (classroom.manage), same
 *  capability as Manage; generic staff keep the other staff tools. */
async function classroomGate(c: Caller, ctx: any): Promise<void> {
  await assertClassroomManagerCaller(c);
  assertWriteScope(ctx, "staff");
  await rateGate(c);
}

/** Capability writes (Fase 4): one gate shape for event/quest
 *  tools — capability row decides (human parity), write scope,
 *  same rate brake as every MCP write. */
async function capabilityGate(
  c: Caller, ctx: any, capability: Capability, message: string,
): Promise<void> {
  await assertCapabilityCaller(c, capability, message);
  assertWriteScope(ctx, "staff");
  await rateGate(c);
}

/** Category writes go through the SAME Manage categories door the
 *  human panel uses (one owner, one door): gate authority, slug
 *  clash rules, and the shared-cache purge all live there, so MCP
 *  can never drift from Manage or leave a stale feed nav behind.
 *  Refusal mapping is the shared manageDoor adapter (guard.ts). */
async function manageCategory(
  c: Caller, body: Record<string, unknown>,
): Promise<any> {
  return manageDoor(c, "categories", body);
}

/** One event/quest admin row through its Manage door, or an
 *  honest NOT_FOUND — resolve before any confirm preview or
 *  merge, so a missing target never issues a token. */
async function requireEventAdmin(c: Caller, eventId: string): Promise<any> {
  const event = await manageDoor(c, "events",
    { action: "get", id: eventId });
  if (!event) fail("NOT_FOUND", "Event not found.");
  return event;
}

async function requireQuestAdmin(c: Caller, questId: string): Promise<any> {
  const quest = await manageDoor(c, "quests",
    { action: "get", id: questId });
  if (!quest) fail("NOT_FOUND", "Quest not found.");
  return quest;
}

/** Merge-before-update description (update_course logic): new PT
 *  wins with its plain projection, new plain converts server-side,
 *  omitted keeps the stored pair untouched. */
function mergedDescription(input: any, existing: any) {
  return {
    description: input.description_pt !== undefined
      ? (input.description ?? "")
      : (input.description ?? existing.description),
    description_pt: input.description_pt !== undefined
      ? input.description_pt
      : (input.description !== undefined
        ? undefined : (existing.description_pt ?? undefined)),
  };
}

const CATEGORY_KINDS = ["feed", "course", "quest"] as const;

/** One category by id across every kind, read through the Manage
 *  list door; null when no kind holds it. */
async function findCategory(c: Caller, categoryId: string): Promise<any | null> {
  for (const kind of CATEGORY_KINDS) {
    const categories = await manageCategory(c, { action: "list", kind });
    const found = (categories as any[]).find((cat) => cat.id === categoryId);
    if (found) return found;
  }
  return null;
}

/** Course taxonomy references resolve BEFORE the domain write, so a
 *  bad prerequisite/topic id fails with NOT_FOUND and zero partial
 *  write (the domain checks topics after the course row lands).
 *  The domain still owns the rules; this only pre-resolves ids
 *  through the same doors (course admin read, Manage topic list). */
async function assertCourseTaxonomy(
  c: Caller, input: any, selfCourseId?: string,
): Promise<void> {
  if (input.prerequisite_course_id) {
    if (input.prerequisite_course_id === selfCourseId)
      fail("INVALID_INPUT", "A course cannot be its own prerequisite.");
    await requireCourse(input.prerequisite_course_id);
  }
  const topicIds: string[] = input.category_ids ?? [];
  if (topicIds.length) {
    const topics = await manageCategory(c,
      { action: "list", kind: "course" }) as any[];
    const known = new Set(topics.map((t) => t.id));
    const missing = topicIds.find((id) => !known.has(id));
    if (missing) fail("NOT_FOUND", `Topic not found: ${missing}`);
  }
}

// ---------- Stage 1: member writes (permission content:read) ----------

export const memberWriteHandlers = {
  async create_post(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    // No email_members here: broadcasting to members is the separate
    // broadcast action, never a side effect of a member post.
    const out = await createPost(
      { id: c.userId, role: c.role },
      { title: input.title, body: input.body ?? "", body_pt: input.body_pt,
        category_slug: input.category_slug, image_url: input.image_url ?? "" },
    );
    await auditMcp(c, "create_post", `post:${out.id}`, reasonOf(input));
    return { ok: true, ...out };
  },

  async create_comment(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const out = await createComment(
      { id: c.userId, role: c.role },
      { post_id: input.post_id, parent_id: input.parent_id,
        body: input.body ?? "", body_pt: input.body_pt },
    );
    await auditMcp(c, "create_comment", `comment:${out.id}`, reasonOf(input));
    return { ok: true, ...out, post_id: input.post_id };
  },

  async toggle_like(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx, "like");
    const out = await toggleLike(
      { id: c.userId, role: c.role }, input.target_type, input.target_id);
    await auditMcp(c, "toggle_like",
      `${input.target_type}:${input.target_id}`, reasonOf(input));
    return { ok: true, target_type: input.target_type,
      target_id: input.target_id, ...out };
  },

  async rsvp_event(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const out = await setRsvp(c.userId, c.role, input.event_id, input.status);
    await auditMcp(c, "rsvp_event", `event:${input.event_id}`, reasonOf(input));
    return { ok: true, event_id: input.event_id, ...out };
  },

  async submit_quest(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const out = await submitQuest(
      { id: c.userId, role: c.role }, input.quest_id,
      input.body ?? "", input.link_url ?? "", input.body_pt);
    await auditMcp(c, "submit_quest", `quest:${input.quest_id}`, reasonOf(input));
    return { ok: true, quest_id: input.quest_id, ...out };
  },

  async withdraw_quest_submission(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    // Domain door: one atomic delete guarded by owner + pending,
    // so another member's or an already-decided submission is
    // indistinguishable and never vanishes.
    try {
      await withdrawQuest({ id: c.userId, role: c.role },
        input.submission_id);
    } catch (e) {
      fail("CONFLICT", e instanceof Error
        ? e.message : "Only a pending submission can be withdrawn");
    }
    await auditMcp(c, "withdraw_quest_submission",
      `submission:${input.submission_id}`, reasonOf(input));
    return { ok: true, executed: true,
      submission_id: input.submission_id, withdrawn: true };
  },

  async mark_lesson_done(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const desired = input.done !== false;
    const found = await getLessonWithCourse(input.lesson_id);
    if (!found) fail("NOT_FOUND", "Lesson not found.");
    const lessons = await listLessons(found!.course.id, c.userId);
    const current = lessons.find((l) => l.id === input.lesson_id);
    const isDone = current?.done === true;
    // Idempotent: toggleProgress flips state, so only call it when the
    // current state differs from the desired one.
    const state = isDone === desired
      ? { done: isDone,
          done_count: lessons.filter((l) => l.done).length,
          lesson_count: lessons.length,
          pct: lessons.length
            ? Math.round((lessons.filter((l) => l.done).length / lessons.length) * 100)
            : 0 }
      : await toggleProgress({ id: c.userId, role: c.role }, input.lesson_id);
    await auditMcp(c, "mark_lesson_done", `lesson:${input.lesson_id}`, reasonOf(input));
    return { ok: true, lesson_id: input.lesson_id, course_id: found!.course.id, ...state };
  },


  // Fase 10 member parity: same domain doors as the web feed
  // actions (edit/delete own post+comment, report, pin comment,
  // mark notifications read, own bio/avatar, own agent revoke).
  async edit_post(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const out = await editPost(c.userId, {
      post_id: input.post_id, title: input.title,
      body: input.body ?? "", body_pt: input.body_pt,
      image_url: input.image_url,
    }, c.role);
    if (!out.ok)
      fail("FORBIDDEN", "Only the author can edit this post, or it no longer exists.");
    await auditMcp(c, "edit_post", `post:${input.post_id}`, reasonOf(input));
    return { ok: true, post_id: input.post_id, status: out.status };
  },

  async delete_post(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const ok = await deletePost(c.userId, c.role, input.post_id);
    if (!ok)
      fail("FORBIDDEN", "Only the author or staff can delete this post, or it no longer exists.");
    await auditMcp(c, "delete_post", `post:${input.post_id}`, reasonOf(input));
    return { ok: true, post_id: input.post_id, deleted: true };
  },

  async edit_comment(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const out = await editComment(c.userId, input.comment_id,
      input.body ?? "", c.role, input.body_pt);
    if (!out.ok)
      fail("FORBIDDEN", "Only the author can edit this comment, or it no longer exists.");
    await auditMcp(c, "edit_comment", `comment:${input.comment_id}`, reasonOf(input));
    return { ok: true, comment_id: input.comment_id,
      status: out.status, body: out.body, body_pt: out.body_pt };
  },

  async delete_comment(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const ok = await deleteComment(c.userId, c.role, input.comment_id);
    if (!ok)
      fail("FORBIDDEN", "Only the author or staff can delete this comment, or it no longer exists.");
    await auditMcp(c, "delete_comment", `comment:${input.comment_id}`, reasonOf(input));
    return { ok: true, comment_id: input.comment_id, deleted: true };
  },

  async report_content(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const { reportContent } = await import("../reports");
    let out;
    try {
      out = await reportContent({ id: c.userId, role: c.role },
        input.target_type, input.target_id, input.reason_code ?? "other");
    } catch (e) {
      fail("INVALID_INPUT", e instanceof Error ? e.message : "Report failed.");
    }
    await auditMcp(c, "report_content",
      `${input.target_type}:${input.target_id}`, reasonOf(input));
    return { ok: true, target_type: input.target_type,
      target_id: input.target_id, ...out };
  },

  async pin_comment(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const commentId = input.comment_id ?? null;
    const ok = await setPinnedComment({ id: c.userId, role: c.role },
      input.post_id, commentId, reasonOf(input));
    if (!ok)
      fail("FORBIDDEN", "Only the post author or staff can pin a comment here, or the post/comment no longer exists.");
    await auditMcp(c, "pin_comment", `post:${input.post_id}`, reasonOf(input));
    return { ok: true, post_id: input.post_id,
      pinned_comment_id: commentId };
  },

  async mark_notification_read(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const { markOneRead, unreadCount } = await import("../notifications");
    await markOneRead(c.userId, input.notification_id);
    await auditMcp(c, "mark_notification_read",
      `notification:${input.notification_id}`, reasonOf(input));
    return { ok: true, notification_id: input.notification_id,
      unread_count: await unreadCount(c.userId) };
  },

  async mark_notifications_read(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const { markAllRead } = await import("../notifications");
    await markAllRead(c.userId);
    await auditMcp(c, "mark_notifications_read",
      `member:${c.userId}`, reasonOf(input));
    return { ok: true, unread_count: 0 };
  },

  async update_my_profile(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const { getDb } = await import("../store");
    const { safeAvatarUrl } = await import("../rules");
    const db = await getDb();
    const row = await db.prepare(
      "SELECT display_name, bio, avatar_url FROM community_profiles WHERE user_id = ?",
    ).bind(c.userId).first<{ display_name: string; bio: string; avatar_url: string }>()
      .catch(() => null);
    const bio = input.bio !== undefined
      ? String(input.bio ?? "").trim() : (row?.bio ?? "");
    let avatar = row?.avatar_url ?? "";
    if (input.avatar_url !== undefined) {
      if (input.avatar_url === null || input.avatar_url === "") avatar = "";
      else {
        const raw = String(input.avatar_url).trim();
        // Own uploaded image, or a plain https photo (the same
        // safeAvatarUrl rule Google photos pass). Nothing else.
        avatar = raw.startsWith("/api/community/media/")
          ? raw : safeAvatarUrl(raw);
        if (!avatar)
          fail("INVALID_INPUT", "avatar_url must be an image uploaded to this community or a plain https URL, or null to clear.");
      }
    }
    await db.prepare(
      `INSERT INTO community_profiles (user_id, display_name, avatar_url, bio, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         avatar_url = excluded.avatar_url, bio = excluded.bio,
         updated_at = excluded.updated_at`,
    ).bind(c.userId, row?.display_name ?? "", avatar, bio,
      new Date().toISOString()).run();
    await auditMcp(c, "update_my_profile", `member:${c.userId}`, reasonOf(input));
    return { ok: true, bio, avatar_url: avatar };
  },

  async revoke_connected_agent(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const { revokeConnectedAgent } = await import("./authorize");
    const env = await getEnv() as never;
    const out = await revokeConnectedAgent(env, c.userId, input.agent_id);
    await auditMcp(c, "revoke_connected_agent",
      `agent:${input.agent_id}`, reasonOf(input));
    return { ok: true, ...out };
  },

  async update_email_preferences(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    // Recap + announcements only, built explicitly: no other key
    // can reach updatePrefs.
    const patch: {
      recap_enabled?: boolean; announcements?: boolean;
      recap_excluded_category_ids?: string[];
    } = {};
    if (typeof input.recap_enabled === "boolean")
      patch.recap_enabled = input.recap_enabled;
    if (typeof input.announcements === "boolean")
      patch.announcements = input.announcements;
    if (Array.isArray(input.recap_excluded_category_ids))
      patch.recap_excluded_category_ids = input.recap_excluded_category_ids;
    const preferences = await updatePrefs(c.userId, patch);
    await auditMcp(c, "update_email_preferences", `member:${c.userId}`, reasonOf(input));
    return { ok: true, preferences };
  },
};

export type MemberWriteTool = keyof typeof memberWriteHandlers;

/** Moderation writes gate (Fase 5, shared by moderate, bulk,
 *  signal dismiss): moderation.queue, not staff-only — assigned
 *  moderators act inside their category and the domain enforces
 *  the scope. Write-scope level "member": a moderator is a
 *  member-role person and can never hold a staff-class host
 *  scope; the capability check is the authority either way.
 *  Actor from the resolved caller, no second lookup. */
async function moderationGate(c: Caller, ctx: any) {
  assertWriteScope(ctx, "member");
  const actor = {
    userId: c.userId, role: c.role,
    isOwner: isOwnerPerson(c.personId, c.community?.owner_user_id),
    moderatorCategories: c.moderatorCategories ?? [],
  };
  if (!can(capabilityActorFromLegacy(actor), "moderation.queue"))
    fail("FORBIDDEN", "Moderators and staff only.");
  await rateGate(c);
  return actor;
}

/** Create one invite through the SAME Manage invites door as the
 *  human panel (Fase 7). The door answers with the default list,
 *  not the created row, so the created invite is identified by
 *  diffing the filtered list before/after through that same door
 *  (newest first: the new row is on page 1). Shared by the direct
 *  Standard tool and the owner-confirm paid sensitive action —
 *  one invite-creation path, never a second writer. */
export async function createInviteThroughManageDoor(
  c: Caller,
  input: { tier: string; email?: string; max_uses?: number;
    expires_days?: number; duration_days?: number | null;
    reason?: string },
): Promise<Record<string, unknown>> {
  const filter = { action: "list", status: "active",
    tier: input.tier, search: input.email, page: 1 };
  const before = await manageDoor(c, "invites", filter);
  const beforeIds = new Set(
    (before.invites ?? []).map((i: any) => i.id));
  await manageDoor(c, "invites", {
    action: input.email ? "email" : "create",
    tier: input.tier, email: input.email,
    max_uses: input.max_uses, expires_days: input.expires_days,
    duration_days: input.duration_days, reason: input.reason ?? "",
  });
  const after = await manageDoor(c, "invites", filter);
  const invite = (after.invites ?? [])
    .find((i: any) => !beforeIds.has(i.id)) ?? null;
  return {
    invite,
    join_path: invite
      ? `${COMMUNITY_PATH}/join?invite=${invite.code}` : null,
    invites: after.invites, total: after.total,
    page: after.page, pages: after.pages,
    page_size: after.page_size,
  };
}

// ---------- Stage 2: staff writes (capability gate.view) ----------

export const staffWriteHandlers = {
  async moderate(c: Caller, input: any, ctx: any) {
    const actor = await moderationGate(c, ctx);
    const { action, target_type: targetType, target_id: targetId } = input;
    if (action === "trust" && targetType !== "member")
      fail("INVALID_INPUT", "trust applies to a member target.");
    if (action !== "trust" && targetType === "member")
      fail("INVALID_INPUT", `${action} applies to a post or comment target.`);
    await moderate(action, targetType, targetId, c.userId,
      { skipQueue: true, reason: reasonOf(input), actorContext: actor });
    await auditMcp(c, "moderate", `${targetType}:${targetId}`, reasonOf(input));
    return { ok: true, action, target_type: targetType, target_id: targetId };
  },

  async pin_post(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const pinned = input.pinned !== false;
    const ok = await setPinned(c.role, input.post_id, pinned, c.userId, reasonOf(input));
    if (!ok) fail("NOT_FOUND", "Published post not found.");
    await auditMcp(c, "pin_post", `post:${input.post_id}`, reasonOf(input));
    return { ok: true, post_id: input.post_id, pinned };
  },

  // Fase 4 events: classroom.manage (Editor+Owner), human parity
  // with the Manage events route — moderators are refused. Every
  // write rides the Manage events door; gate changes stay
  // owner-only inside that door.
  async create_event(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "classroom.manage",
      "Editors and the owner only.");
    await assertGateAuthority(c, input);
    const { reason: _reason, ...fields } = input;
    const out = await manageDoor(c, "events", {
      action: "create", status: "draft", ...fields,
      reason: reasonOf(input),
    });
    await auditMcp(c, "create_event", `event:${out.id}`, reasonOf(input));
    const event = await requireEventAdmin(c, out.id);
    return { ok: true, executed: true, id: out.id,
      status: event.status, event: adminEvent(event) };
  },

  async update_event(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "classroom.manage",
      "Editors and the owner only.");
    const existing = await requireEventAdmin(c, input.event_id);
    // Merge-before-update: the domain update overwrites every
    // field, so omitted fields keep their current values. The
    // gate rides merged too, so a title-only edit of a paid
    // event is not a gate change; actually changing the gate is
    // owner-only inside the Manage door.
    await manageDoor(c, "events", {
      action: "update", id: existing.id,
      title: input.title ?? existing.title,
      ...mergedDescription(input, existing),
      starts_at: input.starts_at ?? existing.starts_at,
      ends_at: input.ends_at ?? existing.ends_at,
      timezone: input.timezone ?? existing.timezone,
      location: input.location ?? existing.location,
      join_url: input.join_url ?? existing.join_url,
      cover_url: input.cover_url ?? existing.cover_url,
      gate_tier: input.gate_tier ?? existing.gate_tier ?? "member",
      gate_level: input.gate_level ?? existing.gate_level ?? 0,
      capacity: input.capacity !== undefined
        ? input.capacity : (existing.capacity ?? null),
      status: input.status ?? existing.status,
      reason: reasonOf(input),
    });
    await auditMcp(c, "update_event", `event:${existing.id}`,
      reasonOf(input));
    const event = await requireEventAdmin(c, existing.id);
    return { ok: true, executed: true, event: adminEvent(event) };
  },

  async delete_event(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "classroom.manage",
      "Editors and the owner only.");
    const existing = await requireEventAdmin(c, input.event_id);
    // Human parity: staff delete directly in role, paid gate or
    // not; only the owner confirms first (destructive brake).
    const preview = await confirmStep(c, "delete_event", input,
      `event:${existing.id}`,
      `Delete event "${existing.title}" (${existing.status}, gate ${existing.gate_tier ?? "member"} level ${existing.gate_level ?? 0}) with its RSVPs. Going members are notified it was cancelled. This cannot be undone.`,
      false);
    if (preview) return preview;
    await manageDoor(c, "events", {
      action: "delete", id: existing.id, reason: reasonOf(input),
    });
    await auditMcp(c, "delete_event", `event:${existing.id}`,
      reasonOf(input));
    return { ok: true, executed: true, event_id: existing.id,
      deleted: true };
  },

  async create_course(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    await assertGateAuthority(c, input);
    await assertCourseTaxonomy(c, input);
    const out = await createCourse({
      title: input.title,
      description: input.description ?? "",
      description_pt: input.description_pt,
      gate_tier: input.gate_tier,
      cover_url: input.cover_url ?? "",
      status: input.status ?? "draft",
      outcome: input.outcome,
      prerequisite_course_id: input.prerequisite_course_id,
      bloom: input.bloom,
      teaser_mode: input.teaser_mode,
      category_ids: input.category_ids,
    });
    await auditMcp(c, "create_course", `course:${out.id}`, reasonOf(input));
    return { ok: true, ...out, status: input.status ?? "draft",
      ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
      ...(input.prerequisite_course_id !== undefined
        ? { prerequisite_course_id: input.prerequisite_course_id } : {}),
      ...(input.bloom !== undefined ? { bloom: input.bloom } : {}),
      ...(input.teaser_mode !== undefined ? { teaser_mode: input.teaser_mode } : {}),
      ...(input.category_ids !== undefined
        ? { category_ids: input.category_ids } : {}) };
  },

  // Fase 4 quests: CRUD is quest.manage (Editor+Owner), review
  // is quest.review (Moderator+) — the Manage quests route rows.
  async create_quest(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "quest.manage",
      "Only editors and the owner can create or edit quests.");
    await assertGateAuthority(c, input);
    const { reason: _reason, ...fields } = input;
    const out = await manageDoor(c, "quests", {
      action: "create", status: "draft", ...fields,
      reason: reasonOf(input),
    });
    await auditMcp(c, "create_quest", `quest:${out.id}`, reasonOf(input));
    const quest = await requireQuestAdmin(c, out.id);
    return { ok: true, executed: true, id: out.id,
      status: quest.status, quest: adminQuest(quest) };
  },

  async update_quest(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "quest.manage",
      "Only editors and the owner can create or edit quests.");
    const existing = await requireQuestAdmin(c, input.quest_id);
    // Merge-before-update for the fields the domain overwrites;
    // sort_order/related/bloom/category_ids keep the domain's
    // undefined-keeps, null/[]-clears semantics, forwarded as-is.
    await manageDoor(c, "quests", {
      action: "update", id: existing.id,
      title: input.title ?? existing.title,
      ...mergedDescription(input, existing),
      points: input.points ?? existing.points,
      gate_tier: input.gate_tier ?? existing.gate_tier ?? "member",
      gate_level: input.gate_level ?? existing.gate_level ?? 0,
      status: input.status ?? existing.status,
      sort_order: input.sort_order,
      related_course_id: input.related_course_id,
      bloom: input.bloom,
      category_ids: input.category_ids,
      reason: reasonOf(input),
    });
    await auditMcp(c, "update_quest", `quest:${existing.id}`,
      reasonOf(input));
    const quest = await requireQuestAdmin(c, existing.id);
    return { ok: true, executed: true, quest: adminQuest(quest) };
  },

  async delete_quest(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "quest.manage",
      "Only editors and the owner can create or edit quests.");
    const existing = await requireQuestAdmin(c, input.quest_id);
    // Human parity: staff delete directly in role, paid gate or
    // not; only the owner confirms first (destructive brake).
    const preview = await confirmStep(c, "delete_quest", input,
      `quest:${existing.id}`,
      `Delete quest "${existing.title}" (${existing.status}, gate ${existing.gate_tier ?? "member"} level ${existing.gate_level ?? 0}) with its submissions and topic assignments. Points already earned stay. This cannot be undone.`,
      false);
    if (preview) return preview;
    await manageDoor(c, "quests", {
      action: "delete", id: existing.id, reason: reasonOf(input),
    });
    await auditMcp(c, "delete_quest", `quest:${existing.id}`,
      reasonOf(input));
    return { ok: true, executed: true, quest_id: existing.id,
      deleted: true };
  },

  async reorder_quest(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "quest.manage",
      "Only editors and the owner can create or edit quests.");
    // Whole curated order through the Manage list door (25/page),
    // swap with the neighbour, renumber only rows whose
    // sort_order is not already their new position — the final
    // order is exact even when sort_order values tie.
    const quests: any[] = [];
    for (let page = 1; ; page++) {
      const out = await manageDoor(c, "quests",
        { action: "list", page, queue_page: 1 });
      quests.push(...out.quests);
      if (page >= out.pages) break;
    }
    const index = quests.findIndex((q) => q.id === input.quest_id);
    if (index < 0) fail("NOT_FOUND", "Quest not found.");
    const neighbour = input.direction === "up" ? index - 1 : index + 1;
    const moved = neighbour >= 0 && neighbour < quests.length;
    const ordered = [...quests];
    if (moved)
      [ordered[index], ordered[neighbour]] =
        [ordered[neighbour], ordered[index]];
    for (const [position, quest] of ordered.entries()) {
      if (!moved || (quest.sort_order ?? 0) === position) continue;
      await manageDoor(c, "quests", {
        action: "update", id: quest.id, title: quest.title,
        description: quest.description,
        description_pt: quest.description_pt ?? undefined,
        points: quest.points,
        gate_tier: quest.gate_tier ?? "member",
        gate_level: quest.gate_level ?? 0,
        status: quest.status, sort_order: position,
        reason: reasonOf(input),
      });
    }
    await auditMcp(c, "reorder_quest", `quest:${input.quest_id}`,
      reasonOf(input), `via=mcp direction=${input.direction} moved=${moved}`);
    return { ok: true, executed: true, quest_id: input.quest_id,
      direction: input.direction, moved,
      sort_order: moved ? neighbour : (quests[index].sort_order ?? 0),
      quest_ids: ordered.map((q) => q.id) };
  },

  async review_quest_submission(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "quest.review",
      "Moderators, editors and the owner only.");
    // Manage review door: self-review and already-decided are
    // refused by the domain, points award exactly once there.
    const out = await manageDoor(c, "quests", {
      action: "review", submission_id: input.submission_id,
      decision: input.decision,
      review_note: input.review_note ?? "",
      reason: reasonOf(input) || (input.review_note ?? ""),
    });
    await auditMcp(c, "review_quest_submission",
      `submission:${input.submission_id}`, reasonOf(input),
      `via=mcp decision=${input.decision}`);
    return { ok: true, executed: true,
      submission_id: input.submission_id, status: out.status };
  },

  async create_category(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    // Gate authority is a feed-category decision only: course/quest
    // topics are labels and the domain ignores gate fields for them
    // (the course/quest gate is the one access system), exactly as
    // the Manage door treats them.
    if (!input.kind || input.kind === "feed")
      await assertGateAuthority(c, input);
    const categories = await manageCategory(c, {
      action: "create", label: input.label, kind: input.kind,
      gate_tier: input.gate_tier, gate_level: input.gate_level,
      gate_read_only: input.gate_read_only, reason: reasonOf(input),
    });
    await auditMcp(c, "create_category", `category:${input.label}`, reasonOf(input));
    return { ok: true, categories };
  },

  async rename_category(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const existing = await findCategory(c, input.category_id);
    if (!existing) fail("NOT_FOUND", "Category not found.");
    const categories = await manageCategory(c, {
      action: "rename", id: existing.id, label: input.label,
      reason: reasonOf(input),
    });
    await auditMcp(c, "rename_category", `category:${existing.id}`,
      reasonOf(input));
    return { ok: true, executed: true, category_id: existing.id,
      kind: existing.kind, label: input.label, categories };
  },

  async reorder_category(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const existing = await findCategory(c, input.category_id);
    if (!existing) fail("NOT_FOUND", "Category not found.");
    const before = await manageCategory(c,
      { action: "list", kind: existing.kind }) as any[];
    const indexBefore = before.findIndex((cat) => cat.id === existing.id);
    const categories = await manageCategory(c, {
      action: "reorder", id: existing.id, direction: input.direction,
      reason: reasonOf(input),
    }) as any[];
    const indexAfter = categories.findIndex((cat) => cat.id === existing.id);
    await auditMcp(c, "reorder_category", `category:${existing.id}`,
      reasonOf(input));
    // moved is honest: at the edge of its kind the domain no-ops
    // and the position does not change.
    return { ok: true, executed: true, category_id: existing.id,
      kind: existing.kind, direction: input.direction,
      moved: indexAfter !== indexBefore, categories };
  },

  async delete_category(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const existing = await findCategory(c, input.category_id);
    if (!existing) fail("NOT_FOUND", "Category not found.");
    // Deleting a paid/level-gated or read-only category removes an
    // access decision: owner-only. The owner always confirms a
    // delete; staff delete an ordinary category directly in role.
    const ownerOnly = gateNeedsOwnerConfirm(existing)
      || !!existing.gate_read_only;
    const preview = await confirmStep(c, "delete_category", input,
      `category:${existing.id}`,
      `Delete ${existing.kind} category "${existing.label}" (gate ${existing.gate_tier ?? "free"} level ${existing.gate_level ?? 0}${existing.gate_read_only ? ", read-only" : ""}). Posts in it become uncategorized; course/quest assignments and moderator assignments for it are removed. This cannot be undone.`,
      ownerOnly);
    if (preview) return preview;
    const categories = await manageCategory(c, {
      action: "delete", id: existing.id, reason: reasonOf(input),
    });
    await auditMcp(c, "delete_category", `category:${existing.id}`,
      reasonOf(input));
    return { ok: true, executed: true, category_id: existing.id,
      kind: existing.kind, deleted: true, categories };
  },

  // Fase 5 category slowmode + moderation/overview writes: every
  // one rides the same Manage door the human panel uses, so
  // authority, scope, cache purge, and audit live in one owner.
  async set_category_slowmode(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const existing = await findCategory(c, input.category_id);
    if (!existing) fail("NOT_FOUND", "Category not found.");
    const categories = await manageCategory(c, {
      action: "slowmode", id: existing.id,
      slowmode_seconds: input.slowmode_seconds,
      reason: reasonOf(input),
    });
    await auditMcp(c, "set_category_slowmode",
      `category:${existing.id}`, reasonOf(input),
      `via=mcp slowmode_seconds=${input.slowmode_seconds}`);
    return { ok: true, executed: true, category_id: existing.id,
      kind: existing.kind,
      slowmode_seconds: input.slowmode_seconds, categories };
  },

  async bulk_moderate(c: Caller, input: any, ctx: any) {
    await moderationGate(c, ctx);
    const out = await manageDoor(c, "moderate", {
      action: input.action === "approve"
        ? "bulk-approve" : "bulk-hide",
      items: input.items, reason: reasonOf(input),
    });
    await auditMcp(c, "bulk_moderate", `${out.count} items`,
      reasonOf(input), `via=mcp action=${input.action}`);
    return { ok: true, executed: true, action: input.action,
      count: out.count };
  },

  async dismiss_review_signal(c: Caller, input: any, ctx: any) {
    await moderationGate(c, ctx);
    // Staff/global only inside the Manage door: a category-scoped
    // moderator is refused there, human parity.
    const out = await manageDoor(c, "moderate", {
      action: "signal-dismiss", target_id: input.signal_id,
      reason: reasonOf(input),
    });
    if (!out.ok)
      fail("NOT_FOUND", "Open review signal not found.");
    await auditMcp(c, "dismiss_review_signal",
      `signal:${input.signal_id}`, reasonOf(input));
    return { ok: true, executed: true, signal_id: input.signal_id,
      dismissed: true,
      queue_total: out.queue?.total ?? null };
  },

  async set_review_status(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const out = await manageDoor(c, "overview", {
      action: "review-status", id: input.review_id,
      status: input.status, reason: reasonOf(input),
    });
    await auditMcp(c, "set_review_status",
      `review:${input.review_id}`, reasonOf(input),
      `via=mcp status=${input.status}`);
    return { ok: true, executed: true, review_id: out.id,
      status: out.status };
  },

  async requeue_email_outbox(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    // Owner-only inside the Manage overview door, human parity.
    const out = await manageDoor(c, "overview", {
      action: "email-requeue", scope: input.scope,
      id: input.id, reason: reasonOf(input),
    });
    await auditMcp(c, "requeue_email_outbox",
      `outbox:${input.scope}`, reasonOf(input),
      `via=mcp requeued=${out.requeued}`);
    return { ok: true, executed: true, scope: out.scope,
      requeued: out.requeued };
  },

  async cleanup_orphan_uploads(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    // Dry-run is the default and deletes nothing. The real
    // delete is mass-destructive, so every caller confirms
    // first (preview summary + single-use token, identical
    // fields on the second call) — the same brake shape as
    // the owner deletes, applied to staff too.
    if (input.dry_run !== false) {
      const out = await manageDoor(c, "overview", {
        action: "cleanup-orphans", dry_run: true,
        reason: reasonOf(input),
      });
      await auditMcp(c, "cleanup_orphan_uploads", "storage",
        reasonOf(input),
        `via=mcp dry_run scanned=${out.scanned} orphans=${out.orphans}`);
      return { ok: true, executed: false, dry_run: true, ...out };
    }
    const { confirm_token: token, ...payload } = input;
    if (!token) {
      const scan = await manageDoor(c, "overview", {
        action: "cleanup-orphans", dry_run: true,
        reason: reasonOf(input),
      });
      const summary = `Delete ${scan.orphans} orphan upload file(s) `
        + `of ${scan.scanned} scanned (unreferenced and past the `
        + `grace window). Referenced media is never touched. `
        + `This cannot be undone.`;
      const issued = await issueConfirmation(
        c.userId, "cleanup_orphan_uploads", payload, summary);
      await auditMcp(c, "cleanup_orphan_uploads", "storage",
        reasonOf(input), "via=mcp preview");
      return { ok: true, executed: false,
        requires_confirmation: true, summary,
        scanned: scan.scanned, orphans: scan.orphans, ...issued,
        next: "Nothing has run yet. Call cleanup_orphan_uploads "
          + "again with the identical fields plus confirm_token "
          + "within 10 minutes to execute." };
    }
    await claimClassroomConfirmation(
      c, String(token), "cleanup_orphan_uploads", payload);
    const out = await manageDoor(c, "overview", {
      action: "cleanup-orphans", dry_run: false,
      reason: reasonOf(input),
    });
    await auditMcp(c, "cleanup_orphan_uploads", "storage",
      reasonOf(input),
      `via=mcp deleted=${out.deleted} scanned=${out.scanned}`);
    return { ok: true, executed: true, dry_run: false, ...out };
  },

  async publish_announcement(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const categories = await listCategories();
    if (!categories.some((cat) => cat.slug === "announcements"))
      fail("NOT_FOUND", "Announcements category not found. Create it first.");
    // Post lands in Announcements with NO email to anyone; sending it
    // to members is broadcast_announcement (broadcast capability:
    // staff+, moderator no; executes in the caller's role).
    const out = await createPost(
      { id: c.userId, role: c.role },
      { title: input.title, body: input.body ?? "", body_pt: input.body_pt,
        category_slug: "announcements", image_url: input.image_url ?? "" },
      { suppressEmail: true },
    );
    await auditMcp(c, "publish_announcement", `post:${out.id}`, reasonOf(input));
    return { ok: true, ...out, category_slug: "announcements", emailed: false };
  },
  // Fase 2 comprehensive writes: same domain doors as the web.
  async upload_asset(c: Caller, input: any, ctx: any) {
    // Fase 10: member parity — any active member uploads through
    // the same storeUpload door as the web route; staff caps
    // follow gate.view, member daily quota applies to members.
    await memberGate(c, ctx);
    let bytes: Uint8Array = new Uint8Array();
    try {
      bytes = Uint8Array.from(atob(String(input.data_base64 ?? "")),
        (ch) => ch.charCodeAt(0));
    } catch { fail("INVALID_INPUT", "data_base64 is not valid base64."); }
    const { storeUpload, UploadError } = await import("../uploads");
    let out;
    try {
      out = await storeUpload({
        userId: c.userId,
        isStaff: canRoleNumber(c.role, "gate.view"),
        filename: String(input.filename ?? ""),
        mime: String(input.mime ?? ""),
        size: bytes.length,
        head: bytes.slice(0, 65536),
        data: bytes,
      });
    } catch (e) {
      if (e instanceof UploadError)
        fail(e.status === 403 ? "FORBIDDEN"
          : e.status === 429 ? "RATE_LIMITED"
          : e.status >= 500 ? "UNAVAILABLE" : "INVALID_INPUT", e.message);
      throw e;
    }
    await auditMcp(c, "upload_asset",
      `media:${out!.url.replace("/api/community/media/", "")}`,
      reasonOf(input));
    return { ok: true, ...out };
  },

  async update_community_settings(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    const { handleManageRoute } = await import("../manage-routes");
    const { memberDetail } = await import("../members");
    const me = await memberDetail(c.userId).catch(() => null) as any;
    const { reason: _r, ...fields } = input;
    // Manage update schema requires name/description/cover/logo;
    // merge current values so a partial MCP update stays partial.
    const summary = await handleManageRoute("summary", {},
      { id: c.userId, role: c.role }) as any;
    const cur = summary.community ?? {};
    const merged = {
      name: cur.name, description: cur.description ?? "",
      cover_url: cur.cover_url ?? "", logo_url: cur.logo_url ?? "",
      ...fields,
    };
    const out = await handleManageRoute("update",
      { ...merged, reason: reasonOf(input) },
      { id: c.userId, role: c.role, email: me?.email ?? null },
      { url: ctx?.url });
    await auditMcp(c, "update_community_settings", "community:settings",
      reasonOf(input));
    return { ok: true, ...(out as object) };
  },

  async update_analytics_settings(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    await assertOwnerClass(c, "change analytics credentials");
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("analytics",
      { action: "save", settings: input.settings ?? {} },
      { id: c.userId, role: c.role });
    await auditMcp(c, "update_analytics_settings", "analytics:settings",
      reasonOf(input));
    return { ok: true, ...(out as object) };
  },

  // Fase 8 analytics report/test: owner-only, same Manage
  // analytics door as the human panel (report is the Overview
  // funnel; test drains the provider outbox). Staff rejected
  // here and again inside the door.
  async get_analytics_report(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    await assertOwnerClass(c, "read the analytics report");
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("analytics",
      { action: "report", days: input.days ?? 30 },
      { id: c.userId, role: c.role });
    return { ok: true, ...(out as object) };
  },

  async send_analytics_test_event(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    await assertOwnerClass(c, "send an analytics test event");
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("analytics",
      { action: "test" }, { id: c.userId, role: c.role });
    await auditMcp(c, "send_analytics_test_event",
      "analytics:test", reasonOf(input));
    return { ok: true, ...(out as object) };
  },

  async payment_order_action(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    if (input.action === "refund")
      fail("FORBIDDEN",
        "Refund is owner-only with confirm: use preview_sensitive_action action refund_order.");
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("payment-desk",
      { action: input.action, id: input.order_id },
      { id: c.userId, role: c.role });
    await auditMcp(c, "payment_order_action",
      `order:${input.order_id}`, reasonOf(input));
    return { ok: true, ...(out as object) };
  },
  // Fase 6 members admin: same Manage members door as the human
  // panel (one owner, one door) — search/filter, email redaction
  // for assigned moderators, trust and reinstate rules all live
  // there; MCP never re-implements them.
  async list_members_admin(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "member.manage",
      "Team and moderators only.");
    const out = await manageDoor(c, "members", {
      action: "list", search: input.search, tier: input.tier,
      status: input.status, trusted: input.trusted, sort: input.sort,
      page: input.page, page_size: input.page_size,
    });
    return { ok: true, ...out };
  },

  async get_member_admin(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "member.manage",
      "Team and moderators only.");
    const member = await manageDoor(c, "members",
      { action: "detail", user_id: input.member_id });
    if (!member) fail("NOT_FOUND", "Member not found.");
    return { ok: true, member };
  },

  async list_team_admin(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "member.manage",
      "Team and moderators only.");
    const [admins, mods] = await Promise.all([
      manageDoor(c, "members", { action: "admin-list" }),
      manageDoor(c, "members", { action: "moderators" }),
    ]);
    return { ok: true, admins: admins.admins,
      moderators: mods.moderators };
  },

  async set_member_trusted(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "member.manage",
      "Team and moderators only.");
    const member = await manageDoor(c, "members", {
      action: "trusted", user_id: input.member_id,
      trusted: input.trusted, reason: reasonOf(input),
    });
    if (!member) fail("NOT_FOUND", "Member not found.");
    await auditMcp(c, "set_member_trusted",
      `member:${input.member_id}`, reasonOf(input));
    return { ok: true, member };
  },

  async reinstate_member(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "member.manage",
      "Team and moderators only.");
    const member = await manageDoor(c, "members", {
      action: "status", user_id: input.member_id, status: "active",
      reason: reasonOf(input),
    });
    if (!member) fail("NOT_FOUND", "Member not found.");
    await auditMcp(c, "reinstate_member",
      `member:${input.member_id}`, reasonOf(input));
    return { ok: true, member };
  },

  // Fase 7 plans/invites/access matrix: same Manage tiers/
  // invites/resources doors as the human panel (one owner, one
  // door) — owner-only billing/gate decisions and paid-invite
  // authority live there; MCP never re-implements them.
  async list_plans_admin(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "gate.view", "Team only.");
    const out = await manageDoor(c, "tiers", { action: "list" });
    return { ok: true, tiers: out.tiers, offers: out.offers };
  },

  async list_invites(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "gate.view", "Team only.");
    const out = await manageDoor(c, "invites", {
      action: "list", status: input.status, tier: input.tier,
      search: input.search, page: input.page,
    });
    return { ok: true, ...out };
  },

  async create_invite(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "gate.view", "Team only.");
    const tier = input.tier ?? "standard";
    if (tier !== "standard") {
      // Paid access is an owner money/access decision with the
      // confirm brake; staff are rejected, never queued.
      if (await isOwnerCaller(c))
        fail("INVALID_INPUT",
          "A paid-tier invite needs the owner confirm step: use preview_sensitive_action create_paid_invite with an explicit duration_days, then confirm_sensitive_action. Nothing was created.");
      fail("FORBIDDEN",
        "Only the community owner can invite with paid access. Your agent acts in your role and this is outside it, so it is rejected, not queued. Ask the owner to run it with their own MCP connection.");
    }
    const out = await createInviteThroughManageDoor(c, {
      tier, email: input.email, max_uses: input.max_uses,
      expires_days: input.expires_days, reason: reasonOf(input),
    });
    await auditMcp(c, "create_invite",
      `invite:${(out.invite as any)?.id ?? ""}`, reasonOf(input));
    return { ok: true, executed: true, ...out };
  },

  async revoke_invite(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "gate.view", "Team only.");
    // Existence honesty: the domain revoke of a missing id is a
    // silent no-op, so resolve first through the invites owner.
    const existing = await getInvite(input.invite_id);
    if (!existing) fail("NOT_FOUND", "Invite not found.");
    if (existing!.status !== "active")
      return { ok: true, executed: false, already_revoked: true,
        invite: existing };
    const out = await manageDoor(c, "invites", {
      action: "revoke", id: input.invite_id, reason: reasonOf(input),
    });
    await auditMcp(c, "revoke_invite",
      `invite:${input.invite_id}`, reasonOf(input));
    return { ok: true, executed: true, invite_id: input.invite_id,
      status: "revoked", ...out };
  },

  async resend_invite(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "gate.view", "Team only.");
    const existing = await getInvite(input.invite_id);
    if (!existing) fail("NOT_FOUND", "Invite not found.");
    if (!existing!.email)
      fail("INVALID_INPUT", "Only email invites can be resent.");
    if (existing!.status !== "active")
      fail("INVALID_INPUT", "This invite is no longer active.");
    // The Manage door re-checks both rules before queueing.
    await manageDoor(c, "invites", {
      action: "resend", id: input.invite_id, reason: reasonOf(input),
    });
    await auditMcp(c, "resend_invite",
      `invite:${input.invite_id}`, reasonOf(input));
    return { ok: true, executed: true, invite_id: input.invite_id,
      resent: true };
  },

  async list_access_resources(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "gate.view", "Team only.");
    const out = await manageDoor(c, "resources", {
      action: "list", group: input.group, page: input.page,
      pages: input.pages, page_size: input.page_size, q: input.q,
    });
    return { ok: true, ...out };
  },

  async set_resource_gate(c: Caller, input: any, ctx: any) {
    await capabilityGate(c, ctx, "gate.view", "Team only.");
    // Owner-only for every gate (free included) inside the
    // resources door; staff are rejected there, owner direct.
    const out = await manageDoor(c, "resources", {
      action: "set", kind: input.kind, id: input.id,
      gate_tier: input.gate_tier, gate_level: input.gate_level,
      gate_read_only: input.gate_read_only,
      group: input.kind, page_size: 100, reason: reasonOf(input),
    });
    await auditMcp(c, "set_resource_gate",
      `${input.kind}:${input.id}`, reasonOf(input));
    const resource = (out.resources ?? []).find(
      (r: any) => r.kind === input.kind && r.id === input.id) ?? null;
    return { ok: true, executed: true, kind: input.kind,
      id: input.id, resource, ...out };
  },

  // Fase 2 comprehensive staff reads (write scope, like draft reads):
  // same Manage doors as the web.
  async get_community_settings(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("summary", {},
      { id: c.userId, role: c.role }) as any;
    return { ok: true, community: out.community, decisions: out.decisions };
  },

  async get_analytics_settings(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    await assertOwnerClass(c, "read analytics settings");
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("analytics", { action: "view" },
      { id: c.userId, role: c.role });
    return { ok: true, ...(out as object) };
  },

  async list_payment_orders(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("payment-desk",
      { action: "list", status: input.status, seller: input.seller,
        search: input.search, page: input.page },
      { id: c.userId, role: c.role });
    return { ok: true, ...(out as object) };
  },

  // Fase 9 payment desk complete: every handler is a thin
  // adapter to the same Manage payment-desk door the human
  // panel uses (team vs owner identity enforced inside
  // payment's public desk door, never re-derived here).
  async get_payment_order_audit(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("payment-desk",
      { action: "audit", id: input.order_id, page: input.page },
      { id: c.userId, role: c.role });
    return { ok: true, ...(out as object) };
  },

  async check_payments(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("payment-desk",
      { action: "check" }, { id: c.userId, role: c.role });
    await auditMcp(c, "check_payments", "payment:check",
      reasonOf(input));
    return { ok: true, ...(out as object) };
  },

  async test_payment_connection(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("payment-desk",
      { action: "test-connection" }, { id: c.userId, role: c.role });
    return { ok: true, ...(out as object) };
  },

  async get_cashier_settings(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    await assertOwnerClass(c, "read cashier settings");
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("payment-desk",
      { action: "settings-get" }, { id: c.userId, role: c.role });
    return { ok: true, ...(out as object) };
  },

  async update_cashier_settings(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    await assertOwnerClass(c, "edit cashier settings");
    const { handleManageRoute } = await import("../manage-routes");
    // Direct owner tool: secret values go straight to the
    // payment door, never into a confirm payload, summary,
    // audit detail, or error. Audit names the tool only.
    const out = await handleManageRoute("payment-desk",
      { action: "settings-update", settings: input.settings ?? {} },
      { id: c.userId, role: c.role });
    await auditMcp(c, "update_cashier_settings",
      "payment:cashier-settings", reasonOf(input));
    return { ok: true, ...(out as object) };
  },

  async get_payment_proof(c: Caller, input: any, ctx: any) {
    assertStaffCaller(c); assertWriteScope(ctx, "staff"); await rateGate(c);
    const { handleManageRoute } = await import("../manage-routes");
    const out = await handleManageRoute("payment-desk",
      { action: "proof", id: input.order_id },
      { id: c.userId, role: c.role });
    return { ok: true, ...(out as object) };
  },
};

export type StaffWriteTool = keyof typeof staffWriteHandlers;

// ---------- P0-C: classroom writes (capability classroom.manage) ----------
// Classroom managers (Editor >=40 / owner) manage course/module/
// lesson content. Paid/level gate decisions and status transitions
// on a paid-gated course are owner-class: the owner runs them
// directly, staff are rejected (agent in the person's role,
// Kontrak H §3d; no approval queue). Confirm-token survives ONLY
// as the destructive-owner brake (delete module/lesson/course by
// the owner: preview -> single-use token, 10 minutes); staff
// deletes of free/member content execute directly in their role,
// and deletes of paid/level-gated content are owner-only. Every
// executed write audits via=mcp; owner delete previews audit
// via=mcp preview. Same write rate limit as every MCP write.

async function requireCourse(courseId: string) {
  const course = await getCourseAdmin(courseId);
  if (!course) fail("NOT_FOUND", "Course not found.");
  return course!;
}

async function requireModule(courseId: string, moduleId: string) {
  const mod = (await listModules(courseId)).find((m) => m.id === moduleId);
  if (!mod) fail("NOT_FOUND", "Module not found in this course.");
  return mod!;
}

async function requireLesson(lessonId: string) {
  const found = await getLessonWithCourse(lessonId);
  if (!found) fail("NOT_FOUND", "Lesson not found.");
  return found!;
}

/** Effective gate of a lesson (course -> module -> lesson chain). */
const lessonEffectiveGate = (found: Awaited<ReturnType<typeof requireLesson>>) => {
  const g = effectiveGate([found.course, found.module ?? {}, found.lesson]);
  return { gate_tier: g.tier, gate_level: g.level };
};

const gateFieldsPresent = (input: any) =>
  input.gate_tier !== undefined || input.gate_level !== undefined
  || input.gate_mode !== undefined;

/** Normalized gate from tool input, or null when no gate change. */
function gateChange(input: any, target: "course" | "module" | "lesson") {
  if (!gateFieldsPresent(input)) return null;
  return normalizeGateInput(target, {
    gate_tier: input.gate_tier, gate_level: input.gate_level,
    gate_mode: input.gate_mode,
  });
}

/** Invalid Portable Text is an input error, never an empty body.
 *  Validates through the same domain door that will store it. */
function assertLessonPtValid(input: any): void {
  if (input.body_pt === undefined && input.body === undefined) return;
  try {
    normalizeLessonBody(input.body_pt, input.body);
  } catch (e) {
    fail("INVALID_INPUT",
      e instanceof Error ? e.message : "Lesson content is invalid.");
  }
}

function assertCoursePtValid(input: any): void {
  if (input.description_pt === undefined && input.description === undefined)
    return;
  try {
    normalizeRichBody(input.description ?? "", input.description_pt, "admin");
  } catch (e) {
    fail("INVALID_INPUT",
      e instanceof Error ? e.message : "Course description is invalid.");
  }
}

/** Destructive/mass-owner confirm step (deletes, bulk course
 *  actions, category delete). Returns a preview result when
 *  nothing has executed yet, or null to execute now. Staff acting
 *  on free/member content execute directly in their role (no
 *  token); touching paid/level-gated content is owner-only (staff
 *  rejected, not queued); the owner always confirms with a
 *  single-use 10-minute token — bulk publish/unpublish included,
 *  not only delete. */
async function confirmStep(
  c: Caller, tool: string, input: any, target: string,
  summary: string, ownerOnly: boolean,
): Promise<Record<string, unknown> | null> {
  const owner = await isOwnerCaller(c);
  if (ownerOnly && !owner)
    fail("FORBIDDEN",
      "Only the community owner can do this to paid/level-gated content. Your agent acts in your role and this is outside it, so it is rejected, not queued. Ask the owner to run it with their own MCP connection.");
  if (!owner) return null;
  const { confirm_token: token, ...payload } = input;
  if (!token) {
    const issued = await issueConfirmation(c.userId, tool, payload, summary);
    await auditMcp(c, tool, target, reasonOf(input), "via=mcp preview");
    return {
      ok: true, executed: false, requires_confirmation: true,
      summary, target, ...issued,
      next: `Nothing has run yet. Call ${tool} again with the identical fields plus confirm_token within 10 minutes to execute.`,
    };
  }
  await claimClassroomConfirmation(c, String(token), tool, payload);
  return null;
}

export const classroomWriteHandlers = {
  async update_course(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const existing = await requireCourse(input.course_id);
    assertCoursePtValid(input);
    await assertCourseTaxonomy(c, input, existing.id);
    const statusChange = input.status !== undefined
      && input.status !== existing.status;
    // Publish/unpublish of a paid/level-gated course is an owner
    // decision; staff publish free/member courses directly.
    if (statusChange && gateNeedsOwnerConfirm(existing))
      await assertOwnerClass(c, "publish or unpublish a paid/level-gated course");
    await updateCourse(existing.id, {
      title: input.title ?? existing.title,
      description: input.description_pt !== undefined
        ? (input.description ?? "")
        : (input.description ?? existing.description),
      description_pt: input.description_pt !== undefined
        ? input.description_pt
        : (input.description !== undefined
          ? undefined : (existing.description_pt ?? undefined)),
      cover_url: input.cover_url ?? existing.cover_url,
      status: input.status,
      // Taxonomy: undefined keeps the stored value, explicit
      // null/"" clears it (domain semantics, forwarded as-is).
      outcome: input.outcome,
      prerequisite_course_id: input.prerequisite_course_id,
      bloom: input.bloom,
      teaser_mode: input.teaser_mode,
      category_ids: input.category_ids,
    });
    await auditMcp(c, "update_course", `course:${existing.id}`, reasonOf(input));
    return { ok: true, executed: true,
      course: adminCourse(await getCourseAdmin(existing.id)) };
  },

  async set_course_gate(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const existing = await requireCourse(input.course_id);
    const gate = gateChange(input, "course")!;
    const ownerOnly = gateNeedsOwnerConfirm(existing)
      || gateSetNeedsOwnerConfirm(gate);
    if (ownerOnly)
      await assertOwnerClass(c, "set a paid/level/free access gate");
    const out = await setGate("course", existing.id, {
      gate_tier: input.gate_tier, gate_level: input.gate_level,
    });
    await auditMcp(c, "set_course_gate", `course:${existing.id}`,
      reasonOf(input), `via=mcp ${gateSetDetail("course", out)}`);
    return { ok: true, executed: true, ...out };
  },

  async set_lesson_gate(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const found = await requireLesson(input.lesson_id);
    const gate = gateChange(input, "lesson")!;
    const current = lessonEffectiveGate(found);
    const ownerOnly = gateNeedsOwnerConfirm(current)
      || gateSetNeedsOwnerConfirm(gate);
    if (ownerOnly)
      await assertOwnerClass(c, "set a paid/level/free access gate");
    const out = await setGate("lesson", found.lesson.id, {
      gate_tier: input.gate_tier, gate_level: input.gate_level,
      gate_mode: input.gate_mode,
    });
    await auditMcp(c, "set_lesson_gate", `lesson:${found.lesson.id}`,
      reasonOf(input), `via=mcp ${gateSetDetail("lesson", out)}`);
    return { ok: true, executed: true, ...out };
  },

  async set_module_gate(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    const mod = await requireModule(course.id, input.module_id);
    const apply = input.apply_to_children === true;
    let gate = gateChange(input, "module");
    let gateInput = {
      gate_tier: input.gate_tier, gate_level: input.gate_level,
      gate_mode: input.gate_mode,
    };
    if (!gate) {
      // Apply-only call: re-apply the module's current custom gate
      // to its lessons. Without a gate change and without a custom
      // module gate there is nothing honest to apply.
      if (!apply || mod.gate_mode !== "custom")
        fail("INVALID_INPUT",
          "Pass gate_tier, gate_level, or gate_mode to set the module gate (apply_to_children alone only re-applies an existing custom module gate).");
      gateInput = { gate_tier: mod.gate_tier ?? undefined,
        gate_level: mod.gate_level ?? 0, gate_mode: "custom" };
      gate = gateChange(gateInput, "module")!;
    }
    // Owner-class mirrors set_lesson_gate, widened for the module
    // chain: the effective gate now (course -> module) is
    // paid/level, OR the new gate is free/paid/level, OR applying
    // would overwrite a lesson's custom free/paid/level gate.
    const effective = effectiveGate([course, mod]);
    let ownerOnly = gateNeedsOwnerConfirm(
        { gate_tier: effective.tier, gate_level: effective.level })
      || gateSetNeedsOwnerConfirm(gate!);
    if (!ownerOnly && apply) {
      const lessons = (await listLessonsAdmin(course.id))
        .filter((l) => l.module_id === mod.id);
      ownerOnly = lessons.some((l) => l.gate_mode === "custom"
        && gateSetNeedsOwnerConfirm(l));
    }
    if (ownerOnly)
      await assertOwnerClass(c, "set a paid/level/free access gate");
    const out = await setGate("module", mod.id, gateInput, apply);
    await auditMcp(c, "set_module_gate", `module:${mod.id}`,
      reasonOf(input),
      `via=mcp ${gateSetDetail("module", out, out.children_updated)}`);
    return { ok: true, executed: true, course_id: course.id,
      module_id: mod.id, apply_to_children: apply, ...out };
  },

  async create_module(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    const out = await createModule(course.id, input.title);
    await auditMcp(c, "create_module", `module:${out.id}`, reasonOf(input));
    return { ok: true, executed: true, module_id: out.id,
      course_id: course.id, title: input.title };
  },

  async rename_module(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const mod = await requireModule(input.course_id, input.module_id);
    await renameModule(mod.id, input.title);
    await auditMcp(c, "rename_module", `module:${mod.id}`, reasonOf(input));
    return { ok: true, executed: true, module_id: mod.id,
      course_id: input.course_id, title: input.title };
  },

  async delete_module(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    const mod = await requireModule(course.id, input.module_id);
    const lessons = (await listLessonsAdmin(course.id))
      .filter((l) => l.module_id === mod.id);
    // Lessons are never silently deleted: they become ungrouped.
    const ownerOnly = gateNeedsOwnerConfirm(course)
      || gateNeedsOwnerConfirm(mod);
    const preview = await confirmStep(c, "delete_module", input,
      `module:${mod.id}`,
      `Delete module "${mod.title}" from course "${course.title}". Its ${lessons.length} lesson(s) are NOT deleted; they become ungrouped in the same course.`,
      ownerOnly);
    if (preview) return preview;
    await deleteModule(mod.id);
    await auditMcp(c, "delete_module", `module:${mod.id}`, reasonOf(input));
    return { ok: true, executed: true, module_id: mod.id,
      course_id: course.id, deleted: true,
      lessons_ungrouped: lessons.length };
  },

  async create_lesson(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    if (input.module_id) await requireModule(course.id, input.module_id);
    assertLessonPtValid(input);
    const gate = gateChange(input, "lesson");
    // An explicit gate inside a paid-gated course can widen access
    // past the course gate (custom gate wins), so it is owner-class
    // whenever either side is paid/level.
    if (gate && (gateNeedsOwnerConfirm(course) || gateSetNeedsOwnerConfirm(gate)))
      await assertOwnerClass(c, "create a lesson with a paid/level/free access gate");
    const out = await createLesson({
      course_id: course.id,
      module_id: input.module_id ?? undefined,
      title: input.title,
      body: input.body,
      body_pt: input.body_pt,
      video_url: input.video_url,
      bloom: input.bloom,
      teaser_mode: input.teaser_mode,
    });
    if (gate)
      await setGate("lesson", out.id, {
        gate_tier: input.gate_tier, gate_level: input.gate_level,
        gate_mode: input.gate_mode,
      });
    await auditMcp(c, "create_lesson", `lesson:${out.id}`, reasonOf(input));
    return { ok: true, executed: true, lesson_id: out.id,
      course_id: course.id, module_id: input.module_id ?? null,
      ...(input.bloom !== undefined ? { bloom: input.bloom } : {}),
      ...(input.teaser_mode !== undefined ? { teaser_mode: input.teaser_mode } : {}),
      ...(gate ? { gate } : {}) };
  },

  async update_lesson(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const found = await requireLesson(input.lesson_id);
    if (input.module_id)
      await requireModule(found.course.id, input.module_id);
    assertLessonPtValid(input);
    const gate = gateChange(input, "lesson");
    if (gate && (gateNeedsOwnerConfirm(lessonEffectiveGate(found))
      || gateSetNeedsOwnerConfirm(gate)))
      await assertOwnerClass(c, "change a paid/level/free access gate");
    // Merge with stored values: the domain update overwrites every
    // field, so an omitted field must keep its current value (an
    // omitted body_pt must never wipe the lesson body).
    let bodyPt: string | undefined;
    if (input.body_pt !== undefined || input.body !== undefined) {
      bodyPt = normalizeLessonBody(input.body_pt, input.body).body_pt;
    } else {
      const stored = await getLessonBody(found.lesson.id);
      bodyPt = stored?.body_pt
        || (stored?.body
          ? normalizeRichBody(stored.body, undefined, "lesson").body_pt
          : "");
    }
    await updateLesson(found.lesson.id, {
      title: input.title ?? found.lesson.title,
      body_pt: bodyPt,
      video_url: input.video_url ?? found.lesson.video_url ?? "",
      module_id: input.module_id !== undefined
        ? (input.module_id ?? undefined)
        : (found.lesson.module_id ?? undefined),
      // Bloom: undefined keeps the stored level, explicit null
      // clears it (domain semantics, forwarded as-is).
      bloom: input.bloom,
      teaser_mode: input.teaser_mode,
    });
    if (gate)
      await setGate("lesson", found.lesson.id, {
        gate_tier: input.gate_tier, gate_level: input.gate_level,
        gate_mode: input.gate_mode,
      });
    await auditMcp(c, "update_lesson", `lesson:${found.lesson.id}`,
      reasonOf(input));
    return { ok: true, executed: true, lesson_id: found.lesson.id,
      course_id: found.course.id,
      module_id: input.module_id !== undefined
        ? input.module_id : found.lesson.module_id,
      ...(input.bloom !== undefined ? { bloom: input.bloom } : {}),
      ...(input.teaser_mode !== undefined ? { teaser_mode: input.teaser_mode } : {}),
      ...(gate ? { gate } : {}) };
  },

  async delete_lesson(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const found = await requireLesson(input.lesson_id);
    const ownerOnly = gateNeedsOwnerConfirm(lessonEffectiveGate(found));
    const preview = await confirmStep(c, "delete_lesson", input,
      `lesson:${found.lesson.id}`,
      `Delete lesson "${found.lesson.title}" from course "${found.course.title}", including member progress on it. This cannot be undone.`,
      ownerOnly);
    if (preview) return preview;
    await deleteLesson(found.lesson.id);
    await auditMcp(c, "delete_lesson", `lesson:${found.lesson.id}`,
      reasonOf(input));
    return { ok: true, executed: true, lesson_id: found.lesson.id,
      course_id: found.course.id, deleted: true };
  },

  async delete_course(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    const [modules, lessons] = await Promise.all([
      listModules(course.id), listLessonsAdmin(course.id),
    ]);
    const preview = await confirmStep(c, "delete_course", input,
      `course:${course.id}`,
      `Delete course "${course.title}" (${course.status}, gate ${course.gate_tier ?? "member"} level ${course.gate_level ?? 0}) with its ${modules.length} module(s), ${lessons.length} lesson(s), and member progress. This cannot be undone.`,
      gateNeedsOwnerConfirm(course));
    if (preview) return preview;
    await deleteCourse(course.id);
    await auditMcp(c, "delete_course", `course:${course.id}`, reasonOf(input));
    return { ok: true, executed: true, course_id: course.id, deleted: true,
      modules_deleted: modules.length, lessons_deleted: lessons.length };
  },

  async reorder_lessons(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    const lessons = await listLessonsAdmin(course.id);
    const current = new Set(lessons.map((l) => l.id));
    const wanted: string[] = input.lesson_ids;
    if (wanted.length !== current.size
      || wanted.some((id: string) => !current.has(id)))
      fail("INVALID_INPUT",
        `lesson_ids must list every lesson of the course exactly once (course has ${current.size}, got ${wanted.length}). Use get_course_admin for the current structure; use move_lesson for a single move.`);
    // Reverse placement: each lesson lands immediately before its
    // successor, so the final order is exactly lesson_ids and
    // repeating the same call is idempotent.
    for (let i = wanted.length - 1; i >= 0; i--)
      await moveBefore("lesson", wanted[i], wanted[i + 1] ?? null, course.id);
    await auditMcp(c, "reorder_lessons", `course:${course.id}`,
      reasonOf(input));
    const [modules, after] = await Promise.all([
      listModules(course.id), listLessonsAdmin(course.id),
    ]);
    return { ok: true, executed: true, course_id: course.id,
      lesson_ids: wanted,
      reading_order_ids: orderedLessons(modules, after).map((l) => l.id) };
  },

  async move_lesson(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const found = await requireLesson(input.lesson_id);
    const destination = input.module_id !== undefined
      ? input.module_id : found.lesson.module_id;
    if (destination) await requireModule(found.course.id, destination);
    if (input.before_lesson_id) {
      if (input.before_lesson_id === found.lesson.id)
        fail("INVALID_INPUT", "before_lesson_id cannot be the lesson itself.");
      const before = await requireLesson(input.before_lesson_id);
      if (before.course.id !== found.course.id)
        fail("INVALID_INPUT", "before_lesson_id is in a different course.");
      if ((before.lesson.module_id ?? null) !== (destination ?? null))
        fail("INVALID_INPUT",
          "before_lesson_id is in a different module than the destination; pass module_id matching the target lesson's module (or null for ungrouped) so the visual order is unambiguous.");
    }
    if (input.module_id !== undefined
      && input.module_id !== found.lesson.module_id)
      await moveLessonModule(found.lesson.id, input.module_id);
    if (input.before_lesson_id !== undefined)
      await moveBefore("lesson", found.lesson.id,
        input.before_lesson_id ?? null, found.course.id);
    await auditMcp(c, "move_lesson", `lesson:${found.lesson.id}`,
      reasonOf(input));
    return { ok: true, executed: true, lesson_id: found.lesson.id,
      course_id: found.course.id, module_id: destination ?? null,
      before_lesson_id: input.before_lesson_id ?? null };
  },

  async move_course(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    const beforeId: string | null = input.before_course_id ?? null;
    if (beforeId === course.id)
      fail("INVALID_INPUT", "before_course_id cannot be the course itself.");
    if (beforeId) await requireCourse(beforeId);
    const out = await moveBefore("course", course.id, beforeId);
    await auditMcp(c, "move_course", `course:${course.id}`,
      reasonOf(input),
      `via=mcp before=${beforeId ?? "end"} moved=${out.moved}`);
    return { ok: true, executed: true, course_id: course.id,
      before_course_id: beforeId, moved: out.moved };
  },

  async move_module(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    const mod = await requireModule(course.id, input.module_id);
    const beforeId: string | null = input.before_module_id ?? null;
    if (beforeId === mod.id)
      fail("INVALID_INPUT", "before_module_id cannot be the module itself.");
    // The before module must exist in the SAME course; a module
    // from another course is not found in this one.
    if (beforeId) await requireModule(course.id, beforeId);
    const out = await moveBefore("module", mod.id, beforeId, course.id);
    await auditMcp(c, "move_module", `module:${mod.id}`,
      reasonOf(input),
      `via=mcp before=${beforeId ?? "end"} moved=${out.moved}`);
    return { ok: true, executed: true, course_id: course.id,
      module_id: mod.id, before_module_id: beforeId, moved: out.moved };
  },

  async bulk_courses(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const ids: string[] = [...new Set<string>(input.course_ids ?? [])];
    if (!ids.length)
      fail("INVALID_INPUT", "course_ids must name at least one course.");
    // Resolve EVERY id first: one missing course fails the whole
    // call with NOT_FOUND and zero execution, never a partial bulk.
    const courses = [];
    for (const id of ids) courses.push(await requireCourse(id));
    // Touching a paid/level-gated course in bulk is owner-only;
    // the owner confirms EVERY bulk action (publish and unpublish
    // included, not only delete); staff bulk free/member courses
    // directly in their role.
    const ownerOnly = courses.some((course) => gateNeedsOwnerConfirm(course));
    const titles = courses.slice(0, 10)
      .map((course) => `"${course.title}"`).join(", ");
    const more = courses.length > 10
      ? ` and ${courses.length - 10} more` : "";
    const verb = input.action === "delete" ? "Delete"
      : input.action === "publish" ? "Publish" : "Unpublish";
    const preview = await confirmStep(c, "bulk_courses", input,
      `courses:${ids.join(",")}`,
      `${verb} ${courses.length} course(s): ${titles}${more}.${input.action === "delete"
        ? " Their modules, lessons, and member progress are deleted too. This cannot be undone."
        : ""}`,
      ownerOnly);
    if (preview) return preview;
    const out = await bulkCourses(ids, input.action);
    await auditMcp(c, "bulk_courses", `courses:${ids.join(",")}`,
      reasonOf(input), `via=mcp action=${input.action} count=${out.count}`);
    return { ok: true, executed: true, action: input.action,
      course_ids: ids, count: out.count };
  },

  async duplicate_course(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    const out = await duplicateCourse(course.id);
    if (!out) fail("NOT_FOUND", "Course not found.");
    await auditMcp(c, "duplicate_course", `course:${out!.id}`,
      reasonOf(input));
    // Domain duplicate is always a draft (gate copied; publishing a
    // paid-gated copy stays owner-only via update_course).
    return { ok: true, executed: true, course_id: out!.id,
      source_course_id: course.id, status: "draft" };
  },

  async duplicate_lesson(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const found = await requireLesson(input.lesson_id);
    const out = await duplicateLesson(found.lesson.id);
    if (!out) fail("NOT_FOUND", "Lesson not found.");
    await auditMcp(c, "duplicate_lesson", `lesson:${out!.id}`,
      reasonOf(input));
    // Lessons have no draft status in the domain: the copy lands at
    // the end of the same course/module with the same gate, visible
    // exactly when the course is. Reported, never hidden as "draft".
    return { ok: true, executed: true, lesson_id: out!.id,
      source_lesson_id: found.lesson.id, course_id: out!.course_id,
      module_id: found.lesson.module_id,
      course_status: found.course.status };
  },
};

export type ClassroomWriteTool = keyof typeof classroomWriteHandlers;
