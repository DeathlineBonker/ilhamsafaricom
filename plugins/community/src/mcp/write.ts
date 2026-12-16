// MCP write tools, Stage 1 (member, acts as self) + Stage 2 (staff).
// Thin handlers over the same domain functions the web UI calls, so
// gates, quotas, moderation verdicts, sanctions, and rate limits are
// identical on both surfaces. Identity comes only from ctx.user via
// resolveCaller (guard.ts); no tool accepts an actor user_id. Plain
// body text is converted to Portable Text inside the domain layer
// (normalizeRichBody); body_pt may be supplied instead/as well.
// Every write is audit-logged as mcp.<tool> with detail via=mcp.
import { actorContext } from "../admin-team";
import { getLessonWithCourse, listLessons, toggleProgress, createCourse } from "../classroom";
import { updatePrefs } from "../email";
import { createEvent, setRsvp } from "../events";
import {
  createCategory, createComment, createPost, listCategories, moderate,
  setPinned, toggleLike,
} from "../feed";
import { createQuest, submitQuest } from "../gamification";
import { currentOwnerId, logAdmin } from "../store";
import {
  assertActiveMemberCaller, assertStaffCaller, assertWriteScope, fail,
  type Caller,
} from "./guard";
import { checkRateLimit, getEnv, type RateLimitKind } from "../ratelimit";

/** One audit entry per MCP write, member tools included. */
export async function auditMcp(
  c: Caller, tool: string, target: string, reason = "",
): Promise<void> {
  await logAdmin(c.userId, `mcp.${tool}`, target, "via=mcp", reason);
}

const reasonOf = (input: any) => String(input?.reason ?? "");

/** Access-gate authority mirrors the Manage routes: staff create
 *  content, but deciding who may access it (paid tier / level gate /
 *  read-only category) is owner-only. MCP must not bypass that. */
async function assertGateAuthority(
  c: Caller,
  gate: { gate_tier?: string; gate_level?: number; required_tier?: string; gate_read_only?: boolean },
): Promise<void> {
  const tierGate = gate.gate_tier && gate.gate_tier !== "free" && gate.gate_tier !== "member";
  const paidTier = gate.required_tier && gate.required_tier !== "standard";
  if (!tierGate && !paidTier && !(gate.gate_level ?? 0) && !gate.gate_read_only) return;
  if (c.userId !== (await currentOwnerId()))
    fail("FORBIDDEN", "Only the community owner can set access gates.");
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
  assertWriteScope(ctx, "staff");
  assertStaffCaller(c);
  await rateGate(c);
}

// ---------- Stage 1: member writes (permission content:create) ----------

export const memberWriteHandlers = {
  async create_post(c: Caller, input: any, ctx: any) {
    await memberGate(c, ctx);
    // No email_members here: broadcasting to members is the Stage 3
    // owner-confirmed action, never a side effect of a member post.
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

// ---------- Stage 2: staff writes (permission plugins:manage) ----------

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
    await assertGateAuthority(c, input);
    const { reason: _reason, ...fields } = input;
    const out = await createEvent({ status: "draft", ...fields } as never);
    await auditMcp(c, "create_event", `event:${out.id}`, reasonOf(input));
    return { ok: true, ...out, status: input.status ?? "draft" };
  },

  async create_course(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    await assertGateAuthority(c, input);
    const out = await createCourse({
      title: input.title,
      description: input.description ?? "",
      description_pt: input.description_pt,
      required_tier: input.required_tier ?? "standard",
      cover_url: input.cover_url ?? "",
      status: input.status ?? "draft",
    });
    await auditMcp(c, "create_course", `course:${out.id}`, reasonOf(input));
    return { ok: true, ...out, status: input.status ?? "draft" };
  },

  async create_quest(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    await assertGateAuthority(c, input);
    const { reason: _reason, ...fields } = input;
    const out = await createQuest({ status: "draft", ...fields } as never);
    await auditMcp(c, "create_quest", `quest:${out.id}`, reasonOf(input));
    return { ok: true, ...out, status: input.status ?? "draft" };
  },

  async create_category(c: Caller, input: any, ctx: any) {
    await staffGate(c, ctx);
    await assertGateAuthority(c, input);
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
    // to members is broadcast_announcement (Stage 3, owner-confirmed).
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
