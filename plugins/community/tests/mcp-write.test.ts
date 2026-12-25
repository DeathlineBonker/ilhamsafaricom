// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  assertClassroomManagerCaller, assertWriteScope,
  gateNeedsOwnerConfirm, isPaidGateTier, tokenScopesFromCtx,
  type Caller,
} from "../src/mcp/guard";
import { normalizeLessonBody } from "../src/classroom";
import { staffReadHandlers } from "../src/mcp/member-read";
import {
  canonicalJson, payloadHash, sensitivePayloadSchemas,
  CONFIRM_TTL_MS, SENSITIVE_ACTIONS,
} from "../src/mcp/sensitive";
import {
  communityTools, writeDestructive, writeSchemas,
} from "../src/mcp/tools";
import {
  classroomWriteHandlers, memberWriteHandlers, staffWriteHandlers,
} from "../src/mcp/write";
import { sensitiveHandlers } from "../src/mcp/sensitive";

const src = (p: string) => readFileSync(p, "utf8");
const writeSrc = () => src("plugins/community/src/mcp/write.ts");
const sensitiveSrc = () => src("plugins/community/src/mcp/sensitive.ts");
const guardSrc = () => src("plugins/community/src/mcp/guard.ts");
// Security reason (mega P2): MCP writes act in the token person's
// role; retained locks pin capability/owner/confirm wiring — the
// security contract. Tool inventory + guard behaviour asserted by
// value; call/capability presence asserted as parsed sets.
const calls = (s: string) => new Set(
  [...s.matchAll(/\b([A-Za-z_]\w*)\(/g)].map((m) => m[1]));
const caps = (s: string) => new Set(
  [...s.matchAll(/callerCan\(c,\s*"([^"]+)"\)/g)].map((m) => m[1]));

const STAGE1 = [
  "create_post", "create_comment", "toggle_like", "rsvp_event",
  "submit_quest", "mark_lesson_done", "update_email_preferences",
];
const STAGE2 = [
  "moderate", "pin_post", "create_event", "create_course",
  "create_quest", "create_category", "create_announcement_draft",
  "upload_asset", "update_community_settings",
  "update_analytics_settings", "payment_order_action",
  "get_community_settings", "get_analytics_settings", "list_payment_orders",
];
const STAGE3 = ["preview_sensitive_action", "confirm_sensitive_action"];
// Kontrak H §3d: no approval polling tools; agent in person's role.
// P0-C classroom staff tools (contract production deploy §P0-C).
const CLASSROOM_READ = ["list_courses_admin", "get_course_admin"];
const CLASSROOM_WRITE = [
  "update_course", "set_course_gate", "set_lesson_gate",
  "create_module", "rename_module", "delete_module",
  "create_lesson", "update_lesson", "delete_lesson", "delete_course",
  "reorder_lessons", "move_lesson", "duplicate_course",
  "duplicate_lesson",
];

describe("mcp write tool declarations (Stages 1-3)", () => {
  test("exactly 7 member + 7 staff + 16 classroom + 2 sensitive tools, merged with reads", () => {
    expect(Object.keys(memberWriteHandlers).sort()).toEqual([...STAGE1].sort());
    expect(Object.keys(staffWriteHandlers).sort()).toEqual([...STAGE2].sort());
    expect(Object.keys(staffReadHandlers).sort()).toEqual([...CLASSROOM_READ].sort());
    expect(Object.keys(classroomWriteHandlers).sort()).toEqual([...CLASSROOM_WRITE].sort());
    expect(Object.keys(sensitiveHandlers).sort()).toEqual([...STAGE3].sort());
    const all = communityTools();
    const tools = all.filter((t) => t.name in writeSchemas);
    expect(tools).toHaveLength(39);
    expect(all).toHaveLength(61); // 22 member reads + 39 above
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.input).toBe(
        writeSchemas[tool.name as keyof typeof writeSchemas]);
      expect(tool.destructive).toBe(
        writeDestructive[tool.name as keyof typeof writeDestructive]);
    }
    // Personal-token door only: the EmDash plugin host registers
    // no community MCP tools/routes (guard against their return).
    const plugin = src("plugins/community/src/plugin.ts");
    for (const hostFn of ["writeRoutes", "memberReadTools",
      "writeTools", "memberReadRoutes", "writePermissions"])
      expect(plugin, hostFn).not.toContain(hostFn);
  });

  test("oauth door: readOnly flags, capability handler decides", () => {
    // No host permission floor: a personal token's scope
    // (read|write) plus the handler capability decide. Handlers
    // enforce active-member / moderation.queue / gate.view /
    // classroom.manage / per-action capability / owner person,
    // with role read from the token person's membership.
    const byName = new Map(communityTools().map((t) => [t.name, t]));
    for (const t of [...STAGE1, ...STAGE2, ...CLASSROOM_WRITE, ...STAGE3])
      expect(byName.get(t)?.readOnly, t).toBe(false);
    for (const t of CLASSROOM_READ)
      expect(byName.get(t)?.readOnly, t).toBe(true);
    const endpoint = src("plugins/community/src/mcp/endpoint.ts");
    expect(calls(endpoint).has("createMcpHandler")).toBe(true);
    expect(/mcp:\$\{scope\}/.test(endpoint)).toBe(true);
  });

  test("destructive flags: publish/hide/confirm true, reversible false", () => {
    for (const t of STAGE1)
      expect(writeDestructive[t as keyof typeof writeDestructive]).toBe(false);
    expect(writeDestructive.moderate).toBe(true);
    expect(writeDestructive.create_event).toBe(true);
    expect(writeDestructive.create_course).toBe(true);
    expect(writeDestructive.create_quest).toBe(true);
    expect(writeDestructive.create_announcement_draft).toBe(true);
    expect(writeDestructive.pin_post).toBe(false);
    // P0-C: admin reads + reversible classroom writes false;
    // gate/status/delete class true.
    for (const t of ["list_courses_admin", "get_course_admin",
      "create_module", "rename_module", "create_lesson",
      "update_lesson", "reorder_lessons", "move_lesson",
      "duplicate_course", "duplicate_lesson"])
      expect(writeDestructive[t as keyof typeof writeDestructive]).toBe(false);
    for (const t of ["update_course", "set_course_gate",
      "set_lesson_gate", "delete_module", "delete_lesson",
      "delete_course"])
      expect(writeDestructive[t as keyof typeof writeDestructive]).toBe(true);
    expect(writeDestructive.create_category).toBe(false);
    // Preview executes ban/mute/broadcast in-role; confirm runs
    // the owner sensitive action. Both destructive-class.
    expect(writeDestructive.preview_sensitive_action).toBe(true);
    expect(writeDestructive.confirm_sensitive_action).toBe(true);
  });

  test("no schema accepts an actor identity input", () => {
    const valid: Record<string, unknown> = {
      create_post: { title: "Hi", body: "x", category_slug: "general" },
      create_comment: { post_id: "p1", body: "x" },
      toggle_like: { target_type: "post", target_id: "p1" },
      rsvp_event: { event_id: "e1", status: "going" },
      submit_quest: { quest_id: "q1", body: "done" },
      mark_lesson_done: { lesson_id: "l1" },
      update_email_preferences: { announcements: false },
      moderate: { action: "approve", target_type: "post", target_id: "p1" },
      pin_post: { post_id: "p1" },
      create_event: { title: "Live", starts_at: "2026-12-20T00:00:00Z", ends_at: "2026-12-20T01:00:00Z" },
      create_course: { title: "Course" },
      create_quest: { title: "Quest" },
      create_category: { label: "Wins" },
      create_announcement_draft: { title: "News", body: "x" },
      list_courses_admin: { status: "draft", page: 1 },
      get_course_admin: { course_id: "c1" },
      update_course: { course_id: "c1", title: "New" },
      set_course_gate: { course_id: "c1", gate_tier: "member", gate_level: 0 },
      set_lesson_gate: { lesson_id: "l1", gate_mode: "inherit" },
      create_module: { course_id: "c1", title: "M" },
      rename_module: { course_id: "c1", module_id: "m1", title: "M2" },
      delete_module: { course_id: "c1", module_id: "m1" },
      create_lesson: { course_id: "c1", title: "L", body: "x" },
      update_lesson: { lesson_id: "l1", title: "L2" },
      delete_lesson: { lesson_id: "l1" },
      delete_course: { course_id: "c1" },
      reorder_lessons: { course_id: "c1", lesson_ids: ["l1", "l2"] },
      move_lesson: { lesson_id: "l1", module_id: null },
      duplicate_course: { course_id: "c1" },
      duplicate_lesson: { lesson_id: "l1" },
      preview_sensitive_action: { action: "revoke_tier", payload: { user_id: "u2" } },
      confirm_sensitive_action: { confirm_token: "a".repeat(64) },
    };
    for (const [tool, input] of Object.entries(valid)) {
      const schema = writeSchemas[tool as keyof typeof writeSchemas];
      expect(schema.safeParse(input).success).toBe(true);
      for (const spoof of ["user_id", "actor_id", "author_id", "actor", "email_members"])
        expect(schema.safeParse({ ...(input as object), [spoof]: "spoof" }).success)
          .toBe(false);
    }
    // Identity comes only from the personal token's person
    // (resolveTokenCaller; guarded in mcp-role.test.ts).
    expect(writeSrc()).not.toContain("input.user_id");
    expect(writeSrc()).not.toContain("input.actor");
  });

  test("draft defaults and announcement no-email are wired", () => {
    const w = writeSrc();
    expect(w).toContain('createEvent({ status: "draft"');
    expect(w).toContain('status: input.status ?? "draft"');
    expect(/suppressEmail:\s*true/.test(w)).toBe(true);
    expect(w).toContain('category_slug: "announcements"');
    expect(src("plugins/community/src/feed.ts"))
      .toContain("!opts.suppressEmail");
    // Member create_post can never email members.
    expect(w).not.toContain("email_members: true");
  });
});

describe("mcp write gates and audit", () => {
  test("member/staff/owner handler gates", () => {
    const g = guardSrc();
    expect(/export function assertStaffCaller/.test(g)).toBe(true);
    // Capability table decides, not raw role predicates (Kontrak D).
    expect(caps(g).has("gate.view")).toBe(true);
    expect(g).not.toContain("isStaffRole(c.role)");
    expect(g).not.toContain("isAdminRole(c.role)");
    expect(/export async function assertOwnerCaller/.test(g)).toBe(true);
    // Owner = explicit owner identity only; role alone never enough.
    expect(calls(g).has("isOwnerPerson")).toBe(true);
    expect(calls(g).has("currentOwnerId")).toBe(true);
    const w = writeSrc();
    expect(calls(w).has("assertActiveMemberCaller")).toBe(true);
    expect(calls(w).has("assertStaffCaller")).toBe(true);
    // Confirm re-checks owner authority (staff confirm forbidden);
    // preview is per-action capability-gated (broadcast staff+,
    // ban/mute staff+moderator, grant/offer owner-only) and
    // branches in-role execute vs owner token; outside role is
    // rejected, never queued (Kontrak H §3d).
    expect(sensitiveSrc().match(/assertOwnerCaller\(c\)/g)).toHaveLength(1);
    expect(calls(sensitiveSrc()).has("assertSensitiveCapability")).toBe(true);
    expect(caps(sensitiveSrc()).has("broadcast")).toBe(true);
    const sensitiveActions = new Set(SENSITIVE_ACTIONS as readonly string[]);
    expect(sensitiveActions.has("ban_member")).toBe(true);
    expect(sensitiveActions.has("mute_member")).toBe(true);
    // Ban/mute capability ids gate the preview (security contract).
    const capIds = new Set([...sensitiveSrc().matchAll(/"([\w.]+)"/g)].map((m) => m[1]));
    expect(capIds.has("member.ban")).toBe(true);
    expect(capIds.has("member.mute")).toBe(true);
    expect(sensitiveSrc()).not.toContain("assertStaffCaller(c)");
    // Owner-only grant copy guarded in mcp-role.test.ts.
    expect(sensitiveSrc()).not.toContain("createApprovalRequest");
  });

  test("every write audit-logs mcp.<tool> with via=mcp", () => {
    const w = writeSrc();
    // via=mcp detail guarded in mcp-role.test.ts.
    expect(/logAdmin\(c\.userId, `mcp\.\$\{tool\}`/.test(w)).toBe(true);
    // 14 stage 1+2 + 14 classroom handlers each audit executed
    // writes; owner delete previews audit via confirmStep.
    expect(w.match(/auditMcp\(c, "/g)).toHaveLength(32);
    expect(/via=mcp preview/.test(w)).toBe(true);
    expect(w).not.toContain("approval_requested");
    // Sensitive: in-role execute, owner preview, confirm audit.
    expect(sensitiveSrc().match(/auditMcp\(c, "/g)).toHaveLength(3);
    expect(sensitiveSrc().match(/auditMcp\(caller, "/g)).toBeNull();
    expect(Object.keys(sensitiveHandlers).sort())
      .toEqual(["confirm_sensitive_action", "preview_sensitive_action"]);
  });

  test("domain reuse: one path for web and MCP", () => {
    const w = writeSrc();
    for (const fn of [
      "createPost(", "createComment(", "toggleLike(", "setRsvp(",
      "submitQuest(", "toggleProgress(", "updatePrefs(", "moderate(",
      "setPinned(", "createEvent(", "createCourse(", "createQuest(",
      "createCategory(",
      // P0-C classroom domain doors (no parallel implementation).
      "updateCourse(", "setGate(", "createModule(", "renameModule(",
      "deleteModule(", "createLesson(", "updateLesson(",
      "deleteLesson(", "deleteCourse(", "moveBefore(",
      "moveLessonModule(", "duplicateCourse(", "duplicateLesson(",
      "listCoursesAdminPage(", "listLessonsAdmin(",
    ]) expect(calls(w + src("plugins/community/src/mcp/member-read.ts"))
      .has(fn.slice(0, -1)), fn).toBe(true);
    const s = sensitiveSrc();
    for (const fn of [
      "assignTier(", "revokeTier(", "setStatus(", "issueSanction(",
      "broadcastAnnouncement(", "upsertOffer(",
    ]) expect(calls(s).has(fn.slice(0, -1)), fn).toBe(true);
  });
});

describe("mcp sensitive two-step confirmation", () => {
  test("schema v30 table: hashed token, expiry, single-use claim", () => {
    const schema = src("plugins/community/src/schema.ts");
    // Schema version pin guarded in d1-a0.test.ts et al.
    const tables = new Set([...schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)]
      .map((m) => m[1]));
    expect(tables.has("community_mcp_confirmations")).toBe(true);
    // Hashed at rest: both hash columns are NOT NULL (security).
    for (const col of ["token_hash", "payload_hash"])
      expect(new RegExp(`${col} TEXT NOT NULL`).test(schema)).toBe(true);
    const s = sensitiveSrc();
    expect(CONFIRM_TTL_MS).toBe(10 * 60 * 1000);
    // One confirmation store in guard.ts, shared with classroom
    // confirm tools; sensitive.ts re-exports the helpers.
    const g = guardSrc();
    expect(calls(g).has("sha256")).toBe(true);
    // Single-use claim guarded in mcp-role.test.ts.
    expect(calls(s).has("issueConfirmation")).toBe(true);
    expect(calls(s).has("claimConfirmation")).toBe(true);
    expect(/row!\.actor_id !== c\.userId/.test(s)).toBe(true);
    expect(s).toContain("payloadHash(action, payload)) !== row!.payload_hash");
    expect([...SENSITIVE_ACTIONS]).toEqual([
      "grant_tier", "revoke_tier", "ban_member", "mute_member",
      "broadcast_announcement", "upsert_plan_offer",
      "export_members", "set_member_role", "refund_order",
    ]);
  });

  test("payload hash is canonical and payload-bound", async () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } }))
      .toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
    const h1 = await payloadHash("grant_tier", { user_id: "u2", tier: "vip" });
    const h2 = await payloadHash("grant_tier", { tier: "vip", user_id: "u2" });
    const h3 = await payloadHash("grant_tier", { user_id: "u3", tier: "vip" });
    const h4 = await payloadHash("revoke_tier", { user_id: "u2", tier: "vip" });
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).not.toBe(h4);
  });

  test("per-action payload validation", () => {
    const g = sensitivePayloadSchemas.grant_tier;
    // Paid grant without explicit duration is rejected; null=lifetime ok.
    expect(g.safeParse({ user_id: "u2", tier: "premium" }).success).toBe(false);
    expect(g.safeParse({ user_id: "u2", tier: "premium", duration_days: null }).success).toBe(true);
    expect(g.safeParse({ user_id: "u2", tier: "vip", duration_days: 365 }).success).toBe(true);
    expect(sensitivePayloadSchemas.ban_member
      .safeParse({ user_id: "u2" }).success).toBe(false); // reason required
    expect(sensitivePayloadSchemas.ban_member
      .safeParse({ user_id: "u2", reason: "spam" }).success).toBe(true);
    expect(sensitivePayloadSchemas.mute_member
      .safeParse({ user_id: "u2", duration_hours: 2, reason: "x" }).success).toBe(false);
    expect(sensitivePayloadSchemas.mute_member
      .safeParse({ user_id: "u2", duration_hours: 24, reason: "x" }).success).toBe(true);
    expect(sensitivePayloadSchemas.upsert_plan_offer
      .safeParse({ tier: "premium", duration_days: 90, price_idr: 1000 }).success).toBe(false);
    expect(sensitivePayloadSchemas.upsert_plan_offer
      .safeParse({ tier: "premium", duration_days: 30, price_idr: 1000 }).success).toBe(true);
    expect(sensitivePayloadSchemas.upsert_plan_offer
      .safeParse({ tier: "standard", duration_days: 30, price_idr: 1000 }).success).toBe(false);
    const b = sensitivePayloadSchemas.broadcast_announcement;
    expect(b.safeParse({ post_id: "p1" }).success).toBe(true);
    expect(b.safeParse({ title: "News", body: "x" }).success).toBe(true);
    expect(b.safeParse({ post_id: "p1", title: "News" }).success).toBe(false);
    // Target user_id is allowed in payloads; actor spoof keys are not.
    expect(sensitivePayloadSchemas.revoke_tier
      .safeParse({ user_id: "u2", actor_id: "spoof" }).success).toBe(false);
  });
});

describe("mcp token-scope defense", () => {
  test("endpoint always supplies the oauth grant scope", () => {
    expect(tokenScopesFromCtx(
      { tokenScopes: ["mcp:read"] })).toEqual(["mcp:read"]);
    expect(tokenScopesFromCtx(
      { tokenScopes: ["mcp:write"] })).toEqual(["mcp:write"]);
    expect(tokenScopesFromCtx(null)).toBeNull();
    const endpoint = src("plugins/community/src/mcp/endpoint.ts");
    expect(endpoint).toContain("tokenScopes: [`mcp:${scope}`]");
    // Read-scoped tokens are also refused write tools at the door,
    // before any handler runs.
    expect(endpoint).toContain('scope === "write" || (t.readOnly && !t.privilegedRead)');
  });

  test("mcp:read blocks every write level; mcp:write passes", () => {
    // Personal tokens carry community:write (all levels, handler
    // capability decides member vs staff vs owner) or
    // community:read (never writes, even for the owner).
    for (const level of ["member", "staff", "owner"] as const) {
      expect(() => assertWriteScope(
        { tokenScopes: ["mcp:write"] }, level)).not.toThrow();
      expect(() => assertWriteScope(
        { tokenScopes: ["mcp:read"] }, level)).toThrow();
    }
  });
});

describe("mcp classroom Editor tools (P0-C)", () => {
  test("classroom manager gate: Editor 40+ or owner person; Author/Contributor refused", async () => {
    const fakeDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => ({ owner_user_id: "owner1" }),
        }),
      }),
    } as never;
    const caller = (role: number, personId = "u1") =>
      ({ role, personId, userId: personId } as Caller);
    await expect(assertClassroomManagerCaller(caller(40), fakeDb)).resolves.toBeUndefined();
    await expect(assertClassroomManagerCaller(caller(50), fakeDb)).resolves.toBeUndefined();
    await expect(assertClassroomManagerCaller(caller(10, "owner1"), fakeDb)).resolves.toBeUndefined();
    await expect(assertClassroomManagerCaller(caller(30), fakeDb))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(assertClassroomManagerCaller(caller(20), fakeDb))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("paid/level gate is the owner-confirm class; free/member/inherit is staff", () => {
    expect(isPaidGateTier("premium")).toBe(true);
    expect(isPaidGateTier("vip")).toBe(true);
    expect(isPaidGateTier("member")).toBe(false);
    expect(isPaidGateTier("free")).toBe(false);
    expect(gateNeedsOwnerConfirm({ gate_tier: "premium", gate_level: 0 })).toBe(true);
    expect(gateNeedsOwnerConfirm({ gate_tier: "vip", gate_level: 0 })).toBe(true);
    expect(gateNeedsOwnerConfirm({ gate_tier: "member", gate_level: 3 })).toBe(true);
    expect(gateNeedsOwnerConfirm({ gate_tier: "free", gate_level: 0 })).toBe(false);
    expect(gateNeedsOwnerConfirm({ gate_tier: "member", gate_level: 0 })).toBe(false);
    // Inherit carries no gate of its own.
    expect(gateNeedsOwnerConfirm(
      { gate_tier: null, gate_level: 0, gate_mode: "inherit" })).toBe(false);
  });

  test("staff rejected for owner-class, before any token exists", () => {
    const w = writeSrc();
    const step = w.slice(w.indexOf("async function confirmStep"));
    // Authority check precedes token issue/claim: staff never
    // receive a confirm token and are never queued for approval.
    expect(step.indexOf("isOwnerCaller(c)"))
      .toBeLessThan(step.indexOf("issueConfirmation("));
    expect(step.indexOf("isOwnerCaller(c)"))
      .toBeLessThan(step.indexOf("claimClassroomConfirmation("));
    expect(step).not.toContain("createApprovalRequest");
    // ownerOnly ordering + rejected-not-queued in mcp-role.test.ts.
    // Staff free/member delete executes directly; only the owner
    // confirms a delete (destructive-owner brake).
    // Staff-direct return guarded in mcp-role.test.ts.
    // Current OR new paid/level gate triggers owner class on both
    // gate tools (removing a paid gate is also a business decision).
    expect(w).toContain("gateNeedsOwnerConfirm(existing)");
    expect(w).toContain("gateNeedsOwnerConfirm(lessonEffectiveGate(found))");
    // Publish/unpublish transition on a paid-gated course.
    expect(w).toContain("statusChange && gateNeedsOwnerConfirm(existing)");
    // Every classroom write goes through the classroom gate (Editor
    // 40+ / owner) + write rate limit; remaining staff writes keep
    // staffGate except moderate (Stage 5: moderation.queue so
    // assigned moderators can moderate their category); admin
    // reads re-check classroom.manage.
    expect(w.match(/await classroomGate\(c, ctx\)/g)).toHaveLength(1 + 14);
    expect(w.match(/await staffGate\(c, ctx\)/g)).toHaveLength(5);
    expect(w).toContain("assertClassroomManagerCaller(c)");
    const mr = src("plugins/community/src/mcp/member-read.ts");
    expect(mr.match(/await assertClassroomManagerCaller\(c\)/g)).toHaveLength(2);
    expect(mr).toContain("listCoursesAdminPage(");
    expect(mr).toContain("listLessonsAdmin(");
  });

  test("delete tools: owner confirms, staff in-role direct; module ungroups", () => {
    const w = writeSrc();
    // confirmStep wired to exactly the 3 deletes: mcp-role.test.ts.
    expect(w).toContain("they become ungrouped in the same course");
    expect(w).toContain("lessons_ungrouped");
    const tools = new Map(communityTools().map((t) => [t.name, t]));
    expect(tools.get("delete_module")?.description).toContain("NOT deleted");
    expect(tools.get("delete_course")?.description).toContain("confirm_token");
    // Duplicate course is draft; lesson has no draft status and the
    // tool says so instead of claiming one.
    expect(w).toContain('status: "draft"');
    expect(tools.get("duplicate_lesson")?.description)
      .toContain("no draft status");
  });

  test("gate schemas require a complete gate (no silent level reset)", () => {
    const course = writeSchemas.set_course_gate;
    expect(course.safeParse(
      { course_id: "c1", gate_tier: "premium", gate_level: 0 }).success)
      .toBe(true);
    expect(course.safeParse(
      { course_id: "c1", gate_tier: "premium" }).success).toBe(false);
    const lesson = writeSchemas.set_lesson_gate;
    expect(lesson.safeParse(
      { lesson_id: "l1", gate_mode: "inherit" }).success).toBe(true);
    expect(lesson.safeParse(
      { lesson_id: "l1", gate_mode: "inherit", gate_tier: "free" }).success)
      .toBe(false);
    expect(lesson.safeParse(
      { lesson_id: "l1", gate_tier: "free" }).success).toBe(false);
    expect(writeSchemas.create_lesson.safeParse(
      { course_id: "c1", title: "L", gate_tier: "vip" }).success)
      .toBe(false);
    expect(writeSchemas.create_lesson.safeParse(
      { course_id: "c1", title: "L", gate_tier: "vip", gate_level: 0 })
      .success).toBe(true);
    expect(writeSchemas.update_lesson.safeParse(
      { lesson_id: "l1" }).success).toBe(false);
    expect(writeSchemas.update_course.safeParse(
      { course_id: "c1" }).success).toBe(false);
    expect(writeSchemas.move_lesson.safeParse(
      { lesson_id: "l1" }).success).toBe(false);
    expect(writeSchemas.reorder_lessons.safeParse(
      { course_id: "c1", lesson_ids: ["l1", "l1"] }).success).toBe(false);
    expect(writeSchemas.list_courses_admin.safeParse(
      { status: "archived" }).success).toBe(false);
    expect(writeSchemas.list_courses_admin.safeParse(
      { status: "draft", tier: "premium", page_size: 100 }).success)
      .toBe(true);
  });

  test("invalid Portable Text is an error, never an empty lesson body", () => {
    // Domain door the handlers validate through before any write.
    expect(() => normalizeLessonBody("not json", undefined)).toThrow();
    expect(() => normalizeLessonBody(
      JSON.stringify([{ _type: "nope", _key: "k1" }]), undefined)).toThrow();
    const valid = normalizeLessonBody(JSON.stringify([{
      _type: "block", _key: "k1", style: "normal", markDefs: [],
      children: [{ _type: "span", _key: "s1", text: "Halo", marks: [] }],
    }]), undefined);
    expect(valid.body).toContain("Halo");
    const w = writeSrc();
    expect(w).toContain("assertLessonPtValid(input)");
    expect(w).toContain('fail("INVALID_INPUT"');
    // Omitted body_pt on update merges the stored body (no wipe).
    expect(w).toContain("getLessonBody(found.lesson.id)");
  });

  test("reorder is exact-set + idempotent shape; move validates module", () => {
    const w = writeSrc();
    expect(w).toContain("lesson_ids must list every lesson of the course exactly once");
    // Reverse placement before successor = exact final order.
    expect(w).toContain("for (let i = wanted.length - 1; i >= 0; i--)");
    expect(w).toContain("before_lesson_id is in a different module");
    expect(w).toContain("requireModule(");
  });
});

describe("batch2 email preferences: two toggles only", () => {
  const schema = writeSchemas.update_email_preferences;
  const toolsSrc = () => src("plugins/community/src/mcp/tools.ts");
  const readSrc = () => src("plugins/community/src/mcp/member-read.ts");

  test("schema accepts daily_summary/announcements, rejects legacy+admin", () => {
    expect(schema.safeParse({ daily_summary: false }).success).toBe(true);
    expect(schema.safeParse({ announcements: false }).success).toBe(true);
    expect(schema.safeParse({ daily_summary: true, announcements: false }).success).toBe(true);
    // Mandatory email has no off switch: every legacy/admin/
    // mandatory-shaped key is rejected by strict(), not stripped.
    for (const bad of [
      { admin_alerts: false }, { admin_reports: false },
      { admin_queue: false }, { admin_payments: false },
      { admin_quests: false }, { admin_system: false },
      { category_subs: [] }, { email_all: false },
      { quests: false }, { events: false }, { comments: false },
      { level_up: false }, { welcome: false },
      { mandatory: false }, { transactional: false },
      { daily_summary: false, admin_alerts: false },
      { reason: "only a reason" }, {},
    ]) expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  test("no admin strip left; handlers return the two toggles as-is", () => {
    for (const [name, text] of [["tools", toolsSrc()], ["read", readSrc()],
      ["write", writeSrc()]] as const)
      for (const k of ["admin_alerts", "admin_reports", "admin_queue",
        "admin_payments", "admin_quests", "admin_system",
        "category_subs", "email_all"])
        expect(text, `${name}:${k}`).not.toContain(k);
    const w = writeSrc();
    expect(w).toContain("patch.daily_summary = input.daily_summary");
    expect(w).toContain("patch.announcements = input.announcements");
    expect(w).not.toContain('startsWith("admin_")');
    expect(readSrc()).toContain("email_preferences: prefs");
    // Descriptions name the two toggles + locked mandatory mail.
    const byName = new Map(communityTools().map((t) => [t.name, t]));
    for (const name of ["get_email_preferences", "update_email_preferences"]) {
      const d = byName.get(name)?.description ?? "";
      expect(d, name).toContain("daily_summary");
      expect(d, name).toContain("announcements");
      expect(d, name).toContain("cannot be turned off");
    }
  });
});
