// MCP write tools, Stage 1 (member, acts as self) + Stage 2 (staff).
// Thin handlers over the same domain functions the web UI calls, so
// gates, quotas, moderation verdicts, sanctions, and rate limits are
// identical on both surfaces. Identity comes only from ctx.user via
// resolveCaller (guard.ts); no tool accepts an actor user_id. Plain
// body text is converted to Portable Text inside the domain layer
// (normalizeRichBody); body_pt may be supplied instead/as well.
// Every write is audit-logged as mcp.<tool> with detail via=mcp.
import { actorContext } from "../admin-team";
import { canRoleNumber, isOwnerPerson } from "../capability";
import {
  createCourse, createLesson, createModule, deleteCourse, deleteLesson,
  deleteModule, duplicateCourse, duplicateLesson, gateSetDetail,
  getCourseAdmin, getLessonBody, getLessonWithCourse, listLessons,
  listLessonsAdmin, listModules, moveBefore, moveLessonModule,
  normalizeLessonBody, orderedLessons, renameModule, setGate,
  toggleProgress, updateCourse, updateLesson,
} from "../classroom";
import { normalizeRichBody } from "../portable";
import { effectiveGate, normalizeGateInput } from "../rules";
import { updatePrefs } from "../email";
import { createEvent, setRsvp } from "../events";
import {
  createCategory, createComment, createPost, listCategories, moderate,
  setPinned, toggleLike,
} from "../feed";
import { createQuest, submitQuest } from "../gamification";
import { currentOwnerId, logAdmin } from "../store";
import {
  assertActiveMemberCaller, assertClassroomManagerCaller,
  assertStaffCaller, assertWriteScope,
  claimClassroomConfirmation, fail, gateNeedsOwnerConfirm,
  gateSetNeedsOwnerConfirm,
  isOwnerCaller, issueConfirmation, type Caller,
} from "./guard";
import {
  approvalOwnerCaller, createApprovalRequest, registerApprovalExecutor,
} from "./approval";
import { adminCourse } from "./member-read";
import { checkRateLimit, getEnv, type RateLimitKind } from "../ratelimit";

/** One audit entry per MCP write, member tools included. */
export async function auditMcp(
  c: Caller, tool: string, target: string, reason = "", detail = "via=mcp",
): Promise<void> {
  await logAdmin(c.userId, `mcp.${tool}`, target, detail, reason);
}

const reasonOf = (input: any) => String(input?.reason ?? "");

/** Caller objects minted by an approval executor (owner authority,
 *  bound to an owner-approved request in approval.ts). Object
 *  identity cannot be forged through JSON tool input, so confirmStep
 *  and staffGate can trust the mark: no second confirm token and no
 *  MCP write rate limit on the owner's Manage decision. */
const approvedExecutionCallers = new WeakSet<Caller>();

/** Access-gate authority mirrors the Manage routes: staff create
 *  content, but deciding who may access it (paid tier / level gate /
 *  read-only category / explicit free-public gate, gate.free) is an
 *  owner decision (Henry 2026-12-18 §9.1). Omitting gate_tier keeps
 *  the domain default and is not a gate decision. The owner
 *  proceeds; staff get an approval request for Manage instead of a
 *  rejection (approval.ts), and nothing executes until the owner
 *  approves the exact payload. Returns the pending result, or null
 *  to execute. */
async function gateAuthorityStep(
  c: Caller, tool: string, input: any, summary: string,
): Promise<Record<string, unknown> | null> {
  const gate = input as {
    gate_tier?: string; gate_level?: number; gate_read_only?: boolean;
  };
  const explicitFree = gate.gate_tier === "free";
  const tierGate = gate.gate_tier && gate.gate_tier !== "free" && gate.gate_tier !== "member" && gate.gate_tier !== "standard";
  if (!tierGate && !explicitFree && !(gate.gate_level ?? 0) && !gate.gate_read_only)
    return null;
  if (approvedExecutionCallers.has(c)) return null;
  const ownerId = await currentOwnerId();
  if (canRoleNumber(c.role, explicitFree ? "gate.free" : "business.decide", {
    isOwner: isOwnerPerson(c.userId, ownerId),
  })) return null;
  const request = await createApprovalRequest({
    requestedBy: c.userId, action: tool, payload: input, summary,
    reason: reasonOf(input),
  });
  await auditMcp(c, tool, `approval:${request.id}`, reasonOf(input),
    "via=mcp approval_requested");
  return {
    ok: true, executed: false, requires_owner_approval: true,
    approval_request_id: request.id, status: "pending",
    summary, expires_at: request.expires_at,
    next: "Owner must approve in Manage. Nothing has run yet; poll list_approval_requests for the outcome.",
  };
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
  // Owner-approved execution from Manage is not an MCP write burst.
  if (approvedExecutionCallers.has(c)) return;
  assertWriteScope(ctx, "staff");
  await rateGate(c);
}

/** Classroom writes: Editor (40)+ / owner (classroom.manage), same
 *  capability as Manage; generic staff keep the other staff tools. */
async function classroomGate(c: Caller, ctx: any): Promise<void> {
  await assertClassroomManagerCaller(c);
  if (approvedExecutionCallers.has(c)) return;
  assertWriteScope(ctx, "staff");
  await rateGate(c);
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

  async mark_lesson_done(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const desired = input.done !== false;
    const found = await getLessonWithCourse(input.lesson_id);
    if (!found) fail("NOT_FOUND", "Lesson not found.");
    const lessons = await listLessons(found!.course.id, c.userId);
    const current = lessons.find((l) => l.id === input.lesson_id);
    const isDone = current?.done === 1;
    // Idempotent: toggleProgress flips state, so only call it when the
    // current state differs from the desired one.
    const state = isDone === desired
      ? { done: isDone,
          done_count: lessons.filter((l) => l.done === 1).length,
          lesson_count: lessons.length,
          pct: lessons.length
            ? Math.round((lessons.filter((l) => l.done === 1).length / lessons.length) * 100)
            : 0 }
      : await toggleProgress({ id: c.userId, role: c.role }, input.lesson_id);
    await auditMcp(c, "mark_lesson_done", `lesson:${input.lesson_id}`, reasonOf(input));
    return { ok: true, lesson_id: input.lesson_id, course_id: found!.course.id, ...state };
  },

  async update_email_preferences(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    const { reason: _reason, ...patch } = input;
    // Admin alert keys are staff-only, mirroring get_email_preferences:
    // a member can never flip admin alert routing through MCP.
    if (!c.staff) {
      for (const key of Object.keys(patch))
        if (key.startsWith("admin_")) delete patch[key];
    }
    const preferences = await updatePrefs(c.userId, patch);
    await auditMcp(c, "update_email_preferences", `member:${c.userId}`, reasonOf(input));
    if (c.staff) return { ok: true, preferences };
    const { admin_alerts: _a, admin_reports: _r, admin_queue: _q,
      admin_payments: _p, admin_quests: _qu, admin_system: _s,
      ...memberPrefs } = preferences;
    return { ok: true, preferences: memberPrefs };
  },
};

export type MemberWriteTool = keyof typeof memberWriteHandlers;

// ---------- Stage 2: staff writes (permission content:create) ----------

export const staffWriteHandlers = {
  async moderate(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const { action, target_type: targetType, target_id: targetId } = input;
    if (action === "trust" && targetType !== "member")
      fail("INVALID_INPUT", "trust applies to a member target.");
    if (action !== "trust" && targetType === "member")
      fail("INVALID_INPUT", `${action} applies to a post or comment target.`);
    const actor = await actorContext(c.userId, c.role);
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

  async create_event(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const preview = await gateAuthorityStep(c, "create_event", input,
      `Create event "${input.title}" (${input.status ?? "draft"}) with gate ${input.gate_tier ?? "member"} level ${input.gate_level ?? 0}.`);
    if (preview) return preview;
    const { reason: _reason, ...fields } = input;
    const out = await createEvent({ status: "draft", ...fields } as never);
    await auditMcp(c, "create_event", `event:${out.id}`, reasonOf(input));
    return { ok: true, ...out, status: input.status ?? "draft" };
  },

  async create_course(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const preview = await gateAuthorityStep(c, "create_course", input,
      `Create course "${input.title}" (${input.status ?? "draft"}) with gate ${input.gate_tier ?? "member"}.`);
    if (preview) return preview;
    const out = await createCourse({
      title: input.title,
      description: input.description ?? "",
      description_pt: input.description_pt,
      gate_tier: input.gate_tier,
      cover_url: input.cover_url ?? "",
      status: input.status ?? "draft",
    });
    await auditMcp(c, "create_course", `course:${out.id}`, reasonOf(input));
    return { ok: true, ...out, status: input.status ?? "draft" };
  },

  async create_quest(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const preview = await gateAuthorityStep(c, "create_quest", input,
      `Create quest "${input.title}" (${input.status ?? "draft"}) with gate ${input.gate_tier ?? "member"} level ${input.gate_level ?? 0}.`);
    if (preview) return preview;
    const { reason: _reason, ...fields } = input;
    const out = await createQuest({ status: "draft", ...fields } as never);
    await auditMcp(c, "create_quest", `quest:${out.id}`, reasonOf(input));
    return { ok: true, ...out, status: input.status ?? "draft" };
  },

  async create_category(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const preview = await gateAuthorityStep(c, "create_category", input,
      `Create category "${input.label}" with gate ${input.gate_tier ?? "free"} level ${input.gate_level ?? 0}${input.gate_read_only ? ", read-only" : ""}.`);
    if (preview) return preview;
    const categories = await createCategory(
      input.label,
      { gate_tier: input.gate_tier, gate_level: input.gate_level,
        gate_read_only: input.gate_read_only },
      c.userId, reasonOf(input));
    await auditMcp(c, "create_category", `category:${input.label}`, reasonOf(input));
    return { ok: true, categories };
  },

  async create_announcement_draft(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    const categories = await listCategories();
    if (!categories.some((cat) => cat.slug === "announcements"))
      fail("NOT_FOUND", "Announcements category not found. Create it first.");
    // Post lands in Announcements with NO email to anyone; sending it
    // to members is broadcast_announcement (broadcast capability:
    // staff+, moderator no; approval mechanism until Kontrak H).
    const out = await createPost(
      { id: c.userId, role: c.role },
      { title: input.title, body: input.body ?? "", body_pt: input.body_pt,
        category_slug: "announcements", image_url: input.image_url ?? "" },
      { suppressCategoryEmail: true },
    );
    await auditMcp(c, "create_announcement_draft", `post:${out.id}`, reasonOf(input));
    return { ok: true, ...out, category_slug: "announcements", emailed: false };
  },
};

export type StaffWriteTool = keyof typeof staffWriteHandlers;

// ---------- P0-C: classroom writes (permission content:edit_any) ----------
// Classroom managers (Editor >=40 / owner) manage course/module/lesson content. Paid/level gate
// decisions, status transitions on a paid-gated course, and deletes
// of paid-gated content are owner-class: the owner runs them behind
// the two-step confirm (guard.ts; first call validates + returns
// summary + confirm_token and executes NOTHING, second call repeats
// identical fields plus confirm_token), while staff create an
// approval request the owner decides in Manage (approval.ts) and
// execution is bound to that approved payload. Plain deletes
// (free/member content) are staff two-step confirm. Every executed
// write audits via=mcp; previews audit via=mcp preview. Same write
// rate limit as every MCP write.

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
function gateChange(input: any, target: "course" | "lesson") {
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

/** Two-step confirm step. Returns a preview result when nothing has
 *  executed yet, or null when the caller should execute now (token
 *  claimed, or owner-approved execution). Owner-class actions never
 *  issue staff a token: staff create an approval request for the
 *  owner to decide in Manage, before any token exists. */
async function confirmStep(
  c: Caller, tool: string, input: any, target: string,
  summary: string, ownerOnly: boolean,
): Promise<Record<string, unknown> | null> {
  if (approvedExecutionCallers.has(c)) return null;
  if (ownerOnly && !(await isOwnerCaller(c))) {
    const { confirm_token: _token, ...payload } = input;
    const request = await createApprovalRequest({
      requestedBy: c.userId, action: tool, payload, summary,
      reason: reasonOf(input),
    });
    await auditMcp(c, tool, target, reasonOf(input),
      "via=mcp approval_requested");
    return {
      ok: true, executed: false, requires_owner_approval: true,
      approval_request_id: request.id, status: "pending",
      summary, target, expires_at: request.expires_at,
      next: "Owner must approve in Manage. Nothing has run yet; poll list_approval_requests for the outcome.",
    };
  }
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
    const statusChange = input.status !== undefined
      && input.status !== existing.status;
    // Publish/unpublish of a paid/level-gated course is an owner
    // decision; staff publish free/member courses directly.
    if (statusChange && gateNeedsOwnerConfirm(existing)) {
      const preview = await confirmStep(c, "update_course", input,
        `course:${existing.id}`,
        `${input.status === "published" ? "Publish" : "Unpublish"} paid-gated course "${existing.title}" (${existing.gate_tier ?? "member"}${(existing.gate_level ?? 0) > 0 ? `, level ${existing.gate_level}` : ""})${Object.keys(input).length > 3 ? " with the other field changes in this call" : ""}.`,
        true);
      if (preview) return preview;
    }
    await updateCourse(existing.id, {
      title: input.title ?? existing.title,
      description: input.description_pt !== undefined
        ? (input.description ?? "")
        : (input.description ?? existing.description),
      description_pt: input.description_pt !== undefined
        ? input.description_pt
        : (input.description !== undefined
          ? undefined : (existing.description_pt ?? undefined)),
      cover_url: input.banner_url ?? input.cover_url ?? existing.cover_url,
      status: input.status,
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
    if (ownerOnly) {
      const preview = await confirmStep(c, "set_course_gate", input,
        `course:${existing.id}`,
        `Set gate of course "${existing.title}" from ${existing.gate_tier ?? "member"} level ${existing.gate_level ?? 0} to ${gate.gate_tier} level ${gate.gate_level}. Lessons inheriting the course gate follow it; lessons with a custom gate keep theirs.`,
        true);
      if (preview) return preview;
    }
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
    if (ownerOnly) {
      const preview = await confirmStep(c, "set_lesson_gate", input,
        `lesson:${found.lesson.id}`,
        `Set gate of lesson "${found.lesson.title}" in course "${found.course.title}" from effective ${current.gate_tier} level ${current.gate_level} to ${gate.gate_mode === "inherit" ? "inherit (course/module gate)" : `${gate.gate_tier} level ${gate.gate_level}`}.`,
        true);
      if (preview) return preview;
    }
    const out = await setGate("lesson", found.lesson.id, {
      gate_tier: input.gate_tier, gate_level: input.gate_level,
      gate_mode: input.gate_mode,
    });
    await auditMcp(c, "set_lesson_gate", `lesson:${found.lesson.id}`,
      reasonOf(input), `via=mcp ${gateSetDetail("lesson", out)}`);
    return { ok: true, executed: true, ...out };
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
    if (gate && (gateNeedsOwnerConfirm(course) || gateSetNeedsOwnerConfirm(gate))) {
      const preview = await confirmStep(c, "create_lesson", input,
        `course:${course.id}`,
        `Create lesson "${input.title}" in course "${course.title}" with gate ${gate.gate_mode === "inherit" ? "inherit" : `${gate.gate_tier} level ${gate.gate_level}`}.`,
        true);
      if (preview) return preview;
    }
    const out = await createLesson({
      course_id: course.id,
      module_id: input.module_id ?? undefined,
      title: input.title,
      body: input.body,
      body_pt: input.body_pt,
      video_url: input.video_url,
    });
    if (gate)
      await setGate("lesson", out.id, {
        gate_tier: input.gate_tier, gate_level: input.gate_level,
        gate_mode: input.gate_mode,
      });
    await auditMcp(c, "create_lesson", `lesson:${out.id}`, reasonOf(input));
    return { ok: true, executed: true, lesson_id: out.id,
      course_id: course.id, module_id: input.module_id ?? null,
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
      || gateSetNeedsOwnerConfirm(gate))) {
      const preview = await confirmStep(c, "update_lesson", input,
        `lesson:${found.lesson.id}`,
        `Update lesson "${found.lesson.title}" in course "${found.course.title}" and set its gate to ${gate.gate_mode === "inherit" ? "inherit (course/module gate)" : `${gate.gate_tier} level ${gate.gate_level}`}. All field changes in this call apply together on confirm.`,
        true);
      if (preview) return preview;
    }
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

  async duplicate_course(c: Caller, input: any, ctx: any) {
    await classroomGate(c, ctx);
    const course = await requireCourse(input.course_id);
    const out = await duplicateCourse(course.id);
    if (!out) fail("NOT_FOUND", "Course not found.");
    await auditMcp(c, "duplicate_course", `course:${out!.id}`,
      reasonOf(input));
    // Domain duplicate is always a draft (gate copied; publishing a
    // paid-gated copy stays owner-confirm via update_course).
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

// ---------- Approval executors (owner authority, Manage decision) ----------
// Registered for every owner-class tool above: the four gated
// create_* tools and the classroom gate/publish/delete tools. The
// executor re-runs the same handler with a caller minted for the
// approving owner (role 50; executeApproved already verified the id
// is currentOwnerId()) and the exact approved payload, so domain
// validation and audit are identical to the owner calling the tool.
// The WeakSet mark skips the confirm-token step and MCP rate limit:
// the owner's Manage approval IS the confirmation.
const APPROVAL_EXECUTABLE_TOOLS = [
  "create_event", "create_course", "create_quest", "create_category",
  "update_course", "set_course_gate", "set_lesson_gate",
  "delete_module", "create_lesson", "update_lesson", "delete_lesson",
  "delete_course",
] as const;

for (const tool of APPROVAL_EXECUTABLE_TOOLS) {
  registerApprovalExecutor(tool, async ({ actor, payload }) => {
    const caller = await approvalOwnerCaller(actor);
    approvedExecutionCallers.add(caller);
    const { confirm_token: _token, ...input } = payload ?? {};
    const handlers: Record<string, any> = {
      ...staffWriteHandlers, ...classroomWriteHandlers,
    };
    return handlers[tool](caller, input, {});
  });
}
