// MCP role behavior (Kontrak H §3d): the approval-request system is
// deleted. The agent acts as the person who connected it, inside
// that person's role; outside the role it is rejected, never
// queued. Confirm-token survives only as the destructive-owner
// brake (preview -> single-use token, 10 minutes).
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { can, canRoleNumber } from "../src/capability";
import { CONFIRM_TTL_MS, type Caller } from "../src/mcp/guard";
import {
  communityTools, toolVisibleToCaller, writeSchemas,
} from "../src/mcp/tools";
import {
  MANAGE_ROUTES, handleManageRoute,
} from "../src/manage-routes";

const src = (p: string) => readFileSync(p, "utf8");
const write = () => src("plugins/community/src/mcp/write.ts");
const sensitive = () => src("plugins/community/src/mcp/sensitive.ts");
const guard = () => src("plugins/community/src/mcp/guard.ts");

describe("mcp role: capability table is the permission", () => {
  test("owner-only rows: gate, grant, price; staff rows: ban, broadcast", () => {
    for (const cap of ["business.decide", "gate.free", "tier.grant"] as const) {
      expect(can("owner", cap)).toBe(true);
      for (const role of ["editor", "moderator", "member"] as const)
        expect(can(role, cap), `${role} ${cap}`).toBe(false);
    }
    // Staff act directly in their role; moderators ban/mute but
    // never broadcast; members get none of these.
    expect(can("moderator", "member.ban")).toBe(true);
    expect(can("editor", "broadcast")).toBe(true);
    expect(can("moderator", "member.ban")).toBe(true);
    expect(can("moderator", "member.mute")).toBe(true);
    expect(can("moderator", "broadcast")).toBe(false);
    expect(can("member", "member.ban")).toBe(false);
    expect(can("member", "broadcast")).toBe(false);
    // Numeric bridge agrees; role alone never makes an owner.
    expect(canRoleNumber(50, "business.decide")).toBe(false);
    expect(canRoleNumber(50, "business.decide", { isOwner: true })).toBe(true);
    expect(canRoleNumber(20, "broadcast")).toBe(false); // moderator cannot broadcast
  });

  test("approval system is gone: file, polling tools, Manage route", async () => {
    expect(existsSync("plugins/community/src/mcp/approval.ts")).toBe(false);
    const names = communityTools().map((t) => t.name);
    expect(names).not.toContain("list_approval_requests");
    expect(names).not.toContain("get_approval_request");
    for (const name of names)
      expect(name).not.toMatch(/approve|reject|approval/);
    expect(MANAGE_ROUTES).toHaveLength(15);
    expect(MANAGE_ROUTES).not.toContain("approvals" as never);
    await expect(handleManageRoute("approvals", { action: "list" },
      { id: "owner1", role: 50 })).rejects.toMatchObject({ status: 404 });
    for (const s of [write(), sensitive(),
      src("plugins/community/src/mcp/tools.ts"),
      src("plugins/community/src/manage-routes.ts"),
      src("plugins/community/src/admin/OverviewTab.tsx")]) {
      expect(s).not.toContain("createApprovalRequest");
      expect(s).not.toContain("approval_request_id");
      expect(s).not.toContain('call("approvals"');
    }
  });

  test("outside role = rejected, not queued (gate/grant/price/ban/broadcast)", () => {
    const w = write();
    // Gated create_* and owner-class classroom steps reject staff.
    expect(w.includes("async function assertGateAuthority")).toBe(true);
    expect(w.includes("async function assertOwnerClass")).toBe(true);
    expect(w.match(/await assertGateAuthority\(c, input\)/g)).toHaveLength(4);
    expect(w.includes("rejected, not queued")).toBe(true);
    expect(w).not.toContain("requires_owner_approval");
    const s = sensitive();
    // Grant/revoke/offer owner-only; ban/mute/broadcast in-role
    // execute directly; owner preview issues the confirm token.
    // Security-copy reason: owner-only grant/revoke + no approval
    // queue must be stated to the agent; exact sentence free.
    expect(/only the community owner can do this/i.test(s)).toBe(true);
    expect(/executed:\s*true/.test(s)).toBe(true);
    expect(/nothing is queued for approval/i.test(s)).toBe(true);
    expect(s.match(/assertOwnerCaller\(c\)/g)).toHaveLength(1);
    // Personal-token door only: no host permission floor exists;
    // the handler capability (per-action row / owner person)
    // decides, and a read-scoped token never reaches these tools.
    const byName = new Map(communityTools().map((t) => [t.name, t]));
    expect(byName.get("preview_sensitive_action")?.readOnly).toBe(false);
    expect(byName.get("confirm_sensitive_action")?.readOnly).toBe(false);
    const plugin = src("plugins/community/src/plugin.ts");
    for (const hostFn of ["writeRoutes", "memberReadTools",
      "writeTools", "memberReadRoutes", "writePermissions"])
      expect(plugin, hostFn).not.toContain(hostFn);
  });

  test("confirm-token: destructive-owner only, single-use, 10 minutes", () => {
    expect(CONFIRM_TTL_MS).toBe(10 * 60 * 1000);
    const w = write();
    // Fase 2: confirmStep also brakes bulk course actions (every
    // action, publish/unpublish included) and category delete.
    const confirmCalls = [...w.matchAll(/confirmStep\(c, "(\w+)"/g)]
      .map((m) => m[1]);
    expect(confirmCalls.sort()).toEqual(
      ["bulk_courses", "delete_category", "delete_course",
        "delete_event", "delete_lesson", "delete_module",
        "delete_quest"]);
    // Bulk: owner-only iff ANY target is paid/level-gated; every
    // id resolves before the preview, so a missing course fails
    // the whole call with zero execution (no partial bulk).
    const bulk = w.slice(w.indexOf("async bulk_courses"),
      w.indexOf("async duplicate_course"));
    expect(bulk.includes(
      "courses.some((course) => gateNeedsOwnerConfirm(course))")).toBe(true);
    expect(bulk.indexOf("await requireCourse(id)"))
      .toBeLessThan(bulk.indexOf("confirmStep(c, \"bulk_courses\""));
    expect(bulk.indexOf("confirmStep(c, \"bulk_courses\""))
      .toBeLessThan(bulk.indexOf("await bulkCourses("));
    expect(bulk.includes("if (preview) return preview;")).toBe(true);
    // Category delete: a paid/level/read-only category is an
    // access decision (owner-only); the preview precedes the
    // Manage delete door, staff delete ordinary categories
    // directly via the shared confirmStep semantics below.
    const delCat = w.slice(w.indexOf("async delete_category"),
      w.indexOf("async publish_announcement"));
    expect(delCat.includes("gateNeedsOwnerConfirm(existing)")).toBe(true);
    expect(delCat.includes("!!existing.gate_read_only")).toBe(true);
    expect(delCat.indexOf("confirmStep(c, \"delete_category\""))
      .toBeLessThan(delCat.indexOf("action: \"delete\""));
    expect(delCat.includes("if (preview) return preview;")).toBe(true);
    const step = w.slice(w.indexOf("async function confirmStep"),
      w.indexOf("export const classroomWriteHandlers"));
    // Paid/level-gated target by staff rejected before any token;
    // staff on free/member targets execute directly (no token);
    // the owner always confirms, bulk publish/unpublish included.
    expect(step.indexOf("ownerOnly && !owner"))
      .toBeLessThan(step.indexOf("issueConfirmation("));
    expect(step).toContain("if (!owner) return null;");
    expect(step).toContain("claimClassroomConfirmation(");
    // Atomic single-use claim in the shared store.
    expect(guard()).toContain("used_at IS NULL AND expires_at > ?");
  });

  test("audit via=mcp + rate limit stay; token caller, no host identity", () => {
    const w = write();
    expect(w).toContain('detail = "via=mcp"');
    expect(w).toContain("await rateGate(c)");
    expect(sensitive()).toContain("await rateGate(c)");
    expect(sensitive()).toContain('auditMcp(c, "confirm_sensitive_action"');
    const g = guard();
    // Identity comes only from the personal token: no EmDash host
    // caller resolution, no emdashUserId on Caller, and never an
    // owner default. Role is the membership role of the token's
    // person (access-token.ts resolveTokenCaller).
    expect(g).not.toContain("emdashUserId");
    expect(g).not.toContain("resolveCallerIdentity");
    expect(g).not.toContain("const user = ctx?.user");
    expect(g).not.toContain("role: 50");
    const access = src("plugins/community/src/mcp/access-token.ts");
    expect(access).toContain("export async function resolveMcpCaller");
    expect(access).toContain('door: "community-oauth"');
    expect(access).toContain("membershipRoleNumber");
  });
});

describe("operator Fase 2 tool visibility matrix", () => {
  const caller = (over: Partial<Caller> = {}): Caller => ({
    userId: "u1", personId: "u1", door: "community-token",
    role: 10, staff: false,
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
    ...over,
  });
  const byName = new Map(communityTools().map((t) => [t.name, t]));
  const visible = (name: string, c: Caller) =>
    toolVisibleToCaller(byName.get(name)!, c);

  // Fase 2 split: classroom tools (incl. search_resources, the
  // draft-including resource search) are classroom.manage
  // (editor/owner); category admin (incl. list_categories_admin)
  // is the wider staff gate.view door (global moderator included).
  const classroomTools = [
    "list_courses_admin", "get_course_admin", "search_resources",
    "set_module_gate", "move_course", "move_module", "bulk_courses",
  ];
  const categoryTools = [
    "list_categories_admin", "rename_category",
    "reorder_category", "delete_category",
  ];

  test("requires + annotation pin per Fase 2 tool", () => {
    expect(communityTools()).toHaveLength(126);
    for (const name of classroomTools)
      expect(byName.get(name)?.requires, name).toBe("classroom.manage");
    for (const name of categoryTools)
      expect(byName.get(name)?.requires, name).toBe("gate.view");
    // Staff reads mutate nothing but stay privileged; the writes
    // that destroy or re-gate are destructive-annotated.
    for (const name of ["list_courses_admin", "get_course_admin",
      "search_resources", "list_categories_admin"]) {
      expect(byName.get(name)?.readOnly, name).toBe(true);
      expect(byName.get(name)?.privilegedRead, name).toBe(true);
      expect(byName.get(name)?.destructive, name).toBe(false);
    }
    for (const name of ["bulk_courses", "delete_category",
      "set_module_gate"])
      expect(byName.get(name)?.destructive, name).toBe(true);
    for (const name of ["move_course", "move_module",
      "rename_category", "reorder_category"]) {
      expect(byName.get(name)?.destructive, name).toBe(false);
      expect(byName.get(name)?.readOnly, name).toBe(false);
    }
  });

  test("member sees member tools only; inactive member sees none", () => {
    const member = caller();
    expect(visible("list_courses", member)).toBe(true);
    expect(visible("get_share_link", member)).toBe(true);
    for (const name of [...classroomTools, ...categoryTools])
      expect(visible(name, member), name).toBe(false);
    const inactive = caller({ activeMember: false, status: null });
    expect(visible("list_courses", inactive)).toBe(false);
    expect(visible("get_share_link", inactive)).toBe(false);
  });

  test("global moderator: category admin yes, classroom no", () => {
    const moderator = caller({ role: 20, staff: true });
    for (const name of categoryTools)
      expect(visible(name, moderator), name).toBe(true);
    for (const name of classroomTools)
      expect(visible(name, moderator), name).toBe(false);
  });

  test("scoped moderator assignment: neither staff door", () => {
    // A category-scoped moderator (plain member + assignment) is
    // not global team: gate.view stays closed, classroom too.
    const scoped = caller({ moderatorCategories: ["cat1"] });
    for (const name of [...classroomTools, ...categoryTools])
      expect(visible(name, scoped), name).toBe(false);
  });

  test("editor and owner person see both doors; role alone is not owner", () => {
    const editor = caller({ role: 40, staff: true });
    const owner = caller({
      userId: "owner1", personId: "owner1", role: 50, staff: true,
    });
    for (const c of [editor, owner])
      for (const name of [...classroomTools, ...categoryTools])
        expect(visible(name, c), name).toBe(true);
    // Owner-only tools still need the owner person, not role 50.
    const roleOnly = caller({ role: 50, staff: true });
    expect(visible("confirm_sensitive_action", roleOnly)).toBe(false);
    expect(visible("confirm_sensitive_action", owner)).toBe(true);
    expect(visible("get_analytics_settings", editor)).toBe(false);
    // Fase 8: analytics report/test/settings owner person only;
    // community settings stays staff-visible (operational work,
    // business fields rejected inside the Manage door).
    for (const name of ["get_analytics_settings",
      "update_analytics_settings", "get_analytics_report",
      "send_analytics_test_event"]) {
      expect(visible(name, editor), name).toBe(false);
      expect(visible(name, owner), name).toBe(true);
      expect(visible(name, roleOnly), name).toBe(false);
    }
    // Fase 9: cashier settings owner person only; desk
    // audit/check/test/proof are team (gate.view) work.
    for (const name of ["get_cashier_settings",
      "update_cashier_settings"]) {
      expect(byName.get(name)?.requires, name).toBe("owner");
      expect(visible(name, editor), name).toBe(false);
      expect(visible(name, owner), name).toBe(true);
      expect(visible(name, roleOnly), name).toBe(false);
    }
    for (const name of ["get_payment_order_audit",
      "check_payments", "test_payment_connection",
      "get_payment_proof"]) {
      expect(byName.get(name)?.requires, name).toBe("gate.view");
      expect(visible(name, editor), name).toBe(true);
      expect(visible(name, owner), name).toBe(true);
    }
    expect(byName.get("check_payments")?.destructive).toBe(true);
    expect(byName.get("update_cashier_settings")?.destructive).toBe(true);
    expect(visible("update_community_settings", editor)).toBe(true);
    expect(visible("get_community_settings", editor)).toBe(true);
  });
});

describe("operator Fase 2 write schemas (taxonomy/category/bulk)", () => {
  test("course taxonomy fields validate at the schema door", () => {
    expect(writeSchemas.create_course.safeParse({
      title: "T", outcome: "x".repeat(300), prerequisite_course_id: null,
      bloom: "create", category_ids: ["t1"],
    }).success).toBe(true);
    expect(writeSchemas.create_course.safeParse(
      { title: "T", bloom: "master" }).success).toBe(false);
    expect(writeSchemas.create_course.safeParse(
      { title: "T", outcome: "x".repeat(301) }).success).toBe(false);
    expect(writeSchemas.create_course.safeParse({
      title: "T", category_ids: Array(21).fill("t"),
    }).success).toBe(false);
    // Clearing is a real update: [] topics / null bloom count as
    // the one required field; an empty update still fails.
    expect(writeSchemas.update_course.safeParse(
      { course_id: "c1", category_ids: [] }).success).toBe(true);
    expect(writeSchemas.update_course.safeParse(
      { course_id: "c1", bloom: null }).success).toBe(true);
    expect(writeSchemas.update_course.safeParse(
      { course_id: "c1" }).success).toBe(false);
    expect(writeSchemas.update_lesson.safeParse(
      { lesson_id: "l1", bloom: null }).success).toBe(true);
    expect(writeSchemas.create_lesson.safeParse({
      course_id: "c1", title: "L", bloom: "remember",
    }).success).toBe(true);
  });

  test("category kinds: topic labels take no gate, feed keeps it", () => {
    expect(writeSchemas.create_category.safeParse(
      { label: "Fokus", kind: "course" }).success).toBe(true);
    expect(writeSchemas.create_category.safeParse(
      { label: "Fokus", kind: "quest" }).success).toBe(true);
    for (const kind of ["course", "quest"] as const)
      expect(writeSchemas.create_category.safeParse({
        label: "Fokus", kind, gate_tier: "premium",
      }).success, kind).toBe(false);
    expect(writeSchemas.create_category.safeParse({
      label: "Feed", kind: "feed", gate_tier: "premium", gate_level: 0,
    }).success).toBe(true);
    expect(writeSchemas.create_category.safeParse(
      { label: "x".repeat(60) }).success).toBe(true);
    expect(writeSchemas.create_category.safeParse(
      { label: "x".repeat(61) }).success).toBe(false);
    expect(writeSchemas.list_categories_admin.safeParse(
      { kind: "quest", search: "fokus" }).success).toBe(true);
    expect(writeSchemas.list_categories_admin.safeParse(
      { kind: "lesson" }).success).toBe(false);
    expect(writeSchemas.rename_category.safeParse(
      { category_id: "t1", label: "Baru" }).success).toBe(true);
    expect(writeSchemas.reorder_category.safeParse(
      { category_id: "t1", direction: "sideways" }).success).toBe(false);
  });

  test("bulk/module-gate/move/search schemas reject bad shapes", () => {
    expect(writeSchemas.bulk_courses.safeParse(
      { course_ids: ["c1", "c2"], action: "publish" }).success).toBe(true);
    expect(writeSchemas.bulk_courses.safeParse(
      { course_ids: ["c1", "c1"], action: "delete" }).success).toBe(false);
    expect(writeSchemas.bulk_courses.safeParse(
      { course_ids: [], action: "delete" }).success).toBe(false);
    expect(writeSchemas.bulk_courses.safeParse({
      course_ids: Array.from({ length: 101 }, (_, i) => `c${i}`),
      action: "delete",
    }).success).toBe(false);
    expect(writeSchemas.set_module_gate.safeParse({
      course_id: "c1", module_id: "m1", gate_mode: "inherit",
    }).success).toBe(true);
    expect(writeSchemas.set_module_gate.safeParse({
      course_id: "c1", module_id: "m1", gate_mode: "inherit",
      gate_tier: "premium",
    }).success).toBe(false);
    expect(writeSchemas.set_module_gate.safeParse({
      course_id: "c1", module_id: "m1", gate_tier: "premium",
    }).success).toBe(false);
    expect(writeSchemas.set_module_gate.safeParse({
      course_id: "c1", module_id: "m1", gate_tier: "premium",
      gate_level: 0, apply_to_children: true,
    }).success).toBe(true);
    expect(writeSchemas.move_course.safeParse(
      { course_id: "c1", before_course_id: null }).success).toBe(true);
    expect(writeSchemas.move_module.safeParse(
      { course_id: "c1", module_id: "m1" }).success).toBe(false);
    expect(writeSchemas.search_resources.safeParse(
      { search: "fokus", limit: 50 }).success).toBe(true);
    expect(writeSchemas.search_resources.safeParse(
      { limit: 51 }).success).toBe(false);
    // Admin reads: topic filter + lesson search ride the schema.
    expect(writeSchemas.list_courses_admin.safeParse(
      { topic_id: "t1" }).success).toBe(true);
    expect(writeSchemas.get_course_admin.safeParse(
      { course_id: "c1", search: "intro" }).success).toBe(true);
  });
});

describe("operator Fase 4 events/quests visibility matrix", () => {
  const caller = (over: Partial<Caller> = {}): Caller => ({
    userId: "u1", personId: "u1", door: "community-token",
    role: 10, staff: false,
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
    ...over,
  });
  const byName = new Map(communityTools().map((t) => [t.name, t]));
  const visible = (name: string, c: Caller) =>
    toolVisibleToCaller(byName.get(name)!, c);
  // Human parity rows: events classroom.manage, quest CRUD
  // quest.manage, quest admin reads/review quest.review.
  const eventTools = ["create_event", "list_events_admin",
    "get_event_admin", "update_event", "delete_event"];
  const questManageTools = ["create_quest", "update_quest",
    "delete_quest", "reorder_quest"];
  const questReviewTools = ["list_quests_admin", "get_quest_admin",
    "list_quest_submissions", "review_quest_submission"];

  test("requires + annotation pin per Fase 4 tool", () => {
    for (const name of eventTools)
      expect(byName.get(name)?.requires, name).toBe("classroom.manage");
    for (const name of questManageTools)
      expect(byName.get(name)?.requires, name).toBe("quest.manage");
    for (const name of questReviewTools)
      expect(byName.get(name)?.requires, name).toBe("quest.review");
    expect(byName.get("withdraw_quest_submission")?.requires).toBeNull();
    for (const name of ["list_events_admin", "get_event_admin",
      "list_quests_admin", "get_quest_admin",
      "list_quest_submissions"]) {
      expect(byName.get(name)?.readOnly, name).toBe(true);
      expect(byName.get(name)?.privilegedRead, name).toBe(true);
      expect(byName.get(name)?.destructive, name).toBe(false);
    }
    for (const name of ["update_event", "delete_event",
      "update_quest", "delete_quest", "review_quest_submission"])
      expect(byName.get(name)?.destructive, name).toBe(true);
    for (const name of ["reorder_quest", "withdraw_quest_submission"]) {
      expect(byName.get(name)?.destructive, name).toBe(false);
      expect(byName.get(name)?.readOnly, name).toBe(false);
    }
  });

  test("Fase 5 rows: queue scoped, overview team, outbox owner", () => {
    const queueTools = ["list_moderation_queue",
      "list_hidden_content", "bulk_moderate",
      "dismiss_review_signal"];
    const teamTools = ["get_overview_stats", "list_admin_log",
      "list_reviews_admin", "set_category_slowmode",
      "set_review_status", "cleanup_orphan_uploads"];
    const outboxTools = ["get_email_outbox_status",
      "requeue_email_outbox"];
    for (const name of queueTools)
      expect(byName.get(name)?.requires, name).toBe("moderation.queue");
    for (const name of teamTools)
      expect(byName.get(name)?.requires, name).toBe("gate.view");
    for (const name of outboxTools)
      expect(byName.get(name)?.requires, name).toBe("owner");
    const member = caller();
    const scoped = caller({ moderatorCategories: ["cat1"] });
    const moderator = caller({ role: 20, staff: true });
    const editor = caller({ role: 40, staff: true });
    const owner = caller({ userId: "owner1", personId: "owner1",
      role: 50, staff: true });
    for (const name of [...queueTools, ...teamTools, ...outboxTools])
      expect(visible(name, member), name).toBe(false);
    // Scoped moderator: queue yes, team overview/outbox no.
    for (const name of queueTools)
      expect(visible(name, scoped), name).toBe(true);
    for (const name of [...teamTools, ...outboxTools])
      expect(visible(name, scoped), name).toBe(false);
    // Global moderator + editor: queue + team yes, outbox no.
    for (const c of [moderator, editor]) {
      for (const name of [...queueTools, ...teamTools])
        expect(visible(name, c), name).toBe(true);
      for (const name of outboxTools)
        expect(visible(name, c), name).toBe(false);
    }
    for (const name of [...queueTools, ...teamTools, ...outboxTools])
      expect(visible(name, owner), name).toBe(true);
  });

  test("moderator: review + quest admin reads yes, event/quest CRUD no", () => {
    const moderator = caller({ role: 20, staff: true });
    for (const name of questReviewTools)
      expect(visible(name, moderator), name).toBe(true);
    for (const name of [...eventTools, ...questManageTools])
      expect(visible(name, moderator), name).toBe(false);
    expect(visible("withdraw_quest_submission", moderator)).toBe(true);
    // Assigned (scoped) moderator reviews too, same as Manage.
    const scoped = caller({ moderatorCategories: ["cat1"] });
    for (const name of questReviewTools)
      expect(visible(name, scoped), name).toBe(true);
    for (const name of [...eventTools, ...questManageTools])
      expect(visible(name, scoped), name).toBe(false);
  });

  test("editor and owner see every Fase 4 tool; member only withdraw", () => {
    const all = [...eventTools, ...questManageTools,
      ...questReviewTools, "withdraw_quest_submission"];
    for (const c of [caller({ role: 40, staff: true }),
      caller({ userId: "owner1", personId: "owner1", role: 50,
        staff: true })])
      for (const name of all)
        expect(visible(name, c), name).toBe(true);
    const member = caller();
    expect(visible("withdraw_quest_submission", member)).toBe(true);
    expect(visible("list_events", member)).toBe(true);
    expect(visible("list_quests", member)).toBe(true);
    for (const name of all.filter(
      (n) => n !== "withdraw_quest_submission"))
      expect(visible(name, member), name).toBe(false);
  });

  test("Fase 4 schemas: complete gate, at-least-one, clears count", () => {
    const ok = (name: string, v: unknown) =>
      writeSchemas[name as keyof typeof writeSchemas]
        .safeParse(v).success;
    // Gate tier+level together or neither, both updates alike.
    expect(ok("update_event",
      { event_id: "e1", gate_tier: "premium" })).toBe(false);
    expect(ok("update_event",
      { event_id: "e1", gate_level: 2 })).toBe(false);
    expect(ok("update_event", { event_id: "e1",
      gate_tier: "premium", gate_level: 0 })).toBe(true);
    expect(ok("update_quest",
      { quest_id: "q1", gate_tier: "vip" })).toBe(false);
    expect(ok("update_quest", { quest_id: "q1",
      gate_tier: "member", gate_level: 0 })).toBe(true);
    // Empty update fails; explicit clears are real updates.
    expect(ok("update_event", { event_id: "e1" })).toBe(false);
    expect(ok("update_event", { event_id: "e1", capacity: null }))
      .toBe(true);
    expect(ok("update_quest", { quest_id: "q1" })).toBe(false);
    for (const patch of [{ related_course_id: null }, { bloom: null },
      { category_ids: [] }, { sort_order: 0 }])
      expect(ok("update_quest", { quest_id: "q1", ...patch }),
        JSON.stringify(patch)).toBe(true);
    // Complete create_quest fields validate; junk does not.
    expect(ok("create_quest", { title: "Q", sort_order: 3,
      related_course_id: "c1", bloom: "analyze",
      category_ids: ["t1"] })).toBe(true);
    expect(ok("create_quest", { title: "Q", bloom: "mastery" }))
      .toBe(false);
    expect(ok("create_quest", { title: "Q", sort_order: -1 }))
      .toBe(false);
    expect(ok("reorder_quest",
      { quest_id: "q1", direction: "up" })).toBe(true);
    expect(ok("reorder_quest",
      { quest_id: "q1", direction: "first" })).toBe(false);
    expect(ok("review_quest_submission", { submission_id: "s1",
      decision: "approved", review_note: "Bagus" })).toBe(true);
    expect(ok("review_quest_submission",
      { submission_id: "s1", decision: "maybe" })).toBe(false);
    expect(ok("list_quest_submissions", { page: 2 })).toBe(true);
    expect(ok("list_quest_submissions", { status: "approved" }))
      .toBe(false); // pending queue only, honestly
    expect(ok("withdraw_quest_submission",
      { submission_id: "s1" })).toBe(true);
  });
});

describe("operator Fase 6 members visibility + schemas", () => {
  const caller = (over: Partial<Caller> = {}): Caller => ({
    userId: "u1", personId: "u1", door: "community-token",
    role: 10, staff: false,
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
    ...over,
  });
  const byName = new Map(communityTools().map((t) => [t.name, t]));
  const visible = (name: string, c: Caller) =>
    toolVisibleToCaller(byName.get(name)!, c);
  const memberTools = ["list_members_admin", "get_member_admin",
    "list_team_admin", "set_member_trusted", "reinstate_member"];

  test("member.manage row: team + scoped moderator yes, member no", () => {
    for (const name of memberTools)
      expect(byName.get(name)?.requires, name).toBe("member.manage");
    const member = caller();
    const scoped = caller({ moderatorCategories: ["cat1"] });
    const moderator = caller({ role: 20, staff: true });
    const editor = caller({ role: 40, staff: true });
    for (const name of memberTools) {
      expect(visible(name, member), name).toBe(false);
      // Scoped moderator sees the door; the Manage route redacts
      // email and refuses trust for them (behavior test).
      expect(visible(name, scoped), name).toBe(true);
      expect(visible(name, moderator), name).toBe(true);
      expect(visible(name, editor), name).toBe(true);
    }
  });

  test("sensitive description names Fase 6 actions + classification", () => {
    const d = byName.get("preview_sensitive_action")?.description ?? "";
    const named = ["remove_member", "bulk_members",
      "transfer_owner", "set_category_moderator", "sanction_member",
      "lift_sanction"].filter((action) => d.includes(action));
    expect(named).toHaveLength(6);
    expect(/transfer_owner and bulk_members tier are owner-only/.test(d))
      .toBe(true);
    expect(/no all-filtered/.test(d)).toBe(true);
    // Staff remove/transfer refused in handler classification:
    // transfer falls to owner-only, remove is member.ban row.
    const s = sensitive();
    expect(/"remove_member"/.test(s)).toBe(true);
    expect(/Moderators cannot remove members/.test(s)).toBe(true);
    expect(/ownership transfer/.test(s)).toBe(true);
  });

  test("members admin schemas reject bad shapes", () => {
    const list = writeSchemas.list_members_admin;
    expect(list.safeParse({ search: "x", status: "banned" }).success)
      .toBe(true);
    expect(list.safeParse({ status: "gone" }).success).toBe(false);
    expect(list.safeParse({ all_filtered: true }).success).toBe(false);
    expect(writeSchemas.set_member_trusted.safeParse(
      { member_id: "u2", trusted: true }).success).toBe(true);
    expect(writeSchemas.set_member_trusted.safeParse(
      { member_id: "u2" }).success).toBe(false);
  });
});

describe("operator Fase 7 plans/invites/access visibility", () => {
  const caller = (over: Partial<Caller> = {}): Caller => ({
    userId: "u1", personId: "u1", door: "community-token",
    role: 10, staff: false,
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
    ...over,
  });
  const byName = new Map(communityTools().map((t) => [t.name, t]));
  const fase7 = ["list_plans_admin", "list_invites", "create_invite",
    "revoke_invite", "resend_invite", "list_access_resources",
    "set_resource_gate"];

  test("gate.view row; team yes, member/scoped moderator no", () => {
    for (const name of fase7)
      expect(byName.get(name)?.requires, name).toBe("gate.view");
    for (const name of ["revoke_invite", "resend_invite",
      "set_resource_gate"])
      expect(byName.get(name)?.destructive, name).toBe(true);
    for (const name of ["list_plans_admin", "list_invites",
      "create_invite", "list_access_resources"])
      expect(byName.get(name)?.destructive, name).toBe(false);
    const editor = caller({ role: 40, staff: true });
    const moderator = caller({ role: 20, staff: true });
    const member = caller();
    const scoped = caller({ moderatorCategories: ["cat1"] });
    for (const name of fase7) {
      expect(toolVisibleToCaller(byName.get(name)!, editor), name)
        .toBe(true);
      expect(toolVisibleToCaller(byName.get(name)!, moderator), name)
        .toBe(true);
      expect(toolVisibleToCaller(byName.get(name)!, member), name)
        .toBe(false);
      expect(toolVisibleToCaller(byName.get(name)!, scoped), name)
        .toBe(false);
    }
  });

  test("schemas: classroom kinds refused in resource set, complete gate", () => {
    const ok = (v: unknown) =>
      writeSchemas.set_resource_gate.safeParse(v).success;
    // Course/module/lesson gates live in the classroom tools;
    // the matrix set must never duplicate them.
    for (const kind of ["course", "module", "lesson"])
      expect(ok({ kind, id: "x1", gate_tier: "member",
        gate_level: 0 }), kind).toBe(false);
    for (const kind of ["quest", "event", "category", "post"])
      expect(ok({ kind, id: "x1", gate_tier: "premium",
        gate_level: 0 }), kind).toBe(true);
    // Partial gate would silently reset the level: refused.
    expect(ok({ kind: "quest", id: "x1", gate_tier: "free" }))
      .toBe(false);
    expect(ok({ kind: "quest", id: "x1", gate_level: 0 }))
      .toBe(false);
    // Read-only is category-only; post inherit is explicit null.
    expect(ok({ kind: "quest", id: "x1", gate_tier: "member",
      gate_level: 0, gate_read_only: true })).toBe(false);
    expect(ok({ kind: "category", id: "x1", gate_tier: "member",
      gate_level: 0, gate_read_only: true })).toBe(true);
    expect(ok({ kind: "post", id: "x1", gate_tier: null }))
      .toBe(true);
    expect(ok({ kind: "post", id: "x1", gate_tier: null,
      gate_level: 2 })).toBe(false);
  });
});
