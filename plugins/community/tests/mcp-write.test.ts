// @ts-ignore bun:test types are supplied by Bun.
import { afterAll, describe, expect, mock, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import {
  assertClassroomManagerCaller, assertWriteScope,
  gateNeedsOwnerConfirm, isPaidGateTier, tokenScopesFromCtx,
  type Caller,
} from "../src/mcp/guard";
import { normalizeLessonBody } from "../src/classroom";
import {
  memberReadHandlers, staffReadHandlers,
} from "../src/mcp/member-read";
import {
  __resetSchemaReadyForTests, ensureSchema,
} from "../src/schema";
import {
  canonicalJson, payloadHash, sensitivePayloadSchemas,
  CONFIRM_TTL_MS, SENSITIVE_ACTIONS,
} from "../src/mcp/sensitive";
import {
  communityTools, memberReadSchemas, writeDestructive, writeSchemas,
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
  "submit_quest", "withdraw_quest_submission",
  "mark_lesson_done", "update_email_preferences",
  // Fase 10 member parity.
  "edit_post", "delete_post", "edit_comment", "delete_comment",
  "report_content", "pin_comment", "mark_notification_read",
  "mark_notifications_read", "update_my_profile",
  "revoke_connected_agent",
];
const STAGE2 = [
  "moderate", "pin_post", "create_event", "update_event",
  "delete_event", "create_course",
  "create_quest", "update_quest", "delete_quest",
  "reorder_quest", "review_quest_submission",
  "create_category", "rename_category",
  "reorder_category", "delete_category", "set_category_slowmode",
  "bulk_moderate", "dismiss_review_signal", "set_review_status",
  "requeue_email_outbox", "cleanup_orphan_uploads",
  "publish_announcement",
  "upload_asset", "update_community_settings",
  "update_analytics_settings", "get_analytics_report",
  "send_analytics_test_event", "payment_order_action",
  "get_community_settings", "get_analytics_settings", "list_payment_orders",
  // Fase 9 payment desk complete.
  "get_payment_order_audit", "check_payments",
  "test_payment_connection", "get_cashier_settings",
  "update_cashier_settings", "get_payment_proof",
  // Fase 6 members admin.
  "list_members_admin", "get_member_admin", "list_team_admin",
  "set_member_trusted", "reinstate_member",
  // Fase 7 plans/invites/access matrix.
  "list_plans_admin", "list_invites", "create_invite",
  "revoke_invite", "resend_invite", "list_access_resources",
  "set_resource_gate",
];
const STAGE3 = ["preview_sensitive_action", "confirm_sensitive_action"];
// Kontrak H §3d: no approval polling tools; agent in person's role.
// P0-C classroom staff tools (contract production deploy §P0-C) +
// Fase 2 operator parity: staff reads (classroom admin reads,
// resource search, category admin list) are privileged reads —
// readOnly annotation, write-scoped token, handler gate decides.
const STAFF_READ = [
  "list_courses_admin", "get_course_admin",
  "search_resources", "list_categories_admin",
  "list_events_admin", "get_event_admin",
  "list_quests_admin", "get_quest_admin", "list_quest_submissions",
  "list_moderation_queue", "list_hidden_content",
  "get_overview_stats", "list_admin_log", "list_reviews_admin",
  "get_email_outbox_status",
];
const CLASSROOM_WRITE = [
  "update_course", "set_course_gate", "set_lesson_gate",
  "set_module_gate",
  "create_module", "rename_module", "delete_module",
  "create_lesson", "update_lesson", "delete_lesson", "delete_course",
  "reorder_lessons", "move_lesson", "move_course", "move_module",
  "bulk_courses", "duplicate_course", "duplicate_lesson",
];

describe("mcp write tool declarations (Stages 1-3)", () => {
  test("exactly 18 member + 36 staff + 15 staff-read + 18 classroom + 2 sensitive tools, merged with reads", () => {
    expect(Object.keys(memberWriteHandlers).sort()).toEqual([...STAGE1].sort());
    expect(Object.keys(staffWriteHandlers).sort()).toEqual([...STAGE2].sort());
    expect(Object.keys(staffReadHandlers).sort()).toEqual([...STAFF_READ].sort());
    expect(Object.keys(classroomWriteHandlers).sort()).toEqual([...CLASSROOM_WRITE].sort());
    expect(Object.keys(sensitiveHandlers).sort()).toEqual([...STAGE3].sort());
    // Fase 5: 12 new tools on top of Fase 4; Fase 6: 5 members
    // admin tools; Fase 7: 7 plans/invites/access tools; Fase 8:
    // analytics report + test event.
    const all = communityTools();
    const tools = all.filter((t) => t.name in writeSchemas);
    expect(tools).toHaveLength(102);
    expect(Object.keys(writeSchemas)).toHaveLength(102);
    expect(Object.keys(writeSchemas).sort()).toEqual(
      [...STAGE1, ...STAGE2, ...STAFF_READ, ...CLASSROOM_WRITE, ...STAGE3].sort());
    expect(Object.keys(writeDestructive).sort())
      .toEqual(Object.keys(writeSchemas).sort());
    expect(all).toHaveLength(126); // 24 member reads + 102 above
    // Capability mirror for the Fase 2 tools: category admin is
    // staff (gate.view); resource search + classroom writes are
    // classroom.manage, same as their handlers.
    const byName = new Map(all.map((t) => [t.name, t]));
    for (const t of ["rename_category", "reorder_category",
      "delete_category", "list_categories_admin"])
      expect(byName.get(t)?.requires, t).toBe("gate.view");
    for (const t of ["search_resources", "set_module_gate",
      "move_course", "move_module", "bulk_courses"])
      expect(byName.get(t)?.requires, t).toBe("classroom.manage");
    // Fase 4 capability rows: events classroom.manage, quest
    // CRUD quest.manage, quest reads/review quest.review.
    for (const t of ["create_event", "list_events_admin",
      "get_event_admin", "update_event", "delete_event"])
      expect(byName.get(t)?.requires, t).toBe("classroom.manage");
    for (const t of ["create_quest", "update_quest",
      "delete_quest", "reorder_quest"])
      expect(byName.get(t)?.requires, t).toBe("quest.manage");
    for (const t of ["list_quests_admin", "get_quest_admin",
      "list_quest_submissions", "review_quest_submission"])
      expect(byName.get(t)?.requires, t).toBe("quest.review");
    expect(byName.get("withdraw_quest_submission")?.requires)
      .toBeNull();
    // Fase 5 capability rows: moderation reads/bulk/signal are
    // moderation.queue, overview/log/reviews/slowmode/cleanup
    // team gate.view, email outbox owner-only.
    for (const t of ["list_moderation_queue", "list_hidden_content",
      "bulk_moderate", "dismiss_review_signal"])
      expect(byName.get(t)?.requires, t).toBe("moderation.queue");
    for (const t of ["get_overview_stats", "list_admin_log",
      "list_reviews_admin", "set_category_slowmode",
      "set_review_status", "cleanup_orphan_uploads"])
      expect(byName.get(t)?.requires, t).toBe("gate.view");
    for (const t of ["get_email_outbox_status",
      "requeue_email_outbox"])
      expect(byName.get(t)?.requires, t).toBe("owner");
    // Fase 7 capability row: plans/invites/access is gate.view.
    for (const t of ["list_plans_admin", "list_invites",
      "create_invite", "revoke_invite", "resend_invite",
      "list_access_resources", "set_resource_gate"])
      expect(byName.get(t)?.requires, t).toBe("gate.view");
    // Fase 8 capability row: analytics report/test owner-only.
    for (const t of ["get_analytics_settings",
      "update_analytics_settings", "get_analytics_report",
      "send_analytics_test_event"])
      expect(byName.get(t)?.requires, t).toBe("owner");
    // Fase 6 capability row: members admin is member.manage.
    for (const t of ["list_members_admin", "get_member_admin",
      "list_team_admin", "set_member_trusted", "reinstate_member"])
      expect(byName.get(t)?.requires, t).toBe("member.manage");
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
    // Staff reads mutate nothing but are privileged: a read-scoped
    // token never reaches drafts/resource search/category admin.
    for (const t of STAFF_READ) {
      expect(byName.get(t)?.readOnly, t).toBe(true);
      expect(byName.get(t)?.privilegedRead, t).toBe(true);
    }
    const endpoint = src("plugins/community/src/mcp/endpoint.ts");
    expect(calls(endpoint).has("createMcpHandler")).toBe(true);
    expect(/mcp:\$\{scope\}/.test(endpoint)).toBe(true);
  });

  test("destructive flags: publish/hide/confirm true, reversible false", () => {
    // Fase 10: member delete/revoke are destructive-class, the
    // rest of member parity stays reversible.
    for (const t of STAGE1)
      expect(writeDestructive[t as keyof typeof writeDestructive], t)
        .toBe(["delete_post", "delete_comment",
          "revoke_connected_agent"].includes(t));
    expect(writeDestructive.moderate).toBe(true);
    expect(writeDestructive.create_event).toBe(true);
    expect(writeDestructive.create_course).toBe(true);
    expect(writeDestructive.create_quest).toBe(true);
    expect(writeDestructive.publish_announcement).toBe(true);
    expect(writeDestructive.pin_post).toBe(false);
    // P0-C + Fase 2: admin reads + reversible classroom/category
    // writes false; gate/status/delete/bulk class true.
    for (const t of ["list_courses_admin", "get_course_admin",
      "search_resources", "list_categories_admin",
      "list_events_admin", "get_event_admin",
      "list_quests_admin", "get_quest_admin",
      "list_quest_submissions", "reorder_quest",
      "withdraw_quest_submission",
      "create_module", "rename_module", "create_lesson",
      "update_lesson", "reorder_lessons", "move_lesson",
      "move_course", "move_module",
      "duplicate_course", "duplicate_lesson",
      "rename_category", "reorder_category",
      "upload_asset", "get_community_settings",
      "get_analytics_settings", "get_analytics_report",
      "list_payment_orders", "get_payment_order_audit",
      "test_payment_connection", "get_cashier_settings",
      "get_payment_proof"])
      expect(writeDestructive[t as keyof typeof writeDestructive], t).toBe(false);
    for (const t of ["update_course", "set_course_gate",
      "set_lesson_gate", "set_module_gate", "delete_module",
      "delete_lesson", "delete_course", "bulk_courses",
      "delete_category", "update_event", "delete_event",
      "update_quest", "delete_quest", "review_quest_submission",
      "update_community_settings",
      "update_analytics_settings", "send_analytics_test_event",
      "payment_order_action", "check_payments",
      "update_cashier_settings"])
      expect(writeDestructive[t as keyof typeof writeDestructive], t).toBe(true);
    expect(writeDestructive.create_category).toBe(false);
    // Exact destructive set: a new tool cannot silently land in
    // the wrong class.
    expect(Object.entries(writeDestructive)
      .filter(([, v]) => v).map(([k]) => k).sort()).toEqual([
      "moderate", "create_event", "create_course", "create_quest",
      "update_event", "delete_event", "update_quest",
      "delete_quest", "review_quest_submission",
      "publish_announcement", "update_course", "set_course_gate",
      "set_lesson_gate", "delete_module", "delete_lesson",
      "delete_course", "set_module_gate", "bulk_courses",
      "delete_category", "bulk_moderate", "set_review_status",
      "cleanup_orphan_uploads", "revoke_invite", "resend_invite",
      "set_resource_gate", "update_community_settings",
      "update_analytics_settings", "send_analytics_test_event",
      "payment_order_action", "check_payments",
      "update_cashier_settings",
      "preview_sensitive_action", "confirm_sensitive_action",
      "delete_post", "delete_comment", "revoke_connected_agent",
    ].sort());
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
      edit_post: { post_id: "p1", title: "Hi 2", body: "y" },
      delete_post: { post_id: "p1" },
      edit_comment: { comment_id: "c1", body: "y" },
      delete_comment: { comment_id: "c1" },
      report_content: { target_type: "post", target_id: "p1",
        reason_code: "spam" },
      pin_comment: { post_id: "p1", comment_id: "c1" },
      mark_notification_read: { notification_id: "n1" },
      mark_notifications_read: {},
      update_my_profile: { bio: "Halo", avatar_url: null },
      revoke_connected_agent: { agent_id: "g1" },
      moderate: { action: "approve", target_type: "post", target_id: "p1" },
      pin_post: { post_id: "p1" },
      create_event: { title: "Live", starts_at: "2026-12-20T00:00:00Z", ends_at: "2026-12-20T01:00:00Z" },
      create_course: {
        title: "Course", outcome: "Bisa praktik",
        prerequisite_course_id: "c0", bloom: "apply",
        category_ids: ["cat1"],
      },
      create_quest: { title: "Quest", sort_order: 3,
        related_course_id: "c1", bloom: "apply",
        category_ids: ["cat1"] },
      list_events_admin: { page: 1 },
      get_event_admin: { event_id: "e1" },
      update_event: { event_id: "e1", title: "Live 2",
        gate_tier: "member", gate_level: 0, capacity: null },
      delete_event: { event_id: "e1" },
      list_quests_admin: { page: 1 },
      get_quest_admin: { quest_id: "q1" },
      list_quest_submissions: { page: 1 },
      update_quest: { quest_id: "q1", points: 25,
        related_course_id: null, bloom: null, category_ids: [] },
      delete_quest: { quest_id: "q1" },
      reorder_quest: { quest_id: "q1", direction: "up" },
      review_quest_submission: { submission_id: "s1",
        decision: "rejected", review_note: "Coba lagi" },
      withdraw_quest_submission: { submission_id: "s1" },
      set_category_slowmode: { category_id: "cat1", slowmode_seconds: 300 },
      list_moderation_queue: { page: 1 },
      list_hidden_content: { page: 1 },
      bulk_moderate: { action: "hide",
        items: [{ target_type: "post", target_id: "p1" }] },
      dismiss_review_signal: { signal_id: "sig1" },
      get_overview_stats: {},
      list_admin_log: { page: 1, filter: "mcp." },
      list_reviews_admin: { page: 1 },
      set_review_status: { review_id: "r1", status: "hidden" },
      get_email_outbox_status: { community_held_page: 1 },
      requeue_email_outbox: { scope: "community" },
      cleanup_orphan_uploads: { dry_run: true },
      create_category: { label: "Wins", kind: "course" },
      rename_category: { category_id: "cat1", label: "Wins 2" },
      reorder_category: { category_id: "cat1", direction: "up" },
      delete_category: { category_id: "cat1" },
      publish_announcement: { title: "News", body: "x" },
      upload_asset: {
        filename: "a.png", mime: "image/png", data_base64: "aGVsbG8=",
      },
      update_community_settings: { name: "Self Dev Quest" },
      update_analytics_settings: { settings: { ga4Id: "G-TEST1", metaToken: null } },
      get_analytics_report: { days: 30 },
      send_analytics_test_event: {},
      payment_order_action: { action: "mark-paid", order_id: "o1" },
      get_community_settings: {},
      get_analytics_settings: {},
      list_payment_orders: { status: "pending", seller: "community", page: 1 },
      get_payment_order_audit: { order_id: "o1", page: 1 },
      check_payments: {},
      test_payment_connection: {},
      get_cashier_settings: {},
      update_cashier_settings: { settings: { apiToken: null } },
      get_payment_proof: { order_id: "o1" },
      list_courses_admin: {
        status: "draft", search: "quest", topic_id: "cat1", page: 1,
      },
      get_course_admin: { course_id: "c1", search: "intro" },
      search_resources: { search: "quest", limit: 20 },
      list_categories_admin: {
        kind: "course", search: "top", page: 1, page_size: 50,
      },
      update_course: {
        course_id: "c1", title: "New", outcome: "Hasil",
        prerequisite_course_id: null, bloom: null, category_ids: [],
      },
      set_course_gate: { course_id: "c1", gate_tier: "member", gate_level: 0 },
      set_lesson_gate: { lesson_id: "l1", gate_mode: "inherit" },
      set_module_gate: { course_id: "c1", module_id: "m1", gate_mode: "inherit" },
      create_module: { course_id: "c1", title: "M" },
      rename_module: { course_id: "c1", module_id: "m1", title: "M2" },
      delete_module: { course_id: "c1", module_id: "m1" },
      create_lesson: { course_id: "c1", title: "L", body: "x", bloom: "understand" },
      update_lesson: { lesson_id: "l1", title: "L2", bloom: null },
      delete_lesson: { lesson_id: "l1" },
      delete_course: { course_id: "c1" },
      reorder_lessons: { course_id: "c1", lesson_ids: ["l1", "l2"] },
      move_lesson: { lesson_id: "l1", module_id: null },
      move_course: { course_id: "c1", before_course_id: null },
      move_module: { course_id: "c1", module_id: "m1", before_module_id: "m2" },
      bulk_courses: { course_ids: ["c1", "c2"], action: "publish" },
      duplicate_course: { course_id: "c1" },
      duplicate_lesson: { lesson_id: "l1" },
      list_members_admin: { search: "mem", status: "active", page: 1 },
      get_member_admin: { member_id: "u2" },
      list_team_admin: {},
      set_member_trusted: { member_id: "u2", trusted: true },
      reinstate_member: { member_id: "u2" },
      list_plans_admin: {},
      list_invites: { status: "active", tier: "standard", page: 1 },
      create_invite: { tier: "standard", max_uses: 5,
        expires_days: 7 },
      revoke_invite: { invite_id: "inv1" },
      resend_invite: { invite_id: "inv1" },
      list_access_resources: { group: "quest", page: 1,
        page_size: 50, q: "quest" },
      set_resource_gate: { kind: "category", id: "cat1",
        gate_tier: "premium", gate_level: 0,
        gate_read_only: true },
      preview_sensitive_action: { action: "revoke_tier", payload: { user_id: "u2" } },
      confirm_sensitive_action: { confirm_token: "a".repeat(64) },
    };
    // Every write schema is spoof-probed: a new tool without a
    // valid example here fails this equality, never slips past.
    expect(Object.keys(valid).sort())
      .toEqual(Object.keys(writeSchemas).sort());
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

  test("Fase 2 taxonomy/bloom/category-kind/topic/search/share schemas", () => {
    const ok = (s: { safeParse: (v: unknown) => { success: boolean } },
      v: unknown) => s.safeParse(v).success;
    // Category label max 60 (was 40), kind feed/course/quest;
    // course/quest topics are labels only and take no gate fields.
    for (const kind of ["feed", "course", "quest"])
      expect(ok(writeSchemas.create_category,
        { label: "x".repeat(60), kind }), kind).toBe(true);
    expect(ok(writeSchemas.create_category,
      { label: "x".repeat(61) })).toBe(false);
    expect(ok(writeSchemas.create_category,
      { label: "Wins", kind: "topic" })).toBe(false);
    expect(ok(writeSchemas.create_category,
      { label: "Wins", kind: "feed", gate_tier: "member", gate_level: 0 }))
      .toBe(true);
    for (const gate of [{ gate_tier: "member" }, { gate_level: 0 },
      { gate_read_only: true }])
      for (const kind of ["course", "quest"])
        expect(ok(writeSchemas.create_category,
          { label: "Wins", kind, ...gate }), `${kind}:${Object.keys(gate)}`)
          .toBe(false);
    expect(ok(writeSchemas.rename_category,
      { category_id: "cat1", label: "x".repeat(60) })).toBe(true);
    expect(ok(writeSchemas.rename_category,
      { category_id: "cat1", label: "x".repeat(61) })).toBe(false);
    expect(ok(writeSchemas.reorder_category,
      { category_id: "cat1", direction: "down" })).toBe(true);
    expect(ok(writeSchemas.reorder_category,
      { category_id: "cat1", direction: "first" })).toBe(false);
    expect(ok(writeSchemas.delete_category,
      { category_id: "cat1", confirm_token: "a".repeat(32) })).toBe(true);
    expect(ok(writeSchemas.delete_category,
      { category_id: "cat1", confirm_token: "short" })).toBe(false);
    // Bloom: the six rules.ts levels, nullable (null clears),
    // never a free string; on course create/update + lesson
    // create/update alike.
    for (const bloom of ["remember", "understand", "apply",
      "analyze", "evaluate", "create", null]) {
      expect(ok(writeSchemas.create_course,
        { title: "C", bloom }), String(bloom)).toBe(true);
      expect(ok(writeSchemas.create_lesson,
        { course_id: "c1", title: "L", bloom }), String(bloom)).toBe(true);
    }
    expect(ok(writeSchemas.create_course,
      { title: "C", bloom: "mastery" })).toBe(false);
    expect(ok(writeSchemas.update_course,
      { course_id: "c1", bloom: "mastery" })).toBe(false);
    expect(ok(writeSchemas.create_lesson,
      { course_id: "c1", title: "L", bloom: "mastery" })).toBe(false);
    expect(ok(writeSchemas.update_lesson,
      { lesson_id: "l1", bloom: "mastery" })).toBe(false);
    // Taxonomy-only updates satisfy at-least-one-field (explicit
    // null/[] clears, omitted keeps): no silent no-op update.
    for (const patch of [{ bloom: null }, { category_ids: [] },
      { prerequisite_course_id: null }, { outcome: "" }])
      expect(ok(writeSchemas.update_course,
        { course_id: "c1", ...patch }), JSON.stringify(patch)).toBe(true);
    expect(ok(writeSchemas.update_lesson,
      { lesson_id: "l1", bloom: null })).toBe(true);
    // Teaser (Fase 3): three modes + null on course/lesson alike,
    // junk rejected, teaser-only update satisfies at-least-one.
    for (const teaser_mode of ["first_paragraph", "percent_30", "none", null]) {
      expect(ok(writeSchemas.create_course,
        { title: "C", teaser_mode }), String(teaser_mode)).toBe(true);
      expect(ok(writeSchemas.create_lesson,
        { course_id: "c1", title: "L", teaser_mode }), String(teaser_mode)).toBe(true);
    }
    expect(ok(writeSchemas.create_course,
      { title: "C", teaser_mode: "half" })).toBe(false);
    expect(ok(writeSchemas.update_course,
      { course_id: "c1", teaser_mode: "none" })).toBe(true);
    expect(ok(writeSchemas.update_lesson,
      { lesson_id: "l1", teaser_mode: null })).toBe(true);
    // Outcome max 300, topic ids max 20.
    expect(ok(writeSchemas.create_course,
      { title: "C", outcome: "x".repeat(300) })).toBe(true);
    expect(ok(writeSchemas.create_course,
      { title: "C", outcome: "x".repeat(301) })).toBe(false);
    expect(ok(writeSchemas.create_course, { title: "C",
      category_ids: Array.from({ length: 20 }, (_, i) => `cat${i}`) }))
      .toBe(true);
    expect(ok(writeSchemas.create_course, { title: "C",
      category_ids: Array.from({ length: 21 }, (_, i) => `cat${i}`) }))
      .toBe(false);
    // Topic/search filters: admin course list filters topic
    // server-side; course admin searches lessons; both bounded.
    expect(ok(writeSchemas.list_courses_admin,
      { topic_id: "cat1", search: "x".repeat(120) })).toBe(true);
    expect(ok(writeSchemas.list_courses_admin,
      { search: "x".repeat(121) })).toBe(false);
    expect(ok(writeSchemas.get_course_admin,
      { course_id: "c1", search: "x".repeat(120) })).toBe(true);
    expect(ok(writeSchemas.get_course_admin,
      { course_id: "c1", search: "x".repeat(121) })).toBe(false);
    expect(ok(writeSchemas.search_resources, {})).toBe(true);
    expect(ok(writeSchemas.search_resources,
      { search: "x".repeat(120), limit: 50 })).toBe(true);
    expect(ok(writeSchemas.search_resources, { limit: 51 })).toBe(false);
    expect(ok(writeSchemas.search_resources, { limit: 0 })).toBe(false);
    // Staff reads take no reason (same as the other admin reads).
    expect(ok(writeSchemas.search_resources, { reason: "x" })).toBe(false);
    expect(ok(writeSchemas.list_categories_admin, { reason: "x" })).toBe(false);
    expect(ok(writeSchemas.list_categories_admin,
      { kind: "quest", page_size: 100 })).toBe(true);
    expect(ok(writeSchemas.list_categories_admin,
      { kind: "topic" })).toBe(false);
    expect(ok(writeSchemas.list_categories_admin,
      { page_size: 101 })).toBe(false);
    // Module gate: complete gate or inherit alone, like lesson;
    // apply_to_children rides a gate change.
    expect(ok(writeSchemas.set_module_gate, { course_id: "c1",
      module_id: "m1", gate_tier: "member", gate_level: 0,
      apply_to_children: true })).toBe(true);
    expect(ok(writeSchemas.set_module_gate, { course_id: "c1",
      module_id: "m1", gate_mode: "inherit", gate_tier: "member" }))
      .toBe(false);
    expect(ok(writeSchemas.set_module_gate, { course_id: "c1",
      module_id: "m1", gate_tier: "member" })).toBe(false);
    // Moves: before_* is required-but-nullable (null = end), so
    // an omitted target can never silently mean "move to end".
    expect(ok(writeSchemas.move_course, { course_id: "c1" })).toBe(false);
    expect(ok(writeSchemas.move_course,
      { course_id: "c1", before_course_id: "c2" })).toBe(true);
    expect(ok(writeSchemas.move_module,
      { course_id: "c1", module_id: "m1" })).toBe(false);
    expect(ok(writeSchemas.move_module, { course_id: "c1",
      module_id: "m1", before_module_id: null })).toBe(true);
    // Bulk: 1-100 explicit unique ids, publish/unpublish/delete
    // only (no refund-shaped action smuggled into bulk).
    for (const action of ["publish", "unpublish", "delete"])
      expect(ok(writeSchemas.bulk_courses,
        { course_ids: ["c1"], action }), action).toBe(true);
    expect(ok(writeSchemas.bulk_courses,
      { course_ids: [], action: "delete" })).toBe(false);
    expect(ok(writeSchemas.bulk_courses,
      { course_ids: ["c1", "c1"], action: "delete" })).toBe(false);
    expect(ok(writeSchemas.bulk_courses, { action: "delete",
      course_ids: Array.from({ length: 101 }, (_, i) => `c${i}`) }))
      .toBe(false);
    expect(ok(writeSchemas.bulk_courses,
      { course_ids: ["c1"], action: "refund" })).toBe(false);
    // Share link: module needs id + course_id, lesson/post/course
    // need id, community needs none; actor spoof rejected.
    const share = memberReadSchemas.get_share_link;
    expect(ok(share, { target_type: "community" })).toBe(true);
    for (const target_type of ["post", "course", "lesson"])
      expect(ok(share, { target_type, id: "x1" }), target_type).toBe(true);
    expect(ok(share, { target_type: "module", id: "m1" })).toBe(false);
    expect(ok(share,
      { target_type: "module", id: "m1", course_id: "c1" })).toBe(true);
    expect(ok(share,
      { target_type: "module", course_id: "c1" })).toBe(false);
    expect(ok(share,
      { target_type: "lesson", course_id: "c1" })).toBe(false);
    expect(ok(share, { target_type: "event", id: "e1" })).toBe(false);
    expect(ok(share,
      { target_type: "course", id: "c1", user_id: "spoof" })).toBe(false);
  });

  test("draft defaults and announcement no-email are wired", () => {
    const w = writeSrc();
    // Fase 4: event/quest create ride the Manage door with the
    // draft default in the body, never a direct domain writer.
    expect(w).not.toContain("createEvent(");
    expect(w).not.toContain("createQuest(");
    expect(w.match(/action: "create", status: "draft"/g))
      .toHaveLength(2);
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
    // 8 member + 33 staff writes (43 staff handlers minus the 3
    // settings/payment reads, 3 Fase 6 members reads, 3 Fase 7
    // plans/invites/matrix reads and the Fase 8 analytics report
    // read) + 18
    // classroom handlers each audit
    // executed writes; owner delete/bulk previews audit via
    // confirmStep; Fase 5 cleanup audits dry-run, preview, and
    // delete (3 calls for 1 tool). Staff reads audit nothing.
    expect(w.match(/auditMcp\(c, "/g)).toHaveLength(73);
    const audited = [...w.matchAll(/auditMcp\(c, "([^"]+)"/g)]
      .map((m) => m[1]);
    expect([...audited].sort()).toEqual([
      ...STAGE1,
      ...STAGE2.filter((t) => !["get_community_settings",
        "get_analytics_settings", "get_analytics_report",
        "list_payment_orders", "get_payment_order_audit",
        "test_payment_connection", "get_cashier_settings",
        "get_payment_proof",
        "list_members_admin", "get_member_admin",
        "list_team_admin", "list_plans_admin", "list_invites",
        "list_access_resources"].includes(t)),
      ...CLASSROOM_WRITE,
      // Fase 5 cleanup audits dry-run + preview + delete.
      "cleanup_orphan_uploads", "cleanup_orphan_uploads",
    ].sort());
    expect(new Set(audited).size).toBe(audited.length - 2);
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
    const mr = src("plugins/community/src/mcp/member-read.ts");
    for (const fn of [
      "createPost(", "createComment(", "toggleLike(", "setRsvp(",
      "submitQuest(", "withdrawQuest(", "toggleProgress(",
      "updatePrefs(", "moderate(",
      "setPinned(", "createCourse(",
      // Fase 2/4 writes go through the one Manage door
      // (manageCategory/manageDoor -> handleManageRoute in
      // guard.ts), never a direct/parallel writer.
      "manageCategory(", "manageDoor(", "findCategory(",
      "assertCourseTaxonomy(",
      // P0-C + Fase 2 classroom domain doors (no parallel
      // implementation): setGate covers course/lesson/module
      // gates, moveBefore covers lesson/course/module moves.
      "updateCourse(", "setGate(", "createModule(", "renameModule(",
      "deleteModule(", "createLesson(", "updateLesson(",
      "deleteLesson(", "deleteCourse(", "moveBefore(",
      "moveLessonModule(", "duplicateCourse(", "duplicateLesson(",
      "bulkCourses(", "searchResources(",
      "listCoursesAdminPage(", "listLessonsAdmin(",
      // Share links resolve through the one path builders.
      "coursePath(", "modulePath(", "lessonPath(",
    ]) expect(calls(w + mr).has(fn.slice(0, -1)), fn).toBe(true);
    // The old direct writers are dead in MCP write: category,
    // event, and quest creation all ride the Manage door.
    expect(calls(w).has("createCategory")).toBe(false);
    expect(calls(w).has("createEvent")).toBe(false);
    expect(calls(w).has("createQuest")).toBe(false);
    expect(calls(guardSrc()).has("handleManageRoute")).toBe(true);
    // Taxonomy fields forward to the domain doors as-is
    // (undefined keeps, explicit null/[] clears).
    for (const field of ["outcome: input.outcome",
      "prerequisite_course_id: input.prerequisite_course_id",
      "bloom: input.bloom", "category_ids: input.category_ids"])
      expect(w.includes(field), field).toBe(true);
    // Topic filter + resource search + category admin list ride
    // the same server doors as Manage.
    expect(mr.includes("topic_id: input.topic_id")).toBe(true);
    expect(mr.includes('manageDoor(c, "categories"')).toBe(true);
    expect(w.includes('manageDoor(c, "categories"')).toBe(true);
    expect(w.includes('manageDoor(c, "events"')).toBe(true);
    expect(w.includes('manageDoor(c, "quests"')).toBe(true);
    expect(w.includes('manageDoor(c, "members"')).toBe(true);
    expect(w.includes('manageDoor(c, "tiers"')).toBe(true);
    expect(w.includes('manageDoor(c, "invites"')).toBe(true);
    expect(w.includes('manageDoor(c, "resources"')).toBe(true);
    expect(sensitiveSrc().includes('manageDoor(c, "tiers"')).toBe(true);
    expect(sensitiveSrc().includes('manageDoor(c, "invites"')).toBe(true);
    expect(sensitiveSrc().includes('manageDoor(c, "resources"')).toBe(true);
    const s = sensitiveSrc();
    for (const fn of [
      "assignTier(", "setStatus(", "issueSanction(",
      "broadcastAnnouncement(", "upsertOffer(",
    ]) expect(calls(s).has(fn.slice(0, -1)), fn).toBe(true);
    // Fase 2 disatukan: revoke_tier is assign Standard immediate,
    // no second revoke semantics in the MCP door.
    expect(calls(s).has("revokeTier")).toBe(false);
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
      "remove_member", "bulk_members", "transfer_owner",
      "set_category_moderator", "sanction_member", "lift_sanction",
      "update_plan_tier", "delete_plan_offer",
      "set_member_override", "create_paid_invite",
      "bulk_revoke_invites", "bulk_set_resource_gate",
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
    // Fase 7 payloads: at-least-one tier change, benefit limits,
    // explicit paid-invite duration, classroom kinds refused in
    // bulk resource gate, complete gate required.
    const ut = sensitivePayloadSchemas.update_plan_tier;
    expect(ut.safeParse({ slot: "premium", reason: "x" }).success)
      .toBe(false);
    expect(ut.safeParse({ slot: "premium", active: false,
      reason: "x" }).success).toBe(true);
    expect(ut.safeParse({ slot: "premium",
      benefits: Array(9).fill("line").join("\n"),
      reason: "x" }).success).toBe(false);
    expect(ut.safeParse({ slot: "premium",
      benefit_hidden: ["courses", "bogus"],
      reason: "x" }).success).toBe(false);
    const pi = sensitivePayloadSchemas.create_paid_invite;
    expect(pi.safeParse({ tier: "premium", reason: "x" }).success)
      .toBe(false); // duration required, no silent lifetime
    expect(pi.safeParse({ tier: "premium", duration_days: null,
      reason: "x" }).success).toBe(true);
    expect(pi.safeParse({ tier: "standard", duration_days: 30,
      reason: "x" }).success).toBe(false);
    const bg = sensitivePayloadSchemas.bulk_set_resource_gate;
    for (const kind of ["course", "module", "lesson"])
      expect(bg.safeParse({ items: [{ kind, id: "x1" }],
        gate_tier: "member", gate_level: 0, reason: "x" }).success,
        kind).toBe(false);
    expect(bg.safeParse({ items: [{ kind: "quest", id: "x1" }],
      gate_tier: "free", reason: "x" }).success).toBe(false);
    expect(bg.safeParse({ items: [{ kind: "post", id: "x1" }],
      gate_tier: null, reason: "x" }).success).toBe(true);
    expect(bg.safeParse({ items: [{ kind: "quest", id: "x1" }],
      gate_tier: null, reason: "x" }).success).toBe(false);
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
    // assigned moderators can moderate their category) and the 9
    // Fase 2/8 settings/analytics/payment/upload handlers, which inline the
    // same staff+scope+rate triple; admin reads re-check their
    // handler gate (classroom.manage, category admin staff).
    expect(w.match(/await classroomGate\(c, ctx\)/g)).toHaveLength(1 + 18);
    // pin + create/rename/reorder/delete category +
    // announcement + Fase 5 slowmode/review-status/requeue/
    // cleanup. Fase 4 event/quest tools ride capabilityGate
    // (classroom.manage/quest.manage/quest.review), not staffGate;
    // moderate/bulk/signal ride moderationGate.
    expect(w.match(/await staffGate\(c, ctx\)/g)).toHaveLength(10);
    expect(w.match(/await moderationGate\(c, ctx\)/g)).toHaveLength(3);
    expect(w.match(/await capabilityGate\(c, ctx,/g)).toHaveLength(20);
    expect(w.match(
      /assertStaffCaller\(c\); assertWriteScope\(ctx, "staff"\); await rateGate\(c\);/g))
      .toHaveLength(14);
    expect(w).toContain("assertClassroomManagerCaller(c)");
    const mr = src("plugins/community/src/mcp/member-read.ts");
    // list_courses_admin + get_course_admin + search_resources.
    expect(mr.match(/await assertClassroomManagerCaller\(c\)/g)).toHaveLength(3);
    // list_categories_admin + Fase 5 overview/log/reviews/outbox
    // reads are staff (gate.view), not classroom.
    expect(mr.match(/assertStaffCaller\(c\)/g)).toHaveLength(5);
    expect(mr).toContain("listCoursesAdminPage(");
    expect(mr).toContain("listLessonsAdmin(");
    // Fase 2 owner-class: module gate (effective/new/apply-overwrite),
    // bulk touching a paid/level course, deleting a gated or
    // read-only category — staff rejected, never queued.
    expect(w.includes("effectiveGate([course, mod])")).toBe(true);
    expect(w.includes("gateSetNeedsOwnerConfirm(l)")).toBe(true);
    expect(w.includes(
      "courses.some((course) => gateNeedsOwnerConfirm(course))")).toBe(true);
    expect(w.includes(
      "gateNeedsOwnerConfirm(existing)\n      || !!existing.gate_read_only")).toBe(true);
  });

  test("delete tools: owner confirms, staff in-role direct; module ungroups", () => {
    const w = writeSrc();
    // confirmStep wired to exactly the 3 classroom deletes +
    // delete_category + bulk_courses (owner confirms every bulk
    // action, publish/unpublish included).
    const confirmTools = [...w.matchAll(/confirmStep\(c, "([^"]+)"/g)]
      .map((m) => m[1]);
    expect([...confirmTools].sort()).toEqual([
      "bulk_courses", "delete_category", "delete_course",
      "delete_event", "delete_lesson", "delete_module",
      "delete_quest",
    ].sort());
    expect(w.includes("they become ungrouped in the same course")).toBe(true);
    expect(w.includes("lessons_ungrouped")).toBe(true);
    const tools = new Map(communityTools().map((t) => [t.name, t]));
    expect(tools.get("delete_module")?.description).toContain("NOT deleted");
    expect(tools.get("delete_course")?.description).toContain("confirm_token");
    expect(tools.get("delete_category")?.description).toContain("confirm_token");
    expect(tools.get("bulk_courses")?.description).toContain("confirm_token");
    // Module gate is owner-direct, no confirm step.
    expect(tools.get("set_module_gate")?.description)
      .toContain("without a confirm step");
    // Duplicate course is draft; lesson has no draft status and the
    // tool says so instead of claiming one.
    expect(w.includes('status: "draft"')).toBe(true);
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
    expect(w.includes("assertLessonPtValid(input)")).toBe(true);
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
    // Fase 2 moves: self-move rejected, before-module must be in
    // the same course, both ride the one moveBefore door.
    expect(w.includes("before_course_id cannot be the course itself")).toBe(true);
    expect(w.includes("before_module_id cannot be the module itself")).toBe(true);
    expect(w.includes("requireModule(course.id, beforeId)")).toBe(true);
    expect(w.includes('moveBefore("course", course.id, beforeId)')).toBe(true);
    expect(w.includes('moveBefore("module", mod.id, beforeId, course.id)')).toBe(true);
    // Bulk resolves every id before executing (no partial bulk),
    // then one domain call.
    expect(w.includes(
      "for (const id of ids) courses.push(await requireCourse(id))")).toBe(true);
    expect(w.includes("bulkCourses(ids, input.action)")).toBe(true);
    // Category reorder reports moved honestly (edge = no-op).
    expect(w.includes("moved: indexAfter !== indexBefore")).toBe(true);
  });
});

describe("email preferences: recap + announcements only", () => {
  const schema = writeSchemas.update_email_preferences;
  const toolsSrc = () => src("plugins/community/src/mcp/tools.ts");
  const readSrc = () => src("plugins/community/src/mcp/member-read.ts");

  test("schema accepts recap/announcements/checklist, rejects legacy+admin", () => {
    expect(schema.safeParse({ recap_enabled: false }).success).toBe(true);
    expect(schema.safeParse({ announcements: false }).success).toBe(true);
    expect(schema.safeParse({ recap_enabled: true, announcements: false }).success).toBe(true);
    expect(schema.safeParse({ recap_excluded_category_ids: ["cat-1"] }).success).toBe(true);
    expect(schema.safeParse({ recap_excluded_category_ids: [] }).success).toBe(true);
    // Every legacy/admin/transactional-shaped key is rejected by
    // strict(), not stripped.
    for (const bad of [
      { admin_alerts: false }, { admin_reports: false },
      { admin_queue: false }, { admin_payments: false },
      { admin_quests: false }, { admin_system: false },
      { category_subs: [] }, { email_all: false },
      { quests: false }, { events: false }, { comments: false },
      { level_up: false }, { welcome: false },
      { mandatory: false }, { transactional: false },
      { daily_summary: false },
      { recap_enabled: false, admin_alerts: false },
      { reason: "only a reason" }, {},
    ]) expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  test("no admin strip left; handlers pass recap prefs as-is", () => {
    for (const [name, text] of [["tools", toolsSrc()], ["read", readSrc()],
      ["write", writeSrc()]] as const)
      for (const k of ["admin_alerts", "admin_reports", "admin_queue",
        "admin_payments", "admin_quests", "admin_system",
        "category_subs", "email_all"])
        expect(text, `${name}:${k}`).not.toContain(k);
    const w = writeSrc();
    expect(w).toContain("patch.recap_enabled = input.recap_enabled");
    expect(w).toContain("patch.recap_excluded_category_ids = input.recap_excluded_category_ids");
    expect(w).toContain("patch.announcements = input.announcements");
    expect(w).not.toContain('startsWith("admin_")');
    expect(readSrc()).toContain("email_preferences: prefs");
    // Descriptions name the recap prefs, no mandatory-mail text.
    const byName = new Map(communityTools().map((t) => [t.name, t]));
    for (const name of ["get_email_preferences", "update_email_preferences"]) {
      const d = byName.get(name)?.description ?? "";
      expect(d, name).toContain("recap_enabled");
      expect(d, name).toContain("recap_excluded_category_ids");
      expect(d, name).toContain("announcements");
      expect(d, name).not.toContain("mandatory");
    }
  });
});

// ---------- Fase 4 behavior: real SQLite as D1 ----------
// Handler maps are typed by their narrowest signature; the
// runtime door always passes (caller, input, ctx).
const W = staffWriteHandlers as any;
const SR = staffReadHandlers as any;
const MR = memberReadHandlers as any;
const MW = memberWriteHandlers as any;

// Handlers run against the real schema + Manage doors; only the
// Workers env binding is mocked (DB + rate-limit stub), the same
// fixture shape as mcp-stage5-member.test.ts.
const envHolder: { db: any; media: any } = { db: null, media: null };
mock.module("virtual:emdash/env", () => ({
  env: new Proxy({}, {
    get: (_t, key) => key === "DB" ? envHolder.db
      : key === "MEDIA" ? envHolder.media
      : String(key).startsWith("RL_")
        ? { limit: async () => ({ success: true }) } : undefined,
  }),
}));
afterAll(() => {
  envHolder.db = null;
  __resetSchemaReadyForTests();
});

function d1(db: any): any {
  return {
    prepare(query: string) {
      let binds: unknown[] = [];
      const stmt: any = {
        bind: (...v: unknown[]) => { binds = v; return stmt; },
        first: async () => db.query(query).get(...binds) ?? null,
        all: async () => ({ results: db.query(query).all(...binds) }),
        run: async () => {
          const r = db.query(query).run(...binds);
          return { meta: { changes: r.changes } };
        },
      };
      return stmt;
    },
  };
}

async function freshDb() {
  const raw = new Database(":memory:");
  envHolder.db = d1(raw);
  // Empty media bucket stub (Fase 5 orphan cleanup scans it).
  envHolder.media = {
    list: async () => ({ objects: [], truncated: false }),
    delete: async () => {},
  };
  __resetSchemaReadyForTests();
  await ensureSchema(envHolder.db);
  const now = new Date().toISOString();
  const member = (personId: string, role = "member") =>
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, role, ba_user_id)
      VALUES (?, 'sdq', ?, ?, 'active', ?, ?, ?)`)
      .run(`sdq:${personId}`, personId, `${personId}@example.com`,
        now, role, `ba:${personId}`);
  member("owner1"); member("ed", "editor"); member("mod", "moderator");
  member("mem"); member("mem2");
  raw.query("UPDATE community SET owner_user_id = 'owner1' WHERE id = 'sdq'")
    .run();
  const caller = (personId: string, role: number): Caller => ({
    userId: personId, personId, role, staff: role >= 20,
    community: {
      id: "sdq", slug: "sdq", name: "Self Dev Quest", description: "",
      visibility: "public", cover_url: "", join_mode: "open",
      moderation_default: "first_time", post_min_level: 0,
      comment_min_level: 0, leaderboard_min_level: 0,
      owner_user_id: "owner1",
    },
    status: "active", activeMember: true,
    gate: {
      activeMember: true, tier: "standard", tier_expires_at: null,
      points: 0, level: 1, overrides: new Set(), read_only: false,
      pending_tier: null, pending_starts_at: null,
    },
  } as Caller);
  return {
    raw,
    owner: caller("owner1", 50), ed: caller("ed", 40),
    mod: caller("mod", 20), mem: caller("mem", 10),
    mem2: caller("mem2", 10),
    ctx: { tokenScopes: ["mcp:write"] },
  };
}
const isoDays = (days: number) =>
  new Date(Date.now() + days * 86400000).toISOString();
const forbidden = { code: "FORBIDDEN" };

describe("operator Fase 4 events behavior (real DB)", () => {
  test("draft admin-only, merge update keeps fields, publish, gate owner-only", async () => {
    const { ed, mod, mem, owner, ctx } = await freshDb();
    const created: any = await W.create_event(ed, {
      title: "Live Q&A", description: "Bawa pertanyaan",
      starts_at: isoDays(7), ends_at: isoDays(7.04),
      location: "Online", join_url: "https://meet.example/secret",
      capacity: 30,
    }, ctx);
    expect(created.status).toBe("draft");
    expect(created.event.join_url).toBe("https://meet.example/secret");
    const id = created.id;
    // Draft visible to editor admin list, invisible to members.
    const adminList: any = await SR
      .list_events_admin(ed, {}, ctx);
    expect(adminList.events.map((e: any) => e.id)).toContain(id);
    const memberList: any = await MR
      .list_events(mem, {}, ctx);
    expect(memberList.events.map((e: any) => e.id)).not.toContain(id);
    await expect(MR.get_event(mem, { event_id: id }, ctx))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    // Moderator: no event create/admin read/update/delete.
    await expect(W.create_event(mod, {
      title: "X", starts_at: isoDays(1), ends_at: isoDays(1.04),
    }, ctx)).rejects.toMatchObject(forbidden);
    await expect(SR.list_events_admin(mod, {}, ctx))
      .rejects.toMatchObject(forbidden);
    await expect(W.update_event(mod,
      { event_id: id, title: "Y" }, ctx)).rejects.toMatchObject(forbidden);
    await expect(W.delete_event(mod,
      { event_id: id }, ctx)).rejects.toMatchObject(forbidden);
    // Merge-before-update: title only keeps the rest.
    const updated: any = await W.update_event(ed,
      { event_id: id, title: "Live Q&A 2" }, ctx);
    expect(updated.event).toMatchObject({
      title: "Live Q&A 2", location: "Online",
      join_url: "https://meet.example/secret", capacity: 30,
      status: "draft", description: "Bawa pertanyaan",
    });
    // Gate change is owner-only; editor rejected, owner proceeds.
    await expect(W.update_event(ed, {
      event_id: id, gate_tier: "premium", gate_level: 0,
    }, ctx)).rejects.toMatchObject(forbidden);
    const gated: any = await W.update_event(owner, {
      event_id: id, gate_tier: "premium", gate_level: 0,
      status: "published",
    }, ctx);
    expect(gated.event.gate_tier).toBe("premium");
    expect(gated.event.status).toBe("published");
    // Editor edits other fields of the paid event directly.
    const retitled: any = await W.update_event(ed,
      { event_id: id, title: "Live Q&A 3" }, ctx);
    expect(retitled.event.gate_tier).toBe("premium");
    // Capacity null clears to unlimited.
    const uncapped: any = await W.update_event(ed,
      { event_id: id, capacity: null }, ctx);
    expect(uncapped.event.capacity).toBeNull();
    await expect(W.update_event(ed,
      { event_id: "missing", title: "Z" }, ctx))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("delete: editor direct even paid, owner confirms first", async () => {
    const { ed, owner, ctx, raw } = await freshDb();
    const paid: any = await W.create_event(owner, {
      title: "Paid Live", starts_at: isoDays(3), ends_at: isoDays(3.04),
      gate_tier: "premium", gate_level: 0, status: "published",
    }, ctx);
    const deleted: any = await W.delete_event(ed,
      { event_id: paid.id }, ctx);
    expect(deleted).toMatchObject({ executed: true, deleted: true });
    await expect(SR.get_event_admin(ed,
      { event_id: paid.id }, ctx))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    // Owner: preview deletes nothing, confirm executes.
    const own: any = await W.create_event(owner, {
      title: "Owner Live", starts_at: isoDays(4), ends_at: isoDays(4.04),
    }, ctx);
    const preview: any = await W.delete_event(owner,
      { event_id: own.id }, ctx);
    expect(preview.executed).toBe(false);
    expect(preview.requires_confirmation).toBe(true);
    const still: any = await SR.get_event_admin(owner,
      { event_id: own.id }, ctx);
    expect(still.event.id).toBe(own.id);
    const done: any = await W.delete_event(owner, {
      event_id: own.id, confirm_token: preview.confirm_token,
    }, ctx);
    expect(done).toMatchObject({ executed: true, deleted: true });
    const audits = raw.query(
      "SELECT action FROM community_admin_log WHERE action LIKE 'mcp.%'")
      .all() as { action: string }[];
    expect(audits.map((a) => a.action)).toContain("mcp.delete_event");
    expect(audits.map((a) => a.action)).toContain("mcp.create_event");
  });
});

describe("operator Fase 4 quests behavior (real DB)", () => {
  test("complete create, draft admin-only, merge + clears, moderator CRUD refused", async () => {
    const { ed, mod, mem, ctx } = await freshDb();
    const course: any = await W.create_course(ed,
      { title: "Fokus" }, ctx);
    const catOut: any = await W.create_category(ed,
      { label: "Disiplin", kind: "quest" }, ctx);
    const topic = catOut.categories.find(
      (c: any) => c.label === "Disiplin");
    const created: any = await W.create_quest(ed, {
      title: "Quest Fokus", description: "Kerjakan 25 menit",
      points: 25, sort_order: 5, related_course_id: course.id,
      bloom: "apply", category_ids: [topic.id],
    }, ctx);
    expect(created.status).toBe("draft");
    expect(created.quest).toMatchObject({
      title: "Quest Fokus", points: 25, sort_order: 5,
      related_course_id: course.id, bloom: "apply",
    });
    expect(created.quest.topics.map((t: any) => t.id)).toEqual([topic.id]);
    const id = created.id;
    // Draft: admin list (moderator included) yes, member list no.
    const adminList: any = await SR
      .list_quests_admin(mod, {}, ctx);
    expect(adminList.quests.map((q: any) => q.id)).toContain(id);
    const memberList: any = await MR
      .list_quests(mem, {}, ctx);
    expect(memberList.quests.map((q: any) => q.id)).not.toContain(id);
    await expect(SR.list_quests_admin(mem, {}, ctx))
      .rejects.toMatchObject(forbidden);
    // Moderator CRUD refused at the handler, review door open.
    await expect(W.create_quest(mod,
      { title: "X" }, ctx)).rejects.toMatchObject(forbidden);
    await expect(W.update_quest(mod,
      { quest_id: id, title: "Y" }, ctx)).rejects.toMatchObject(forbidden);
    await expect(W.delete_quest(mod,
      { quest_id: id }, ctx)).rejects.toMatchObject(forbidden);
    await expect(W.reorder_quest(mod,
      { quest_id: id, direction: "up" }, ctx))
      .rejects.toMatchObject(forbidden);
    // Merge: points only keeps title/bloom/topics/related/sort.
    const updated: any = await W.update_quest(ed,
      { quest_id: id, points: 30 }, ctx);
    expect(updated.quest).toMatchObject({
      title: "Quest Fokus", points: 30, sort_order: 5,
      related_course_id: course.id, bloom: "apply",
    });
    expect(updated.quest.topics).toHaveLength(1);
    // Explicit clears clear; publish in the same call.
    const cleared: any = await W.update_quest(ed, {
      quest_id: id, related_course_id: null, bloom: null,
      category_ids: [], status: "published",
    }, ctx);
    expect(cleared.quest).toMatchObject({
      related_course_id: null, bloom: null, topics: [],
      status: "published", points: 30,
    });
    const memberAfter: any = await MR
      .list_quests(mem, {}, ctx);
    expect(memberAfter.quests.map((q: any) => q.id)).toContain(id);
  });

  test("reorder swaps neighbour, edge is honest no-op", async () => {
    const { ed, ctx } = await freshDb();
    const ids: string[] = [];
    for (const [i, title] of ["A", "B", "C"].entries()) {
      const out: any = await W.create_quest(ed,
        { title, sort_order: (i + 1) * 10 }, ctx);
      ids.push(out.id);
    }
    const edge: any = await W.reorder_quest(ed,
      { quest_id: ids[0], direction: "up" }, ctx);
    expect(edge.moved).toBe(false);
    expect(edge.quest_ids).toEqual(ids);
    const moved: any = await W.reorder_quest(ed,
      { quest_id: ids[1], direction: "up" }, ctx);
    expect(moved.moved).toBe(true);
    expect(moved.quest_ids).toEqual([ids[1], ids[0], ids[2]]);
    const list: any = await SR
      .list_quests_admin(ed, {}, ctx);
    expect(list.quests.map((q: any) => q.id))
      .toEqual([ids[1], ids[0], ids[2]]);
    const down: any = await W.reorder_quest(ed,
      { quest_id: ids[1], direction: "down" }, ctx);
    expect(down.moved).toBe(true);
    expect(down.quest_ids).toEqual(ids);
    await expect(W.reorder_quest(ed,
      { quest_id: "missing", direction: "up" }, ctx))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("delete quest: editor direct, owner confirms", async () => {
    const { ed, owner, ctx } = await freshDb();
    const a: any = await W.create_quest(ed,
      { title: "Hapus A" }, ctx);
    const deleted: any = await W.delete_quest(ed,
      { quest_id: a.id }, ctx);
    expect(deleted).toMatchObject({ executed: true, deleted: true });
    const b: any = await W.create_quest(owner,
      { title: "Hapus B" }, ctx);
    const preview: any = await W.delete_quest(owner,
      { quest_id: b.id }, ctx);
    expect(preview.executed).toBe(false);
    const done: any = await W.delete_quest(owner, {
      quest_id: b.id, confirm_token: preview.confirm_token,
    }, ctx);
    expect(done).toMatchObject({ executed: true, deleted: true });
    await expect(SR.get_quest_admin(ed,
      { quest_id: b.id }, ctx))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("review queue, withdraw own pending only, approve/reject, no self-review", async () => {
    const { ed, mod, mem, mem2, ctx, raw } = await freshDb();
    const quest: any = await W.create_quest(ed,
      { title: "Quest Review", points: 15, status: "published" }, ctx);
    const sub: any = await MW.submit_quest(mem,
      { quest_id: quest.id, body: "Selesai 25 menit" }, ctx);
    expect(sub.status).toBe("pending");
    // Queue: moderator sees it with parsed body; member cannot.
    const queue: any = await SR
      .list_quest_submissions(mod, {}, ctx);
    expect(queue.status).toBe("pending");
    expect(queue.total).toBe(1);
    expect(queue.submissions[0]).toMatchObject({
      id: sub.id, quest_id: quest.id, user_id: "mem",
      status: "pending",
    });
    expect(queue.submissions[0].body_pt).not.toBeNull();
    await expect(SR.list_quest_submissions(mem, {}, ctx))
      .rejects.toMatchObject(forbidden);
    // Withdraw: another member cannot, the owner can.
    await expect(MW.withdraw_quest_submission(mem2,
      { submission_id: sub.id }, ctx))
      .rejects.toMatchObject({ code: "CONFLICT" });
    const withdrawn: any = await memberWriteHandlers
      .withdraw_quest_submission(mem, { submission_id: sub.id }, ctx);
    expect(withdrawn).toMatchObject({ executed: true, withdrawn: true });
    const empty: any = await SR
      .list_quest_submissions(mod, {}, ctx);
    expect(empty.total).toBe(0);
    // Resubmit, moderator rejects with a note.
    const sub2: any = await MW.submit_quest(mem,
      { quest_id: quest.id, body: "Coba lagi" }, ctx);
    const rejected: any = await staffWriteHandlers
      .review_quest_submission(mod, {
        submission_id: sub2.id, decision: "rejected",
        review_note: "Kurang detail",
      }, ctx);
    expect(rejected).toMatchObject({ executed: true, status: "rejected" });
    // Decided submission cannot be withdrawn or reviewed again.
    await expect(MW.withdraw_quest_submission(mem,
      { submission_id: sub2.id }, ctx))
      .rejects.toMatchObject({ code: "CONFLICT" });
    await expect(W.review_quest_submission(mod, {
      submission_id: sub2.id, decision: "approved",
    }, ctx)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    // Resubmit after rejection, editor approves: points land.
    const sub3: any = await MW.submit_quest(mem,
      { quest_id: quest.id, body: "Detail lengkap" }, ctx);
    const approved: any = await staffWriteHandlers
      .review_quest_submission(ed, {
        submission_id: sub3.id, decision: "approved",
      }, ctx);
    expect(approved).toMatchObject({ executed: true, status: "approved" });
    const points = raw.query(
      "SELECT points_total FROM community_memberships WHERE user_id = 'mem'")
      .get() as { points_total: number };
    expect(points.points_total).toBe(15);
    // Self-review refused: moderator submits, cannot review own.
    const quest2: any = await W.create_quest(ed,
      { title: "Quest Mod", status: "published" }, ctx);
    const ownSub: any = await MW.submit_quest(mod,
      { quest_id: quest2.id, body: "Punya mod" }, ctx);
    await expect(W.review_quest_submission(mod, {
      submission_id: ownSub.id, decision: "approved",
    }, ctx)).rejects.toMatchObject(forbidden);
    const audits = raw.query(
      "SELECT action FROM community_admin_log WHERE action LIKE 'mcp.%'")
      .all() as { action: string }[];
    for (const action of ["mcp.review_quest_submission",
      "mcp.withdraw_quest_submission", "mcp.create_quest",
      "mcp.submit_quest"])
      expect(audits.map((a) => a.action), action).toContain(action);
  });
});

describe("operator Fase 5 moderation/overview behavior (real DB)", () => {
  test("slowmode feed only, list_categories kind+search", async () => {
    const { ed, mem, ctx } = await freshDb();
    const feedOut: any = await W.create_category(ed,
      { label: "Diskusi" }, ctx);
    const feedCat = feedOut.categories.find(
      (c: any) => c.label === "Diskusi");
    const questOut: any = await W.create_category(ed,
      { label: "Disiplin", kind: "quest" }, ctx);
    const questCat = questOut.categories.find(
      (c: any) => c.label === "Disiplin");
    const set: any = await W.set_category_slowmode(ed, {
      category_id: feedCat.id, slowmode_seconds: 300,
    }, ctx);
    expect(set).toMatchObject({ executed: true, slowmode_seconds: 300 });
    expect(set.categories.find((c: any) => c.id === feedCat.id)
      .slowmode_seconds).toBe(300);
    // Course/quest topics have no slowmode: domain refuses.
    await expect(W.set_category_slowmode(ed, {
      category_id: questCat.id, slowmode_seconds: 60,
    }, ctx)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(W.set_category_slowmode(mem, {
      category_id: feedCat.id, slowmode_seconds: 0,
    }, ctx)).rejects.toMatchObject(forbidden);
    const listed: any = await MR.list_categories(mem,
      { kind: "quest", search: "disi" }, ctx);
    expect(listed.kind).toBe("quest");
    expect(listed.categories.map((c: any) => c.id))
      .toEqual([questCat.id]);
  });

  test("queue scoped, bulk approve/hide, hidden list, signal dismiss", async () => {
    const { ed, mod, mem, mem2, ctx, raw } = await freshDb();
    const catOut: any = await W.create_category(ed,
      { label: "Antre" }, ctx);
    const cat = catOut.categories.find((c: any) => c.label === "Antre");
    const otherOut: any = await W.create_category(ed,
      { label: "Lain" }, ctx);
    const other = otherOut.categories.find(
      (c: any) => c.label === "Lain");
    // Untrusted members land pending in the queue.
    const p1: any = await MW.create_post(mem, {
      title: "Halo antre", body: "isi", category_slug: cat.slug,
    }, ctx);
    const p2: any = await MW.create_post(mem2, {
      title: "Halo lain", body: "isi", category_slug: other.slug,
    }, ctx);
    expect(p1.status).toBe("pending");
    const queue: any = await SR.list_moderation_queue(mod, {}, ctx);
    expect(queue.items.map((i: any) => i.id).sort())
      .toEqual([p1.id, p2.id].sort());
    expect(queue.items[0].excerpt_pt).not.toBeNull();
    // Scoped moderator sees only their category, no signals.
    // Assignment lives in the DB: the Manage door reads it there.
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'mem', ?, 'owner1', ?)`)
      .run(cat.id, new Date().toISOString());
    const scoped = { ...mem, moderatorCategories: [cat.id] };
    const scopedQueue: any = await SR
      .list_moderation_queue(scoped, {}, ctx);
    expect(scopedQueue.items.map((i: any) => i.id)).toEqual([p1.id]);
    expect(scopedQueue.signals).toEqual([]);
    await expect(SR.list_moderation_queue(mem, {}, ctx))
      .rejects.toMatchObject(forbidden);
    // Bulk approve one, hide the other; hidden list shows it.
    const approved: any = await W.bulk_moderate(mod, {
      action: "approve",
      items: [{ target_type: "post", target_id: p1.id }],
    }, ctx);
    expect(approved).toMatchObject({ executed: true, count: 1 });
    const hiddenBulk: any = await W.bulk_moderate(scoped, {
      action: "hide",
      items: [{ target_type: "post", target_id: p2.id }],
    }, ctx).catch((e: any) => e);
    // Scoped moderator cannot hide outside their category.
    expect(["INVALID_INPUT", "FORBIDDEN"]).toContain(hiddenBulk.code);
    const hid: any = await W.bulk_moderate(mod, {
      action: "hide",
      items: [{ target_type: "post", target_id: p2.id }],
    }, ctx);
    expect(hid.count).toBe(1);
    const hidden: any = await SR.list_hidden_content(mod, {}, ctx);
    expect(hidden.items.map((i: any) => i.id)).toContain(p2.id);
    // Identity signal: scoped refused, staff dismisses, gone.
    const now = new Date().toISOString();
    raw.query(`INSERT INTO community_review_signals
      (id, community_id, user_id, signal_type, detail, status, created_at)
      VALUES ('sig1', 'sdq', 'mem', 'shared_ip', 'detail', 'open', ?)`)
      .run(now);
    const withSignal: any = await SR
      .list_moderation_queue(mod, {}, ctx);
    expect(withSignal.signals.map((s: any) => s.id)).toContain("sig1");
    await expect(W.dismiss_review_signal(scoped,
      { signal_id: "sig1" }, ctx)).rejects.toMatchObject(forbidden);
    const dismissed: any = await W.dismiss_review_signal(mod,
      { signal_id: "sig1" }, ctx);
    expect(dismissed).toMatchObject({ executed: true, dismissed: true });
    await expect(W.dismiss_review_signal(mod,
      { signal_id: "sig1" }, ctx))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    const audits = raw.query(
      "SELECT action FROM community_admin_log WHERE action LIKE 'mcp.%'")
      .all() as { action: string }[];
    for (const action of ["mcp.bulk_moderate",
      "mcp.dismiss_review_signal"])
      expect(audits.map((a) => a.action), action).toContain(action);
  });

  test("overview/log/reviews no email, outbox owner-only, cleanup confirm", async () => {
    const { ed, mod, mem, owner, ctx, raw } = await freshDb();
    const stats: any = await SR.get_overview_stats(ed, {}, ctx);
    expect(stats.member_count).toBeGreaterThan(0);
    expect(JSON.stringify(stats)).not.toContain("@example.com");
    await expect(SR.get_overview_stats(mem, {}, ctx))
      .rejects.toMatchObject(forbidden);
    const log: any = await SR.list_admin_log(ed,
      { filter: "mcp." }, ctx);
    expect(log.total).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(log)).not.toContain("@example.com");
    // Review admin list includes hidden; status flips both ways.
    const now = new Date().toISOString();
    raw.query(`INSERT INTO community_reviews
      (id, community_id, user_id, rating, body, status, created_at, updated_at)
      VALUES ('rev1', 'sdq', 'mem', 5, 'Bagus', 'visible', ?, ?)`)
      .run(now, now);
    const reviews: any = await SR.list_reviews_admin(ed, {}, ctx);
    expect(reviews.reviews.map((r: any) => r.id)).toContain("rev1");
    const hid: any = await W.set_review_status(ed,
      { review_id: "rev1", status: "hidden" }, ctx);
    expect(hid).toMatchObject({ executed: true, status: "hidden" });
    const memberReviews: any = await MR.list_reviews(mem, {}, ctx);
    expect(memberReviews.reviews.map((r: any) => r.id))
      .not.toContain("rev1");
    const adminAfter: any = await SR.list_reviews_admin(ed, {}, ctx);
    expect(adminAfter.reviews.find((r: any) => r.id === "rev1")
      .status).toBe("hidden");
    // Email outbox: editor + moderator refused, owner reads.
    await expect(SR.get_email_outbox_status(ed, {}, ctx))
      .rejects.toMatchObject(forbidden);
    await expect(SR.get_email_outbox_status(mod, {}, ctx))
      .rejects.toMatchObject(forbidden);
    const outbox: any = await SR.get_email_outbox_status(owner, {}, ctx);
    expect(outbox.ok).toBe(true);
    expect(outbox.community).toBeDefined();
    await expect(W.requeue_email_outbox(ed,
      { scope: "community" }, ctx)).rejects.toMatchObject(forbidden);
    const requeued: any = await W.requeue_email_outbox(owner,
      { scope: "community" }, ctx);
    expect(requeued).toMatchObject({ executed: true, scope: "community" });
    // Orphan cleanup: dry-run default, delete confirms first.
    const dry: any = await W.cleanup_orphan_uploads(ed, {}, ctx);
    expect(dry).toMatchObject({ executed: false, dry_run: true,
      scanned: 0, orphans: 0, deleted: 0 });
    const preview: any = await W.cleanup_orphan_uploads(ed,
      { dry_run: false }, ctx);
    expect(preview.executed).toBe(false);
    expect(preview.requires_confirmation).toBe(true);
    const done: any = await W.cleanup_orphan_uploads(ed, {
      dry_run: false, confirm_token: preview.confirm_token,
    }, ctx);
    expect(done).toMatchObject({ executed: true, dry_run: false,
      deleted: 0 });
    await expect(W.cleanup_orphan_uploads(mem, {}, ctx))
      .rejects.toMatchObject(forbidden);
  });
});

describe("operator Fase 6 members behavior (real DB)", () => {
  const S = sensitiveHandlers as any;

  test("admin list/detail/team, scoped email redacted, trust, reinstate", async () => {
    const { owner, ed, mod, mem, ctx, raw } = await freshDb();
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'mem', 'cat1', 'owner1', ?)`)
      .run(new Date().toISOString());
    const scoped = { ...mem, moderatorCategories: ["cat1"] };
    const list: any = await W.list_members_admin(ed,
      { search: "mem@example.com" }, ctx);
    expect(list.members.map((m: any) => m.user_id)).toEqual(["mem"]);
    expect(list.members[0].email).toBe("mem@example.com");
    // Assigned moderator: same door, email redacted, email
    // search finds nothing (PII stays staff+).
    const scopedList: any = await W.list_members_admin(scoped, {}, ctx);
    expect(scopedList.members.length).toBeGreaterThan(0);
    expect(scopedList.members.every((m: any) => m.email === ""))
      .toBe(true);
    const scopedSearch: any = await W.list_members_admin(scoped,
      { search: "mem@example.com" }, ctx);
    expect(scopedSearch.members).toEqual([]);
    const detail: any = await W.get_member_admin(scoped,
      { member_id: "mem" }, ctx);
    expect(detail.member.email).toBe("");
    await expect(W.list_members_admin(mem, {}, ctx))
      .rejects.toMatchObject(forbidden);
    await expect(W.get_member_admin(ed, { member_id: "nope" }, ctx))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    const team: any = await W.list_team_admin(ed, {}, ctx);
    expect(team.admins.map((a: any) => a.user_id))
      .toEqual(expect.arrayContaining(["owner1", "ed"]));
    expect(Array.isArray(team.moderators)).toBe(true);
    // Trust: editor yes, category-scoped moderator refused.
    const trusted: any = await W.set_member_trusted(ed,
      { member_id: "mem", trusted: true, reason: "zz" }, ctx);
    expect(trusted.member.trusted).toBeTruthy();
    await expect(W.set_member_trusted(scoped,
      { member_id: "mem2", trusted: true }, ctx))
      .rejects.toMatchObject(forbidden);
    const untrusted: any = await W.set_member_trusted(owner,
      { member_id: "mem", trusted: false }, ctx);
    expect(untrusted.member.trusted).toBeFalsy();
    // Reinstate: banned member returns to active via status door.
    raw.query("UPDATE community_memberships SET status='banned' WHERE user_id='mem2'").run();
    const back: any = await W.reinstate_member(mod,
      { member_id: "mem2", reason: "zz" }, ctx);
    expect(back.member.status).toBe("active");
  });

  test("sensitive: remove/sanction/lift/moderator/bulk in-role, owner confirms", async () => {
    const { owner, ed, mod, mem, mem2, ctx, raw } = await freshDb();
    // Editor removes directly in role; owner would confirm.
    const removed: any = await S.preview_sensitive_action(ed, {
      action: "remove_member",
      payload: { user_id: "mem", reason: "zz test" },
    }, ctx);
    expect(removed.executed).toBe(true);
    expect(removed.result.status).toBe("removed");
    expect(removed.result.member?.email).toBeUndefined();
    // Removed = membership row gone; reinstate is unban only.
    await expect(W.reinstate_member(ed, { member_id: "mem" }, ctx))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    // Moderator can warn + lift.
    const warned: any = await S.preview_sensitive_action(mod, {
      action: "sanction_member",
      payload: { user_id: "mem2", kind: "warn", reason: "zz warn" },
    }, ctx);
    expect(warned.executed).toBe(true);
    const detail: any = await W.get_member_admin(ed,
      { member_id: "mem2" }, ctx);
    const sanctionId = detail.member.sanctions[0].id;
    const lifted: any = await S.preview_sensitive_action(mod, {
      action: "lift_sanction",
      payload: { sanction_id: sanctionId, reason: "zz lift" },
    }, ctx);
    expect(lifted.executed).toBe(true);
    expect(lifted.result.lifted).toBe(true);
    // Category-scoped moderator cannot remove (global moderator
    // is staff in Manage and can).
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'mem2', 'cat1', 'owner1', ?)`)
      .run(new Date().toISOString());
    const scoped = { ...mem2, moderatorCategories: ["cat1"] };
    await expect(S.preview_sensitive_action(scoped, {
      action: "remove_member",
      payload: { user_id: "mem", reason: "zz" },
    }, ctx)).rejects.toMatchObject(forbidden);
    // Moderator assignment: editor yes, moderator refused.
    await expect(S.preview_sensitive_action(mod, {
      action: "set_category_moderator",
      payload: { user_id: "mem2", assign: true, reason: "zz" },
    }, ctx)).rejects.toMatchObject(forbidden);
    const assigned: any = await S.preview_sensitive_action(ed, {
      action: "set_category_moderator",
      payload: { user_id: "mem2", assign: true, reason: "zz" },
    }, ctx);
    expect(assigned.executed).toBe(true);
    expect(assigned.result.moderators.map((m: any) => m.user_id))
      .toContain("mem2");
    expect(assigned.result.moderators[0].email).toBeUndefined();
    const unassigned: any = await S.preview_sensitive_action(ed, {
      action: "set_category_moderator",
      payload: { user_id: "mem2", assign: false, reason: "zz" },
    }, ctx);
    expect(unassigned.result.moderators
      .filter((m: any) => m.user_id === "mem2")
      .map((m: any) => m.category_id)).toEqual(["cat1"]);
    // Bulk explicit ids: trust in-role; tier is owner-only.
    const bulk: any = await S.preview_sensitive_action(ed, {
      action: "bulk_members",
      payload: { ids: ["mem", "mem2"], bulk_action: "trust",
        reason: "zz bulk" },
    }, ctx);
    expect(bulk.executed).toBe(true);
    expect(bulk.result.count).toBe(2);
    await expect(S.preview_sensitive_action(ed, {
      action: "bulk_members",
      payload: { ids: ["mem2"], bulk_action: "tier", slot: "premium",
        duration_days: 30, reason: "zz" },
    }, ctx)).rejects.toMatchObject(forbidden);
    // Owner bulk tier: preview changes nothing, confirm executes.
    const preview: any = await S.preview_sensitive_action(owner, {
      action: "bulk_members",
      payload: { ids: ["mem2"], bulk_action: "tier", slot: "premium",
        duration_days: 30, reason: "zz bulk tier" },
    }, ctx);
    expect(preview.executed).toBeUndefined();
    expect(preview.confirm_token).toBeTruthy();
    const done: any = await S.confirm_sensitive_action(owner,
      { confirm_token: preview.confirm_token }, ctx);
    expect(done.result.count).toBe(1);
    const after: any = await W.get_member_admin(owner,
      { member_id: "mem2" }, ctx);
    expect(after.member.tier).toBe("premium");
    // Member agent: none of this is in role.
    await expect(S.preview_sensitive_action(mem, {
      action: "sanction_member",
      payload: { user_id: "mem2", kind: "warn", reason: "zz" },
    }, ctx)).rejects.toMatchObject(forbidden);
  });

  test("transfer owner owner-confirm only; export search/trusted filters", async () => {
    const { owner, ed, ctx, raw } = await freshDb();
    // Transfer candidates are editors; owner1 keeps editor role
    // so the transfer back is possible too.
    raw.query("UPDATE community_memberships SET role='editor' WHERE user_id='owner1'").run();
    await expect(S.preview_sensitive_action(ed, {
      action: "transfer_owner",
      payload: { user_id: "ed", reason: "zz" },
    }, ctx)).rejects.toMatchObject(forbidden);
    const preview: any = await S.preview_sensitive_action(owner, {
      action: "transfer_owner",
      payload: { user_id: "ed", reason: "zz transfer" },
    }, ctx);
    expect(preview.confirm_token).toBeTruthy();
    const done: any = await S.confirm_sensitive_action(owner,
      { confirm_token: preview.confirm_token }, ctx);
    expect(done.result.transferred).toBe(true);
    // New owner transfers back; old owner is staff now.
    const backPreview: any = await S.preview_sensitive_action(ed, {
      action: "transfer_owner",
      payload: { user_id: "owner1", reason: "zz back" },
    }, ctx);
    const back: any = await S.confirm_sensitive_action(ed,
      { confirm_token: backPreview.confirm_token }, ctx);
    expect(back.result.transferred).toBe(true);
    // Export with search + trusted filters (owner confirm).
    await W.set_member_trusted(ed,
      { member_id: "mem2", trusted: true }, ctx);
    const expPreview: any = await S.preview_sensitive_action(owner, {
      action: "export_members",
      payload: { search: "mem2", trusted: true, reason: "zz export" },
    }, ctx);
    const exported: any = await S.confirm_sensitive_action(owner,
      { confirm_token: expPreview.confirm_token }, ctx);
    expect(exported.result.count).toBe(1);
    expect(exported.result.csv).toContain("mem2@example.com");
    expect(exported.result.csv).not.toContain("mem@example.com");
  });
});

describe("operator Fase 7 plans/invites/access behavior (real DB)", () => {
  const S = sensitiveHandlers as any;

  test("plans admin read; tier update/offer deactivate/override owner-confirm only", async () => {
    const { owner, ed, mem, ctx, raw } = await freshDb();
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'mem', 'cat1', 'owner1', ?)`)
      .run(new Date().toISOString());
    const scoped = { ...mem, moderatorCategories: ["cat1"] };
    const plans: any = await W.list_plans_admin(ed, {}, ctx);
    expect(plans.tiers.map((t: any) => t.slot).sort())
      .toEqual(["premium", "standard", "vip"]);
    expect(Array.isArray(plans.offers)).toBe(true);
    await expect(W.list_plans_admin(mem, {}, ctx))
      .rejects.toMatchObject(forbidden);
    await expect(W.list_plans_admin(scoped, {}, ctx))
      .rejects.toMatchObject(forbidden);
    raw.query(`INSERT INTO community_tier_offers
      (id, community_id, tier, duration_days, price_idr, active)
      VALUES ('offer-zz', 'sdq', 'premium', 30, 49000, 1)`).run();
    // Staff: every money/access sensitive action rejected.
    for (const [action, payload] of [
      ["update_plan_tier", { slot: "premium", active: false,
        reason: "zz" }],
      ["delete_plan_offer", { offer_id: "offer-zz", reason: "zz" }],
      ["set_member_override", { user_id: "mem",
        resource_type: "course", resource_id: "c-zz",
        grant: true, reason: "zz" }],
      ["create_paid_invite", { tier: "premium",
        duration_days: 30, reason: "zz" }],
      ["bulk_set_resource_gate", {
        items: [{ kind: "category", id: "cat1" }],
        gate_tier: "free", gate_level: 0, reason: "zz" }],
    ] as const)
      await expect(S.preview_sensitive_action(ed,
        { action, payload }, ctx), action)
        .rejects.toMatchObject(forbidden);
    // Standard cannot be turned off, refused before any token.
    await expect(S.preview_sensitive_action(owner, {
      action: "update_plan_tier",
      payload: { slot: "standard", active: false, reason: "zz" },
    }, ctx)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    // Owner tier update: preview changes nothing, confirm applies.
    const preview: any = await S.preview_sensitive_action(owner, {
      action: "update_plan_tier",
      payload: { slot: "premium",
        benefits: "ZZ benefit line",
        benefit_hidden: ["quota_priority"], reason: "zz tier" },
    }, ctx);
    expect(preview.confirm_token).toBeTruthy();
    const before: any = await W.list_plans_admin(owner, {}, ctx);
    expect(before.tiers.find((t: any) => t.slot === "premium")
      .benefits).not.toContain("ZZ benefit");
    const done: any = await S.confirm_sensitive_action(owner,
      { confirm_token: preview.confirm_token }, ctx);
    expect(done.result.slot).toBe("premium");
    const after: any = await W.list_plans_admin(owner, {}, ctx);
    const premium = after.tiers.find((t: any) => t.slot === "premium");
    expect(premium.benefits).toContain("ZZ benefit line");
    expect(JSON.parse(premium.benefit_hidden))
      .toEqual(["quota_priority"]);
    // Offer deactivate: missing is NOT_FOUND at preview; confirm
    // deactivates (row stays, active=0, still in admin list).
    await expect(S.preview_sensitive_action(owner, {
      action: "delete_plan_offer",
      payload: { offer_id: "nope", reason: "zz" },
    }, ctx)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const offerPreview: any = await S.preview_sensitive_action(owner, {
      action: "delete_plan_offer",
      payload: { offer_id: "offer-zz", reason: "zz offer" },
    }, ctx);
    expect(offerPreview.summary).toContain("Deactivate");
    const offerDone: any = await S.confirm_sensitive_action(owner,
      { confirm_token: offerPreview.confirm_token }, ctx);
    expect(offerDone.result.deactivated).toBe(true);
    const plansAfter: any = await W.list_plans_admin(owner, {}, ctx);
    expect(plansAfter.offers.find((o: any) => o.id === "offer-zz")
      .active).toBe(0);
    // Override grant + revoke, visible in member detail. Fase 2:
    // the resource must really exist — seed the course first.
    raw.query(`INSERT INTO community_courses
      (id, community_id, title, status, created_at)
      VALUES ('c-zz', 'sdq', 'ZZ Course', 'published', ?)`)
      .run(new Date().toISOString());
    const grantPreview: any = await S.preview_sensitive_action(owner, {
      action: "set_member_override",
      payload: { user_id: "mem", resource_type: "course",
        resource_id: "c-zz", grant: true, reason: "zz override" },
    }, ctx);
    await S.confirm_sensitive_action(owner,
      { confirm_token: grantPreview.confirm_token }, ctx);
    const detail: any = await W.get_member_admin(owner,
      { member_id: "mem" }, ctx);
    expect(detail.member.overrides.map((o: any) =>
      `${o.resource_type}:${o.resource_id}`)).toContain("course:c-zz");
    const revokePreview: any = await S.preview_sensitive_action(owner, {
      action: "set_member_override",
      payload: { user_id: "mem", resource_type: "course",
        resource_id: "c-zz", grant: false, reason: "zz override off" },
    }, ctx);
    await S.confirm_sensitive_action(owner,
      { confirm_token: revokePreview.confirm_token }, ctx);
    const detailAfter: any = await W.get_member_admin(owner,
      { member_id: "mem" }, ctx);
    expect(detailAfter.member.overrides.map((o: any) =>
      `${o.resource_type}:${o.resource_id}`))
      .not.toContain("course:c-zz");
  });

  test("invites: standard direct, paid owner-confirm, email/resend/revoke/bulk honesty", async () => {
    const { owner, ed, mem, ctx } = await freshDb();
    const created: any = await W.create_invite(ed,
      { max_uses: 5, expires_days: 7, reason: "zz" }, ctx);
    expect(created.executed).toBe(true);
    expect(created.invite.tier).toBe("standard");
    expect(created.invite.max_uses).toBe(5);
    expect(created.join_path).toContain(created.invite.code);
    const listed: any = await W.list_invites(ed,
      { search: created.invite.code }, ctx);
    expect(listed.invites.map((i: any) => i.id))
      .toEqual([created.invite.id]);
    await expect(W.list_invites(mem, {}, ctx))
      .rejects.toMatchObject(forbidden);
    // Paid direct: staff forbidden, owner sent to confirm step.
    await expect(W.create_invite(ed,
      { tier: "premium", reason: "zz" }, ctx))
      .rejects.toMatchObject(forbidden);
    await expect(W.create_invite(owner,
      { tier: "premium", reason: "zz" }, ctx))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });
    const paidPreview: any = await S.preview_sensitive_action(owner, {
      action: "create_paid_invite",
      payload: { tier: "premium", duration_days: 30,
        reason: "zz paid invite" },
    }, ctx);
    const paidDone: any = await S.confirm_sensitive_action(owner,
      { confirm_token: paidPreview.confirm_token }, ctx);
    expect(paidDone.result.invite.tier).toBe("premium");
    expect(paidDone.result.invite.duration_days).toBe(30);
    expect(paidDone.result.join_path)
      .toContain(paidDone.result.invite.code);
    // Email-bound standard invite + resend; link resend refused.
    const emailed: any = await W.create_invite(ed,
      { email: "zz-invite@example.com", reason: "zz email" }, ctx);
    expect(emailed.invite.email).toBe("zz-invite@example.com");
    expect(emailed.invite.max_uses).toBe(1);
    const resent: any = await W.resend_invite(ed,
      { invite_id: emailed.invite.id, reason: "zz resend" }, ctx);
    expect(resent.resent).toBe(true);
    await expect(W.resend_invite(ed,
      { invite_id: created.invite.id, reason: "zz" }, ctx))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(W.revoke_invite(ed,
      { invite_id: "nope", reason: "zz" }, ctx))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    // Bulk revoke in-role for staff, honest count.
    const bulk: any = await S.preview_sensitive_action(ed, {
      action: "bulk_revoke_invites",
      payload: { ids: [paidDone.result.invite.id,
        emailed.invite.id, emailed.invite.id], reason: "zz bulk" },
    }, ctx);
    expect(bulk.executed).toBe(true);
    expect(bulk.result).toMatchObject({ requested: 2, count: 2 });
    // Single revoke + already-revoked honesty.
    const revoked: any = await W.revoke_invite(ed,
      { invite_id: created.invite.id, reason: "zz revoke" }, ctx);
    expect(revoked).toMatchObject({ executed: true,
      status: "revoked" });
    const again: any = await W.revoke_invite(ed,
      { invite_id: created.invite.id, reason: "zz again" }, ctx);
    expect(again).toMatchObject({ executed: false,
      already_revoked: true });
    const active: any = await W.list_invites(ed,
      { status: "active" }, ctx);
    expect(active.invites).toEqual([]);
  });

  test("access matrix: read team, set owner-only incl free, bulk owner-confirm", async () => {
    const { owner, ed, mem, ctx, raw } = await freshDb();
    const catOut: any = await W.create_category(ed,
      { label: "Gate ZZ" }, ctx);
    const cat = catOut.categories.find((c: any) => c.label === "Gate ZZ");
    const cat2Out: any = await W.create_category(ed,
      { label: "Gate ZZ2" }, ctx);
    const cat2 = cat2Out.categories
      .find((c: any) => c.label === "Gate ZZ2");
    const matrix: any = await W.list_access_resources(ed,
      { group: "category", page_size: 100 }, ctx);
    expect(matrix.resources.map((r: any) => r.id)).toContain(cat.id);
    expect(matrix.benefits).toBeDefined();
    await expect(W.list_access_resources(mem, {}, ctx))
      .rejects.toMatchObject(forbidden);
    // Staff set refused for paid AND free gates (owner decision).
    for (const gate_tier of ["premium", "free"] as const)
      await expect(W.set_resource_gate(ed, {
        kind: "category", id: cat.id, gate_tier, gate_level: 0,
        reason: "zz",
      }, ctx), gate_tier).rejects.toMatchObject(forbidden);
    const set: any = await W.set_resource_gate(owner, {
      kind: "category", id: cat.id, gate_tier: "premium",
      gate_level: 0, gate_read_only: true, reason: "zz gate",
    }, ctx);
    expect(set.executed).toBe(true);
    expect(set.resource.gate_tier).toBe("premium");
    expect(set.resource.read_only).toBeTruthy();
    // Bulk: owner preview changes nothing, confirm applies both.
    const preview: any = await S.preview_sensitive_action(owner, {
      action: "bulk_set_resource_gate",
      payload: { items: [
        { kind: "category", id: cat.id },
        { kind: "category", id: cat2.id }],
        gate_tier: "member", gate_level: 0,
        gate_read_only: false, reason: "zz bulk gate" },
    }, ctx);
    expect(preview.confirm_token).toBeTruthy();
    const mid: any = await W.list_access_resources(owner,
      { group: "category", page_size: 100 }, ctx);
    expect(mid.resources.find((r: any) => r.id === cat.id)
      .gate_tier).toBe("premium");
    const done: any = await S.confirm_sensitive_action(owner,
      { confirm_token: preview.confirm_token }, ctx);
    expect(done.result.count).toBe(2);
    const after: any = await W.list_access_resources(owner,
      { group: "category", page_size: 100 }, ctx);
    for (const id of [cat.id, cat2.id]) {
      const row = after.resources.find((r: any) => r.id === id);
      expect(row.gate_tier, id).toBe("member");
      expect(row.read_only, id).toBeFalsy();
    }
    const audits = raw.query(
      "SELECT action FROM community_admin_log WHERE action LIKE 'mcp.%'")
      .all() as { action: string }[];
    for (const action of ["mcp.set_resource_gate",
      "mcp.preview_sensitive_action",
      "mcp.confirm_sensitive_action"])
      expect(audits.map((a) => a.action), action).toContain(action);
  });
});

describe("operator Fase 8 settings + analytics behavior (real DB)", () => {
  test("settings schema derives from Manage owner: advanced fields in, drift out", async () => {
    const schema = writeSchemas.update_community_settings;
    // Every advanced human field is agent-reachable now.
    expect(schema.safeParse({
      description_pt: "[]", comment_min_level: 2,
      leaderboard_min_level: 1, posting_gate: "level2",
      quota_standard: 5, quota_premium: 20, quota_vip: 0,
      referral_enabled: true, referral_reward_days: 45,
      automod_blocked_domains: "spam.example",
      automod_hold_shorteners: true, automod_mention_limit: 5,
      broadcast_min_interval_hours: 24,
      level_config: {
        titles: ["A", "B", "C", "D", "E", "F", "G", "H", "I"],
        thresholds: [0, 10, 30, 70, 160, 520, 2020, 8020, 33020],
      },
    }).success).toBe(true);
    // Community links (contract 2026-12-30): the owner's nine
    // (website + 8 social) pass the one schema door.
    expect(schema.safeParse({ links: [
      { platform: "website", label: "ilhamsafari.com",
        url: "https://ilhamsafari.com",
        icon_url: "/api/community/media/community/is-123.png" },
      ...["facebook", "instagram", "threads", "linkedin",
        "pinterest", "youtube", "tiktok", "telegram"].map(
        (platform) => ({ platform, label: platform,
          url: `https://${platform}.example` })),
    ] }).success).toBe(true);
    // Drift that used to pass MCP then die (or silently differ)
    // at the Manage door is rejected at the schema door: name
    // max 80 (not 120), links max 12 https (not any-url),
    // logo/cover upload-only (not external URLs).
    for (const bad of [
      { name: "x".repeat(81) },
      { links: Array(13).fill({ label: "L", url: "https://x.example" }) },
      { links: [{ label: "L", url: "http://x.example" }] },
      { links: [{ platform: "myspace", label: "L", url: "https://x.example" }] },
      { links: [{ platform: "website", label: "L", url: "https://x.example",
        icon_url: "https://cdn.example/logo.png" }] },
      { logo_url: "https://cdn.example/logo.png" },
      { cover_url: "https://cdn.example/cover.jpg" },
      // About gallery: max 6, upload-only media, known embeds.
      { about_media: Array(7).fill(
        { kind: "image", src: "/api/community/media/community/a-1.jpg" }) },
      { about_media: [{ kind: "image", src: "https://cdn.example/x.jpg" }] },
      { about_media: [{ kind: "embed", provider: "wistia", providerId: "abc12345" }] },
      { quota_standard: 1001 }, { posting_gate: "level9" },
      { broadcast_min_interval_hours: 12 },
      { invented_setting: true }, { reason: "only a reason" }, {},
    ]) expect(schema.safeParse(bad).success, JSON.stringify(bad))
      .toBe(false);
  });

  test("settings behavior: operational staff, business owner, visibility pending", async () => {
    const { owner, ed, mem, ctx } = await freshDb();
    await expect(W.update_community_settings(mem,
      { automod_mention_limit: 3, reason: "zz" }, ctx))
      .rejects.toMatchObject(forbidden);
    // Operational settings are staff work.
    const op: any = await W.update_community_settings(ed, {
      automod_mention_limit: 5, watched_words: "zzword",
      automod_hold_shorteners: true, reason: "zz operational",
    }, ctx);
    expect(op.ok).toBe(true);
    // Business settings: staff rejected, nothing queued.
    await expect(W.update_community_settings(ed,
      { quota_standard: 5, reason: "zz" }, ctx))
      .rejects.toThrow(/owner can change business settings/);
    await expect(W.update_community_settings(ed,
      { referral_reward_days: 45, reason: "zz" }, ctx))
      .rejects.toThrow(/owner can change business settings/);
    // Owner advanced business fields land through the same door.
    const titles = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
    const thresholds = [0, 10, 30, 70, 160, 520, 2020, 8020, 33020];
    await W.update_community_settings(owner, {
      quota_standard: 5, quota_premium: 20, referral_enabled: true,
      referral_reward_days: 45, posting_gate: "level2",
      comment_min_level: 2, broadcast_min_interval_hours: 24,
      level_config: { titles, thresholds },
      reason: "zz business",
    }, ctx);
    const read: any = await W.get_community_settings(ed, {}, ctx);
    expect(read.community.automod_mention_limit).toBe(5);
    expect(read.community.watched_words).toContain("zzword");
    expect(read.community.quota_standard).toBe(5);
    expect(read.community.quota_premium).toBe(20);
    expect(read.community.referral_reward_days).toBe(45);
    expect(read.community.posting_gate).toBe("level2");
    expect(read.community.comment_min_level).toBe(2);
    expect(read.community.broadcast_min_interval_hours).toBe(24);
    expect(JSON.parse(read.community.level_config).titles)
      .toEqual(titles);
    // About gallery parity: owner sets it through MCP, it reads
    // back in settings, a staff partial (operational) update does
    // not clear it, and staff changing it is owner-only rejected.
    const gallery = [
      { kind: "embed", provider: "youtube", providerId: "dQw4w9WgXcQ" },
      { kind: "image", src: "/api/community/media/community/abc-123.jpg" },
      { kind: "video", src: "/api/community/media/community/def-456.webm" },
    ];
    await W.update_community_settings(owner,
      { about_media: gallery, reason: "zz gallery" }, ctx);
    const withGallery: any = await W.get_community_settings(ed, {}, ctx);
    expect(JSON.parse(withGallery.community.about_media_json))
      .toEqual(gallery);
    await W.update_community_settings(ed,
      { automod_mention_limit: 6, reason: "zz operational again" }, ctx);
    const kept: any = await W.get_community_settings(ed, {}, ctx);
    expect(JSON.parse(kept.community.about_media_json)).toEqual(gallery);
    await expect(W.update_community_settings(ed,
      { about_media: [], reason: "zz clear gallery" }, ctx))
      .rejects.toThrow(/owner can change business settings/);
    // Visibility: agent starts it, human email click finishes
    // it — pending_confirmation, visibility unchanged.
    const crit: any = await W.update_community_settings(owner,
      { visibility: "private", reason: "zz visibility" }, ctx);
    expect(crit.pending_confirmation).toMatchObject(
      { visibility: "private" });
    const after: any = await W.get_community_settings(owner, {}, ctx);
    expect(after.community.visibility).toBe("public");
  });

  test("analytics schema: 16 named keys pinned, unknown/wrong rejected, null revoke", async () => {
    const { SETTINGS_SCHEMA } = await import(
      "../../analytics/src/constants");
    const schema = writeSchemas.update_analytics_settings as any;
    expect(Object.keys(schema.shape.settings.shape).sort())
      .toEqual(Object.keys(SETTINGS_SCHEMA).sort());
    expect(Object.keys(SETTINGS_SCHEMA)).toHaveLength(16);
    expect(schema.safeParse({ settings: {
      mode: "direct", ga4Id: "G-TEST1", ga4ApiSecret: null,
      metaToken: null, stagingGa4Id: "G-STAGE1",
    } }).success).toBe(true);
    for (const bad of [
      { settings: { ga4_id: "G-1" } },
      { settings: { inventedToken: "x" } },
      { settings: { mode: "banana" } },
      { settings: { metaToken: 123 } },
      { settings: {} }, {},
    ]) expect(schema.safeParse(bad).success, JSON.stringify(bad))
      .toBe(false);
    expect(writeSchemas.get_analytics_report.safeParse(
      { days: 7 }).success).toBe(true);
    expect(writeSchemas.get_analytics_report.safeParse(
      { days: 366 }).success).toBe(false);
  });

  test("analytics behavior: owner report/test, staff rejected, unknown key door", async () => {
    const { owner, ed, mem, ctx, raw } = await freshDb();
    for (const [tool, input] of [
      ["get_analytics_report", { days: 7 }],
      ["send_analytics_test_event", { reason: "zz" }],
      ["update_analytics_settings",
        { settings: { metaToken: null }, reason: "zz" }],
      ["get_analytics_settings", {}],
    ] as const) {
      await expect(W[tool](ed, input, ctx), tool)
        .rejects.toMatchObject(forbidden);
      await expect(W[tool](mem, input, ctx), tool)
        .rejects.toMatchObject(forbidden);
    }
    const report: any = await W.get_analytics_report(owner,
      { days: 7 }, ctx);
    expect(report.ok).toBe(true);
    expect(report.funnel).toBeDefined();
    const testOut: any = await W.send_analytics_test_event(owner,
      { reason: "zz test" }, ctx);
    expect(testOut.ok).toBe(true);
    expect(Array.isArray(testOut.active)).toBe(true);
    expect(testOut.dispatched).toBeDefined();
    // Unknown key reaching the door (schema bypassed) is
    // rejected by the analytics owner, never silently dropped.
    await expect(W.update_analytics_settings(owner,
      { settings: { ga4_id: "G-1" }, reason: "zz" }, ctx))
      .rejects.toThrow(/Unknown analytics setting: ga4_id/);
    // Null revoke of an unset secret is an honest no-op save;
    // secretsSet stays false and no value ever comes back.
    raw.query(`CREATE TABLE IF NOT EXISTS options
      (name TEXT PRIMARY KEY, value TEXT, revision TEXT)`).run();
    // Isolate the analytics core from other test files' fixtures.
    const { configureAnalyticsCore } = await import(
      "../../analytics/src/store");
    configureAnalyticsCore({ db: d1(raw), settings: { mode: "direct" } });
    const saved: any = await W.update_analytics_settings(owner,
      { settings: { metaToken: null }, reason: "zz revoke" }, ctx);
    expect(saved.settings.secretsSet.metaToken).toBe(false);
    expect(saved.settings).not.toHaveProperty("metaToken");
    const audits = raw.query(
      "SELECT action FROM community_admin_log WHERE action LIKE 'mcp.%'")
      .all() as { action: string }[];
    expect(audits.map((a) => a.action))
      .toContain("mcp.send_analytics_test_event");
    expect(audits.map((a) => a.action))
      .toContain("mcp.update_analytics_settings");
  });
});

describe("operator Fase 9 payment schemas", () => {
  test("cashier settings strict: named keys, null revoke, unknown rejected", () => {
    const schema = writeSchemas.update_cashier_settings;
    expect((schema.parse({ settings: { apiToken: null,
      webhookSecret: "", bankName: "BCA" } }) as any).settings.apiToken)
      .toBeNull();
    expect(() => schema.parse({ settings: { apiTokn: "x" } }))
      .toThrow();
    expect(() => schema.parse({ settings: {} })).toThrow();
    expect((writeSchemas.list_payment_orders.parse(
      { seller: "community" }) as any).seller).toBe("community");
    expect(() => writeSchemas.get_payment_proof.parse({}))
      .toThrow();
  });

  test("secret never in audit detail: handler audits tool name only", () => {
    const w = writeSrc();
    const handler = w.slice(w.indexOf("async update_cashier_settings"),
      w.indexOf("async get_payment_proof"));
    expect(handler).not.toContain("input.settings.apiToken");
    expect(handler).not.toContain("JSON.stringify(input");
  });
});

describe("operator Fase 10 member parity behavior (real DB)", () => {
  test("edit/delete own post+comment; other member refused; pin by author", async () => {
    const { mem, mem2, ed, ctx, raw } = await freshDb();
    raw.query(`INSERT OR IGNORE INTO community_categories
      (id, community_id, slug, label, kind, sort_order)
      VALUES ('cat-general', 'sdq', 'general', 'General', 'feed', 0)`)
      .run();

    const post: any = await MW.create_post(mem,
      { title: "ZZ Fase10", body: "awal", category_slug: "general" }, ctx);
    const pid = post.id ?? post.post?.id;
    expect(pid).toBeTruthy();
    const edited: any = await MW.edit_post(mem,
      { post_id: pid, title: "ZZ Fase10 edit", body: "baru" }, ctx);
    expect(edited.ok).toBe(true);
    await expect(MW.edit_post(mem2,
      { post_id: pid, body: "curi" }, ctx))
      .rejects.toMatchObject(forbidden);
    await expect(MW.delete_post(mem2, { post_id: pid }, ctx))
      .rejects.toMatchObject(forbidden);
    const comment: any = await MW.create_comment(mem2,
      { post_id: pid, body: "komentar" }, ctx);
    const cid = comment.id ?? comment.comment?.id;
    expect(cid).toBeTruthy();
    await expect(MW.edit_comment(mem,
      { comment_id: cid, body: "curi" }, ctx))
      .rejects.toMatchObject(forbidden);
    const cEdited: any = await MW.edit_comment(mem2,
      { comment_id: cid, body: "komentar edit" }, ctx);
    expect(cEdited.ok).toBe(true);
    // Pin: post author yes, unrelated member no, staff yes, unpin.
    const pinned: any = await MW.pin_comment(mem,
      { post_id: pid, comment_id: cid }, ctx);
    expect(pinned.pinned_comment_id).toBe(cid);
    await expect(MW.pin_comment(mem2,
      { post_id: pid, comment_id: null }, ctx))
      .rejects.toMatchObject(forbidden);
    const unpinned: any = await MW.pin_comment(ed,
      { post_id: pid, comment_id: null }, ctx);
    expect(unpinned.pinned_comment_id).toBeNull();
    const cDeleted: any = await MW.delete_comment(mem2,
      { comment_id: cid }, ctx);
    expect(cDeleted.deleted).toBe(true);
    const pDeleted: any = await MW.delete_post(mem,
      { post_id: pid }, ctx);
    expect(pDeleted.deleted).toBe(true);
    const audits = raw.query(
      "SELECT action FROM community_admin_log WHERE action LIKE 'mcp.%'")
      .all() as { action: string }[];
    for (const a of ["mcp.edit_post", "mcp.delete_post",
      "mcp.edit_comment", "mcp.delete_comment", "mcp.pin_comment"])
      expect(audits.map((x) => x.action)).toContain(a);
  });

  test("report: own refused, other dedupes; notifications mark own only", async () => {
    const { mem, mem2, ctx, raw } = await freshDb();
    raw.query(`INSERT OR IGNORE INTO community_categories
      (id, community_id, slug, label, kind, sort_order)
      VALUES ('cat-general', 'sdq', 'general', 'General', 'feed', 0)`)
      .run();

    const post: any = await MW.create_post(mem,
      { title: "ZZ report", body: "x", category_slug: "general" }, ctx);
    const pid = post.id ?? post.post?.id;
    await expect(MW.report_content(mem,
      { target_type: "post", target_id: pid, reason_code: "spam" }, ctx))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });
    const first: any = await MW.report_content(mem2,
      { target_type: "post", target_id: pid, reason_code: "spam" }, ctx);
    expect(first.ok).toBe(true);
    const again: any = await MW.report_content(mem2,
      { target_type: "post", target_id: pid, reason_code: "spam" }, ctx);
    expect(again.ok).toBe(true);
    const rows = raw.query(
      "SELECT COUNT(*) AS n FROM community_reports WHERE target_id = ?")
      .get(pid) as { n: number };
    expect(rows.n).toBe(1);
    // Notifications: seed two for mem, one for mem2.
    const now = new Date().toISOString();
    for (const [id, user] of [["n1", "mem"], ["n2", "mem"],
      ["n3", "mem2"]] as const)
      raw.query(`INSERT INTO community_notifications
        (id, community_id, user_id, actor_id, kind, text, href,
         read_at, created_at)
        VALUES (?, 'sdq', ?, 'mem2', 'zz', 'ZZ', '', NULL, ?)`)
        .run(id, user, now);
    const unread: any = await MR.list_notifications(mem,
      { unread_only: true }, ctx);
    expect(unread.items.map((n: any) => n.id).sort())
      .toEqual(["n1", "n2"]);
    // Marking another member's notification changes nothing.
    const foreign: any = await MW.mark_notification_read(mem,
      { notification_id: "n3" }, ctx);
    expect(foreign.unread_count).toBe(2);
    const one: any = await MW.mark_notification_read(mem,
      { notification_id: "n1" }, ctx);
    expect(one.unread_count).toBe(1);
    const all: any = await MW.mark_notifications_read(mem, {}, ctx);
    expect(all.unread_count).toBe(0);
    const other: any = await MR.list_notifications(mem2,
      { unread_only: true }, ctx);
    expect(other.items).toHaveLength(1);
  });

  test("profile bio/avatar own only + validation; referral link shape", async () => {
    const { mem, ctx, raw } = await freshDb();
    const saved: any = await MW.update_my_profile(mem,
      { bio: "Halo dari agent", avatar_url: "https://example.com/a.png" },
      ctx);
    expect(saved).toMatchObject({
      bio: "Halo dari agent", avatar_url: "https://example.com/a.png",
    });
    const profile: any = await MR.get_my_profile(mem, {}, ctx);
    expect(profile.bio).toBe("Halo dari agent");
    expect(profile.avatar_url).toBe("https://example.com/a.png");
    // Fase 3A: an agent-chosen photo is custom — provider sync
    // must never overwrite it (profile.ts is the one owner).
    expect(raw.query(
      "SELECT avatar_source FROM community_profiles WHERE user_id = 'mem'",
    ).get()).toEqual({ avatar_source: "custom" });
    await expect(MW.update_my_profile(mem,
      { avatar_url: "javascript:alert(1)" }, ctx))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });
    const cleared: any = await MW.update_my_profile(mem,
      { bio: null, avatar_url: null }, ctx);
    expect(cleared.bio).toBe("");
    expect(cleared.avatar_url).toBe("");
    const referral: any = await MR.get_my_referral(mem, {}, ctx);
    expect(referral.code).toBeTruthy();
    expect(referral.join_path)
      .toBe(`/community/sdq/join?ref=${referral.code}`);
    expect(referral.join_url).toContain(referral.join_path);
    expect(referral).toMatchObject({ joined: 0, paying: 0 });
  });

  test("member upload parity: image ok, staff-only kind + bad magic refused", async () => {
    const { mem, ctx, raw } = await freshDb();
    const stored = new Map<string, unknown>();
    envHolder.media = {
      put: async (key: string, data: unknown) => {
        stored.set(key, data);
      },
      delete: async (key: string) => { stored.delete(key); },
      list: async () => ({ objects: [], truncated: false }),
    };
    // Minimal PNG: signature + IHDR-ish filler (magic is the gate).
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64),
    ]);
    const up: any = await W.upload_asset(mem, {
      filename: "zz.png", mime: "image/png",
      data_base64: png.toString("base64"),
    }, ctx);
    expect(up.url).toContain("/media/");
    expect(stored.size).toBe(1);
    const row = raw.query(
      "SELECT user_id FROM community_uploads WHERE key LIKE ?")
      .get(`%${up.url.split("/").pop()}%`) as { user_id: string };
    expect(row.user_id).toBe("mem");
    await expect(W.upload_asset(mem, {
      filename: "zz.mp4", mime: "video/mp4",
      data_base64: Buffer.from("....ftypisomzz").toString("base64"),
    }, ctx)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(W.upload_asset(mem, {
      filename: "zz.png", mime: "image/png",
      data_base64: Buffer.from("not a png at all").toString("base64"),
    }, ctx)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(stored.size).toBe(1);
  });
});

describe("Fase 1+2 satu pintu: MCP grant_tier mode parity with Manage", () => {
  test("grant_tier forwards mode to the same assignTier door, summary names it", () => {
    const s = sensitiveSrc();
    expect(['mode: z.enum(["scheduled", "immediate"]).optional()',
      'c.userId, p.mode ?? "scheduled", reason)',
      "End ${name}'s paid access now",
      "Schedule Standard for ${name} at their current plan expiry",
      "explanation: out.explanation"]
      .every((x) => s.includes(x))).toBe(true);
    // Same domain door as Manage assign — no parallel tier writer.
    expect(calls(s).has("assignTier")).toBe(true);
    expect(calls(s).has("revokeTier")).toBe(false);
  });
  test("standard wajib mode: grant + bulk refuse without it", () => {
    const g = sensitivePayloadSchemas.grant_tier;
    expect(g.safeParse({ user_id: "u2", tier: "standard" }).success).toBe(false);
    expect(g.safeParse({ user_id: "u2", tier: "standard", mode: "scheduled" }).success).toBe(true);
    expect(g.safeParse({ user_id: "u2", tier: "standard", mode: "immediate" }).success).toBe(true);
    const b = sensitivePayloadSchemas.bulk_members;
    expect(b.safeParse({ ids: ["u2"], bulk_action: "tier", slot: "standard", reason: "x" }).success).toBe(false);
    expect(b.safeParse({ ids: ["u2"], bulk_action: "tier", slot: "standard", mode: "immediate", reason: "x" }).success).toBe(true);
    expect(b.safeParse({ ids: ["u2"], bulk_action: "tier", slot: "premium", duration_days: 30, reason: "x" }).success).toBe(true);
  });
});
