// Manage dispatch (BA B2 + Tahap 4 §3.1): ONE handler implementation
// in manage-routes.ts behind two doors — EmDash plugin routes
// (host schema + permission only) and /api/community/manage/<route>
// so BA-only staff/moderators can work without an EmDash session.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  MANAGE_ROUTE_ACCESS,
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
  "events", "quests", "resources", "approvals", "identity", "payment-desk",
];
// Classroom manager = Editor (40)+ (Henry 2026-12-17), not generic staff.
const CLASSROOM_ROUTES = ["classroom"];

describe("manage site routes: access table", () => {
  test("all 13 plugin Manage routes + approvals + identity + payment desk have a site-door base gate", () => {
    expect([...MANAGE_ROUTES].sort()).toEqual(
      [...MODERATOR_ROUTES, ...STAFF_ROUTES, ...CLASSROOM_ROUTES].sort());
    for (const r of MODERATOR_ROUTES)
      expect(MANAGE_ROUTE_ACCESS[r as keyof typeof MANAGE_ROUTE_ACCESS]).toBe("moderator");
    for (const r of STAFF_ROUTES)
      expect(MANAGE_ROUTE_ACCESS[r as keyof typeof MANAGE_ROUTE_ACCESS]).toBe("staff");
    expect(MANAGE_ROUTE_ACCESS.classroom).toBe("classroom");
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

  test("moderator moderate with no target is a no-op success (allowed path)", async () => {
    await expect(handleManageRoute("moderate", { action: "approve" }, user,
      { resolveActor: resolve(assignedModerator) })).resolves.toEqual({ count: 0 });
  });

  test("Editor classroom fallthrough succeeds; staff/Author classroom is 403; tiers money stays owner-only", async () => {
    const editor = actor({ role: 40 });
    await expect(handleManageRoute("classroom", { action: "list" }, { ...user, role: 40 },
      { resolveActor: resolve(editor) })).resolves.toEqual({ ok: false });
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
      .toContain('api("/api/community/manage/tiers"');
    expect(src("src/pages/community/[slug]/calendar.astro"))
      .toContain('api("/api/community/manage/events"');
  });

  test("site route: origin + header + viewer/legacy identity + envelope", () => {
    const route = src("src/pages/api/community/manage/[route].ts");
    expect(route).toContain('request.headers.get("Origin")');
    expect(route).toContain('request.headers.get("X-EmDash-Request") !== "1"');
    expect(route).toContain("viewer.personId");
    expect(route).toContain("viewer.effectiveRole");
    expect(route).toContain("fail(401");
    expect(route).toContain("{ success: true, data }");
    expect(route).toContain("sendViaMailketing");
  });

  test("plugin routes remain for the EmDash admin host (parallel door)", () => {
    const plugin = src("plugins/community/src/plugin.ts");
    expect(plugin).toContain("[SUMMARY_ROUTE]");
    expect(plugin).toContain("[OVERVIEW_ROUTE]");
    expect(plugin).toContain('permission: "plugins:manage"');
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
    // Both doors call the same dispatch.
    expect(plugin).toContain('await import("./manage-routes")');
    expect(plugin).toContain("handleManageRoute(");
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
    // The dispatch is where those bodies live.
    for (const marker of [
      "getSummary(", "listTiers(", "createCourse(", "listMembers(",
      "businessSettingChanges(", "Only the community owner",
    ]) expect(dispatch, marker).toContain(marker);
    // Every plugin Manage route is a thin delegation, nothing else.
    expect(plugin.match(/handler: manageRoute\(/g)).toHaveLength(13);
  });

  test("plugin door keeps exact host permission per route", async () => {
    const { createPlugin } = await import("../src/plugin");
    const routes = (createPlugin() as any).routes;
    for (const r of PLUGIN_ROUTES)
      expect(routes[r]?.permission, r).toBe(HOST_PERMISSION[r]);
    // approvals/identity are site-door only, not new plugin surface.
    expect(routes.approvals).toBeUndefined();
    expect(routes.identity).toBeUndefined();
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
