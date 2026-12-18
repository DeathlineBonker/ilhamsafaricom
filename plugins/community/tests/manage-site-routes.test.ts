// Manage registry + dispatch (Kontrak H §3b): ONE registry in
// manage-routes.ts builds both doors — EmDash plugin routes (host
// permission only, input validated once in dispatch) and
// /api/community/manage/<route> so BA-only staff/moderators can
// work without an EmDash session. 15 routes; identity +
// payment-desk website-only with written reasons; approvals dead.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  MANAGE_ROUTE_ACCESS,
  MANAGE_ROUTE_REGISTRY,
  type ManageRouteDef,
  MANAGE_ROUTES,
  ManageRouteError,
  canAccessManageRoute,
  handleManageRoute,
  manageErrorMessage,
} from "../src/manage-routes";
import type { ActorContext } from "../src/admin-team";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

const actor = (over: Partial<ActorContext> = {}): ActorContext => ({
  userId: "u1", role: 10, isOwner: false, moderatorCategories: [], ...over,
});
const member = actor();
const assignedModerator = actor({ moderatorCategories: ["cat1"] });
const globalModerator = actor({ moderatorCategories: [""] });
const staff = actor({ role: 20 });
const admin = actor({ role: 50 });
const owner = actor({ role: 10, isOwner: true });

const MODERATOR_ROUTES = ["summary", "moderation", "moderate", "members"];
const STAFF_ROUTES = [
  "overview", "update", "categories", "tiers", "invites",
  "events", "quests", "resources", "identity", "payment-desk",
];
// Classroom manager = Editor (40)+ (Henry 2026-12-17), not generic staff.
const CLASSROOM_ROUTES = ["classroom"];

describe("manage site routes: access table", () => {
  test("all 15 registry routes (13 plugin + identity + payment desk) have a base gate; approvals dead", () => {
    expect([...MANAGE_ROUTES].sort()).toEqual(
      [...MODERATOR_ROUTES, ...STAFF_ROUTES, ...CLASSROOM_ROUTES].sort());
    for (const r of MODERATOR_ROUTES)
      expect(MANAGE_ROUTE_ACCESS[r as keyof typeof MANAGE_ROUTE_ACCESS]).toBe("moderator");
    for (const r of STAFF_ROUTES)
      expect(MANAGE_ROUTE_ACCESS[r as keyof typeof MANAGE_ROUTE_ACCESS]).toBe("staff");
    expect(MANAGE_ROUTE_ACCESS.classroom).toBe("classroom");
    expect(MANAGE_ROUTES).toHaveLength(15);
    expect(MANAGE_ROUTES).not.toContain("approvals" as never);
    // Website-only exceptions carry a written reason; every other
    // route carries the plugin-door host permission.
    for (const [route, def] of Object.entries(MANAGE_ROUTE_REGISTRY) as [string, ManageRouteDef][]) {
      if (def.pluginPermission) expect(def.websiteOnly, route).toBeUndefined();
      else expect(def.websiteOnly?.length, route).toBeGreaterThan(20);
    }
    expect(MANAGE_ROUTE_REGISTRY.identity.websiteOnly).toContain("both door sessions");
    expect(MANAGE_ROUTE_REGISTRY["payment-desk"].websiteOnly).toContain("Cashier desk");
  });

  test("overview is staff+ (plugins:manage host gate replaced), never assigned moderator", () => {
    expect(canAccessManageRoute("overview", assignedModerator)).toBe(false);
    expect(canAccessManageRoute("overview", globalModerator)).toBe(false);
    expect(canAccessManageRoute("overview", member)).toBe(false);
    expect(canAccessManageRoute("overview", staff)).toBe(true);
    expect(canAccessManageRoute("overview", admin)).toBe(true);
    expect(canAccessManageRoute("overview", owner)).toBe(true);
  });

  test("assigned moderator reaches moderation surfaces only", () => {
    for (const r of MODERATOR_ROUTES)
      expect(canAccessManageRoute(r, assignedModerator)).toBe(true);
    for (const r of [...STAFF_ROUTES, ...CLASSROOM_ROUTES])
      expect(canAccessManageRoute(r, assignedModerator)).toBe(false);
  });

  test("plain member reaches nothing; Editor/admin/owner reach classroom, staff does not", () => {
    const editor = actor({ role: 40 });
    const author = actor({ role: 30 });
    for (const r of MANAGE_ROUTES) {
      expect(canAccessManageRoute(r, member)).toBe(false);
      expect(canAccessManageRoute(r, admin)).toBe(true);
      expect(canAccessManageRoute(r, owner)).toBe(true);
      expect(canAccessManageRoute(r, editor)).toBe(true);
      // Generic staff (20) and Author (30) keep staff routes only.
      expect(canAccessManageRoute(r, staff)).toBe(r !== "classroom");
      expect(canAccessManageRoute(r, author)).toBe(r !== "classroom");
    }
    expect(canAccessManageRoute("nope", owner)).toBe(false);
  });
});

describe("manage site routes: dispatch authz (fake actor, no DB)", () => {
  const resolve = (ctx: ActorContext) => async () => ctx;
  const user = { id: "u1", role: 10, email: "u1@example.com" };

  test("anon is 401, unknown route is 404", async () => {
    await expect(handleManageRoute("summary", {}, null))
      .rejects.toMatchObject({ status: 401 });
    await expect(handleManageRoute("summary", {}, { id: "", role: 50 }))
      .rejects.toMatchObject({ status: 401 });
    await expect(handleManageRoute("nope", {}, user, { resolveActor: resolve(owner) }))
      .rejects.toMatchObject({ status: 404 });
  });

  test("member is 403 on moderator and staff routes alike", async () => {
    for (const r of ["summary", "overview", "tiers", "classroom", "members"]) {
      const err = (await handleManageRoute(r, {}, user, { resolveActor: resolve(member) })
        .catch((e) => e)) as ManageRouteError;
      expect(err).toBeInstanceOf(ManageRouteError);
      expect(err.status).toBe(403);
    }
  });

  test("assigned moderator is 403 on overview/classroom/tiers/update", async () => {
    for (const r of ["overview", "classroom", "tiers", "update", "invites", "events"]) {
      const err = (await handleManageRoute(r, {}, user, { resolveActor: resolve(assignedModerator) })
        .catch((e) => e)) as ManageRouteError;
      expect(err).toBeInstanceOf(ManageRouteError);
      expect(err.status).toBe(403);
    }
  });

  test("dispatch validates input once: invalid action rejected before handler", async () => {
    // Kontrak I replacement for the def.input.parse string lock:
    // an allowed moderator with a bogus action gets the registry
    // schema's rejection, never the handler's no-op success.
    await expect(handleManageRoute("moderate", { action: "bogus" }, user,
      { resolveActor: resolve(assignedModerator) })).rejects.toThrow();
  });

  test("moderator moderate with no target is an honest error, not a no-op success", async () => {
    // Stage 8 slice 1: a known mutation missing fields must not
    // answer success the UI would toast as done.
    const err = (await handleManageRoute("moderate", { action: "approve" }, user,
      { resolveActor: resolve(assignedModerator) }).catch((e) => e)) as ManageRouteError;
    expect(err).toBeInstanceOf(ManageRouteError);
    expect(err.status).toBe(400);
    expect(err.message).toContain("Missing required field(s) for approve: target_type, target_id");
  });

  test("Editor classroom unknown action errors honestly; staff/Author classroom is 403; tiers money stays owner-only", async () => {
    const editor = actor({ role: 40 });
    const err0 = (await handleManageRoute("classroom", { action: "list" }, { ...user, role: 40 },
      { resolveActor: resolve(editor) }).catch((e) => e)) as ManageRouteError;
    expect(err0).toBeInstanceOf(ManageRouteError);
    expect(err0.status).toBe(400);
    expect(err0.message).toContain("Unknown classroom action: list");
    for (const [role, a] of [[20, staff], [30, actor({ role: 30 })]] as const) {
      const err = (await handleManageRoute("classroom", { action: "list" },
        { ...user, role }, { resolveActor: resolve(a) }).catch((e) => e)) as ManageRouteError;
      expect(err.status).toBe(403);
    }
    await expect(handleManageRoute("tiers",
      { action: "assign", user_id: "u2", slot: "premium", duration_days: 30 },
      { ...user, role: 20 }, { resolveActor: resolve(staff) }))
      .rejects.toThrow("Only the community owner can change billing/plans");
    await expect(handleManageRoute("classroom",
      { action: "gate.set", target: "course", target_id: "c1", gate_tier: "premium" },
      { ...user, role: 40 }, { resolveActor: resolve(editor) }))
      .rejects.toThrow("Only the community owner can set access gates.");
  });

  test("error surface: staff explanations pass, internals collapse", () => {
    expect(manageErrorMessage(new Error("Only the community owner can set access gates.")))
      .toEqual({ status: 403, message: "Only the community owner can set access gates." });
    expect(manageErrorMessage(new Error("Email is not configured yet. Set up Mailketing first.")))
      .toEqual({ status: 400, message: "Email is not configured yet. Set up Mailketing first." });
    expect(manageErrorMessage(new Error("D1_ERROR: no such table: secret")))
      .toEqual({ status: 500, message: "Request failed. Try again shortly." });
  });
});

describe("manage site routes: callers switched, plugin door stays", () => {
  test("admin api BASE is the site door, no plugin BASE", () => {
    const api = src("plugins/community/src/admin/api.ts");
    expect(api).toContain('const BASE = "/api/community/manage"');
    expect(api).not.toContain("/_emdash/api/plugins/community");
  });

  test("member-api allowlist + members/calendar callers use site door", () => {
    const memberApi = src("plugins/community/src/member-api.ts");
    expect(memberApi).toContain('"/api/community/manage/tiers"');
    expect(memberApi).toContain('"/api/community/manage/events"');
    expect(memberApi).not.toContain("/_emdash/api/plugins/community");
    expect(src("src/pages/community/[slug]/members.astro"))
      .toContain('memberJson("/api/community/manage/tiers"');
    expect(src("src/pages/community/[slug]/calendar.astro"))
      .toContain('memberJson<any>("/api/community/manage/events"');
  });

  test("site route: origin + header + viewer/legacy identity + envelope", () => {
    const route = src("src/pages/api/community/manage/[route].ts");
    // Kontrak G: one csrfGuard (Origin + header) in src/lib/api.ts.
    expect(route).toContain("csrfGuard(request, HEADERS)");
    // viewerUser(locals on this same route file is locked once in
    // manage-viewer-gate.test.ts (exact duplicate, Kontrak I).
    expect(route).toContain("fail(401");
    expect(route).toContain("apiOk(data, 200, HEADERS)");
    expect(route).toContain("sendSiteEmail");
    expect(route).not.toContain("sendViaMailketing");
  });

  test("plugin door is built from the registry, no second route list", () => {
    const plugin = src("plugins/community/src/plugin.ts");
    // Kontrak I: registry-built door is proven by behaviour below
    // (exact non-MCP route set + host permission per route + anon
    // handler==dispatch parity), not by registry name strings.
    expect(plugin).not.toContain("[SUMMARY_ROUTE]");
    // Zod dobel dead: no host input schema at the plugin door;
    // dispatch parses the registry schema once (behaviour: invalid
    // moderate action is rejected in the dispatch authz suite).
    expect(plugin).not.toContain("InputSchema");
    const dispatch = src("plugins/community/src/manage-routes.ts");
    expect(dispatch.match(/\.parse\(body\)/g)).toBeNull();
  });

  test("summary sends finished decisions; UI need not re-derive", () => {
    const dispatch = src("plugins/community/src/manage-routes.ts");
    expect(dispatch).toContain("const decisions = {");
    expect(dispatch).toContain("assigned_moderator:");
    expect(dispatch).toContain("capabilities, decisions");
  });
});

describe("manage dispatch: one implementation, two doors (Tahap 4 §3.1)", () => {
  const PLUGIN_ROUTES = [
    "summary", "overview", "update", "moderation", "moderate", "tiers",
    "invites", "classroom", "events", "quests", "members", "resources",
    "categories",
  ];
  // Host permission per plugin route, exactly as before delegation.
  const HOST_PERMISSION: Record<string, string> = {
    summary: "content:read", overview: "plugins:manage",
    update: "content:read", moderation: "content:read",
    moderate: "content:read", tiers: "plugins:manage",
    invites: "plugins:manage", classroom: "content:edit_any",
    events: "plugins:manage", quests: "plugins:manage",
    members: "content:read", resources: "plugins:manage",
    categories: "plugins:manage",
  };

  test("handler logic lives in manage-routes.ts only; plugin.ts delegates", () => {
    const plugin = src("plugins/community/src/plugin.ts");
    const dispatch = src("plugins/community/src/manage-routes.ts");
    const site = src("src/pages/api/community/manage/[route].ts");
    // Site door calls the dispatch (Astro route, string wiring).
    // Plugin-door delegation is proven by behaviour below: anon
    // handler == dispatch for all 13 routes (Kontrak I).
    expect(site).toContain("handleManageRoute(");
    expect(site).toContain("plugins/community/src/manage-routes");
    // No handler bodies left in plugin.ts: no domain calls, no
    // authorization/business-rule strings, no lazy domain loaders.
    for (const marker of [
      "getSummary(", "overviewStats(", "updateCommunity(",
      "moderationQueue(", "hiddenContent(", "listTiers(",
      "createInvite(", "createCourse(", "createEvent(",
      "createQuest(", "listMembers(", "listResources(",
      "createCategory(", "businessSettingChanges(", "logAdmin(",
      "Only the community owner", "actorContext(",
      // (cron legitimately imports ./tiers for the plan sweep)
      'import("./store")', 'import("./feed")',
      'import("./classroom")', 'import("./members")',
      'import("./admin-team")',
    ]) expect(plugin, marker).not.toContain(marker);
    // The dispatch is where those bodies live. (businessSettingChanges(
    // in dispatch is locked in audit2/referral; "Only the community
    // owner" answers are behaviour-proven in authority-proof + the
    // dispatch authz suite above — exact duplicates, Kontrak I.)
    for (const marker of [
      "getSummary(", "listTiers(", "createCourse(", "listMembers(",
    ]) expect(dispatch, marker).toContain(marker);
    // Every plugin Manage route is one registry-built delegation;
    // the permission each carries is behaviour-proven next test.
    expect(plugin.match(/handler: manageRoute\(/g)).toHaveLength(1);
  });

  test("plugin door keeps exact host permission per route", async () => {
    const { createPlugin } = await import("../src/plugin");
    const routes = (createPlugin() as any).routes;
    // Exact Manage set on the plugin door (MCP routes aside): no
    // second/hand-added route list can hide beside the registry.
    expect(Object.keys(routes).filter((r) => !r.startsWith("mcp/")).sort())
      .toEqual([...PLUGIN_ROUTES].sort());
    for (const r of PLUGIN_ROUTES)
      expect(routes[r]?.permission, r).toBe(HOST_PERMISSION[r]);
    // identity/payment-desk are website-only (registry reasons);
    // approvals is dead on both doors.
    expect(routes.approvals).toBeUndefined();
    expect(routes.identity).toBeUndefined();
    expect(routes["payment-desk"]).toBeUndefined();
    // No second zod at the host door.
    for (const r of PLUGIN_ROUTES) expect(routes[r]?.input, r).toBeUndefined();
  });

  test("response parity fixture: plugin handler == dispatch (anon, all 13)", async () => {
    const { createPlugin } = await import("../src/plugin");
    const routes = (createPlugin() as any).routes;
    for (const r of PLUGIN_ROUTES) {
      const viaPlugin = await routes[r].handler({ input: {}, user: null })
        .catch((e: unknown) => e);
      const viaDispatch = await handleManageRoute(r, {}, null)
        .catch((e: unknown) => e);
      expect(viaPlugin, r).toBeInstanceOf(ManageRouteError);
      expect(
        { status: (viaPlugin as ManageRouteError).status,
          message: (viaPlugin as Error).message }, r,
      ).toEqual(
        { status: (viaDispatch as ManageRouteError).status,
          message: (viaDispatch as Error).message });
    }
  });
});

describe("manage jujur (Stage 8 slice 1): missing fields / unknown action never fall through to list", () => {
  const resolve = (ctx: ActorContext) => async () => ctx;
  const user = { id: "u1", role: 10, email: "u1@example.com" };
  const editor = actor({ role: 40 });

  // One known mutation per route with its required field(s) missing.
  // Validation runs before any domain/DB call, so no DB is needed:
  // the honest 400 itself proves nothing was saved or listed.
  const CASES: [string, Record<string, unknown>, ActorContext, string][] = [
    ["overview", { action: "review-status" }, staff, "id, status"],
    ["moderate", { action: "bulk-hide" }, assignedModerator, "items"],
    ["moderate", { action: "signal-dismiss" }, staff, "target_id"],
    ["tiers", { action: "update" }, owner, "slot"],
    ["tiers", { action: "offer-upsert", slot: "premium" }, owner, "price_idr"],
    ["tiers", { action: "offer-delete" }, owner, "offer_id"],
    ["tiers", { action: "revoke-tier" }, owner, "user_id"],
    ["tiers", { action: "assign", slot: "premium" }, owner, "user_id"],
    ["tiers", { action: "override", user_id: "u2" }, owner, "resource_type, resource_id"],
    ["invites", { action: "revoke" }, staff, "id"],
    ["invites", { action: "bulk-revoke", ids: [] }, staff, "ids"],
    ["invites", { action: "resend" }, staff, "id"],
    ["invites", { action: "email", tier: "premium" }, owner, "email"],
    ["classroom", { action: "create-course" }, editor, "title"],
    ["classroom", { action: "update-course", course_id: "c1" }, editor, "title"],
    ["classroom", { action: "delete-course" }, editor, "course_id"],
    ["classroom", { action: "bulk-courses", ids: ["c1"] }, editor, "bulk_action"],
    ["classroom", { action: "gate.set", target: "course" }, owner, "target_id"],
    ["classroom", { action: "create-lesson", course_id: "c1" }, editor, "title"],
    ["classroom", { action: "reorder", target: "lesson", target_id: "l1" }, editor, "direction"],
    ["events", { action: "create" }, staff, "title"],
    ["events", { action: "update", title: "X" }, staff, "id"],
    ["events", { action: "delete" }, staff, "id"],
    ["quests", { action: "create" }, staff, "title"],
    ["quests", { action: "update", title: "X" }, staff, "id"],
    ["quests", { action: "delete" }, staff, "id"],
    ["quests", { action: "review", submission_id: "s1" }, staff, "decision"],
    ["members", { action: "detail" }, staff, "user_id"],
    ["members", { action: "moderator", user_id: "u2" }, staff, "assign"],
    ["members", { action: "sanction", user_id: "u2" }, staff, "sanction_kind"],
    ["members", { action: "sanction-lift" }, staff, "sanction_id"],
    ["members", { action: "trusted", user_id: "u2" }, staff, "trusted"],
    ["members", { action: "status", user_id: "u2" }, staff, "status"],
    ["members", { action: "bulk" }, staff, "bulk_action"],
    ["members", { action: "bulk", bulk_action: "trust" }, staff, "ids"],
    ["members", { action: "transfer-owner" }, owner, "user_id"],
    ["resources", { action: "set", kind: "course" }, owner, "id"],
    ["resources", { action: "bulk-set", items: [] }, owner, "items"],
    ["categories", { action: "create" }, staff, "label"],
    ["categories", { action: "rename", id: "c1" }, staff, "label"],
    ["categories", { action: "reorder", id: "c1" }, staff, "direction"],
    ["categories", { action: "delete" }, staff, "id"],
    ["categories", { action: "slowmode", id: "c1" }, staff, "slowmode_seconds"],
  ];

  test("every route: known mutation missing fields -> 400 naming the fields, never a list", async () => {
    for (const [route, body, ctx, fields] of CASES) {
      const err = (await handleManageRoute(route, body, user,
        { resolveActor: resolve(ctx) }).catch((e) => e)) as ManageRouteError;
      expect(err, `${route} ${String(body.action)}`).toBeInstanceOf(ManageRouteError);
      expect(err.status, `${route} ${String(body.action)}`).toBe(400);
      expect(err.message, `${route} ${String(body.action)}`)
        .toContain(`Missing required field(s) for ${String(body.action)}: ${fields}`);
      expect(err.message).toContain("Nothing was saved.");
    }
  });

  test("unknown action on passthrough routes -> 400, not stats/queue", async () => {
    for (const [route, ctx] of [["overview", staff], ["moderation", assignedModerator]] as const) {
      const err = (await handleManageRoute(route, { action: "bogus" }, user,
        { resolveActor: resolve(ctx) }).catch((e) => e)) as ManageRouteError;
      expect(err, route).toBeInstanceOf(ManageRouteError);
      expect(err.status, route).toBe(400);
      expect(err.message, route).toContain(`Unknown ${route} action: bogus`);
    }
  });

  test("offer price 0 is rejected visibly before any save", async () => {
    const err = (await handleManageRoute("tiers",
      { action: "offer-upsert", slot: "premium", duration_days: 30, price_idr: 0 },
      user, { resolveActor: resolve(owner) }).catch((e) => e)) as ManageRouteError;
    expect(err).toBeInstanceOf(ManageRouteError);
    expect(err.status).toBe(400);
    expect(err.message).toContain("Offer price must be above Rp0");
  });

  test("UI guard: ClassroomTab checks ok===false before any success toast", () => {
    const tab = src("plugins/community/src/admin/ClassroomTab.tsx");
    const act = tab.slice(tab.indexOf("const act ="));
    expect(act.indexOf("out.ok === false")).toBeGreaterThan(-1);
    expect(act.indexOf("out.ok === false")).toBeLessThan(act.indexOf("notify(msg)"));
  });

  test("UI guard: no swallowed load/search catch left in the slice-1 tabs", () => {
    for (const f of [
      "plugins/community/src/admin/PlansTab.tsx",
      "plugins/community/src/admin/MembersTab.tsx",
      "plugins/community/src/admin/OverviewTab.tsx",
      "plugins/community/src/admin/ResourcesTab.tsx",
      "plugins/payment/src/PaymentDesk.tsx",
    ]) {
      const text = src(f);
      expect(text, f).not.toContain(".catch(() => {})");
      expect(text, f).not.toContain(".catch(() => undefined)");
    }
  });
});
