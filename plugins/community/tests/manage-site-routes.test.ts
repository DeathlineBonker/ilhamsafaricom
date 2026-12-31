// Manage registry + dispatch: ONE registry in manage-routes.ts
// behind the one site door /api/community/manage/<route> (Better
// Auth viewer + membership role). The EmDash plugin host registers
// no Manage routes and no MCP tools. 15 routes; identity route and
// approvals dead; payment-desk website-only with written reason.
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
const editor = actor({ role: 40 });
const admin = actor({ role: 50 });
const owner = actor({ role: 10, isOwner: true });

const MODERATOR_ROUTES = ["summary", "moderation", "moderate", "members", "quests"];
const STAFF_ROUTES = [
  "overview", "update", "categories", "tiers", "invites",
  "resources", "analytics", "payment-desk",
];
// Classroom manager = Editor (40)+ (Henry 2026-12-17), not generic staff.
const CLASSROOM_ROUTES = ["classroom", "events"];

describe("manage site routes: access table", () => {
  test("all 15 registry routes have a base gate; approvals + identity dead", () => {
    expect([...MANAGE_ROUTES].sort()).toEqual(
      [...MODERATOR_ROUTES, ...STAFF_ROUTES, ...CLASSROOM_ROUTES].sort());
    for (const r of MODERATOR_ROUTES)
      expect(MANAGE_ROUTE_ACCESS[r as keyof typeof MANAGE_ROUTE_ACCESS]).toBe("moderator");
    for (const r of STAFF_ROUTES)
      expect(MANAGE_ROUTE_ACCESS[r as keyof typeof MANAGE_ROUTE_ACCESS]).toBe("team");
    expect(MANAGE_ROUTE_ACCESS.classroom).toBe("classroom");
    expect(MANAGE_ROUTES).toHaveLength(15);
    expect(MANAGE_ROUTES).not.toContain("approvals" as never);
    // One door only: no plugin-door permission anywhere.
    for (const def of Object.values(MANAGE_ROUTE_REGISTRY) as ManageRouteDef[])
      expect((def as any).pluginPermission).toBeUndefined();
    expect(MANAGE_ROUTES).not.toContain("identity" as never);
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
      // Moderator (20) reaches team+review, not Editor surfaces.
      expect(canAccessManageRoute(r, staff)).toBe(r !== "classroom" && r !== "events");
      expect(canAccessManageRoute(r, author)).toBe(r !== "classroom" && r !== "events");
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

  test("analytics route: non-owner staff 403, owner reaches handler gate", async () => {
    for (const ctx of [member, staff, editor, admin]) {
      const err = (await handleManageRoute("analytics", { action: "view" },
        user, { resolveActor: resolve(ctx) }).catch((e) => e)) as ManageRouteError;
      expect(err).toBeInstanceOf(ManageRouteError);
      expect(err.status).toBe(403);
    }
    // Owner passes the owner gate; the analytics door itself may
    // fail in test env without DB, but never with the owner 403.
    const ownerErr = (await handleManageRoute("analytics",
      { action: "nope" }, user, { resolveActor: resolve(owner) })
      .catch((e) => e)) as ManageRouteError;
    expect(ownerErr.message).not.toContain("Only the community owner");
    const members = src("plugins/community/src/admin/MembersTab.tsx");
    expect(members).not.toContain('value="admin"');
    expect(members).not.toContain(">Admin<");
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
    // "list" is dead (registry contract 2026-12-25): the schema
    // refuses it before the handler, honest 400 at the surface.
    const err0 = await handleManageRoute("classroom", { action: "list" },
      { ...user, role: 40 },
      { resolveActor: resolve(editor) }).catch((e) => e);
    expect(manageErrorMessage(err0).status).toBe(400);
    for (const [role, a] of [[20, staff], [30, actor({ role: 30 })]] as const) {
      const err = (await handleManageRoute("classroom", { action: "list-admin" },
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

describe("manage site routes: one door", () => {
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

  test("site route: origin + header + viewer identity + envelope", () => {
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

  test("plugin host registers no Manage routes", () => {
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

describe("manage dispatch: one implementation, one door", () => {
  test("handler logic lives in manage-routes.ts only; plugin host has no Manage routes", async () => {
    const plugin = src("plugins/community/src/plugin.ts");
    const site = src("src/pages/api/community/manage/[route].ts");
    expect(site).toContain("handleManageRoute(");
    for (const marker of ["getSummary(", "listTiers(", "createCourse(", "listMembers("])
      expect(plugin, marker).not.toContain(marker);
    const { createPlugin } = await import("../src/plugin");
    const routes = (createPlugin() as any).routes;
    // No routes at all on the plugin host: no Manage, no MCP
    // (personal-token endpoint is the only community MCP door).
    expect(routes ?? {}).toEqual({});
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
    ["events", { action: "create" }, editor, "title"],
    ["events", { action: "update", title: "X" }, editor, "id"],
    ["events", { action: "delete" }, editor, "id"],
    ["quests", { action: "create" }, editor, "title"],
    ["quests", { action: "update", title: "X" }, editor, "id"],
    ["quests", { action: "delete" }, editor, "id"],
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

  test("unknown action on overview/moderation -> schema 400, not stats/queue", async () => {
    // Passthrough died (registry contract 2026-12-25): explicit
    // schemas refuse unknown actions before the handler.
    for (const [route, ctx] of [["overview", staff], ["moderation", assignedModerator]] as const) {
      const err = await handleManageRoute(route, { action: "bogus" }, user,
        { resolveActor: resolve(ctx) }).catch((e) => e);
      expect(manageErrorMessage(err).status, route).toBe(400);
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

describe("email health display guards", () => {
  test("cron dibaca Kysely, paymentError eksplisit, label kredit ada", () => {
    const all = [
      src("src/pages/api/community/manage/[route].ts"),
      src("plugins/community/src/manage-routes.ts"),
      src("plugins/community/src/admin/OverviewTab.tsx"),
    ].join("\n");
    // Role/structure, not the T3-shortened sentences: cron read via
    // Kysely, paymentError carried through, a 7-day credit figure
    // labelled as email credits, alive/last-run + unreadable states.
    expect(/selectFrom\("_emdash_cron_tasks"\)/.test(all)).toBe(true);
    expect((all.match(/paymentError/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(/email credits \(7d\)/i.test(all)).toBe(true);
    expect(/alive · last run/.test(all)).toBe(true);
    expect(/could not be read/.test(all)).toBe(true);
    expect(all).not.toContain("unknown (cron table unreadable)");
    expect(all).not.toContain("cashierEmailStatus().catch(() => null)");
  });
});

describe("Fase 1 satu pintu: assign Standard requires explicit mode", () => {
  const resolve = (ctx: ActorContext) => async () => ctx;
  const user = { id: "u1", role: 10, email: "u1@example.com" };
  test("standard without mode -> 400 naming both choices, nothing saved", async () => {
    const err = (await handleManageRoute("tiers",
      { action: "assign", slot: "standard", user_id: "u2" },
      user, { resolveActor: resolve(owner) }).catch((e) => e)) as ManageRouteError;
    expect(err).toBeInstanceOf(ManageRouteError);
    expect(err.status).toBe(400);
    expect(['mode "scheduled" (at expiry)',
      '"immediate" (end paid access now)', "Nothing was saved."]
      .every((x) => err.message.includes(x))).toBe(true);
  });
  test("route source: no silent scheduled default for Standard", () => {
    const routes = src("plugins/community/src/manage-routes.ts");
    expect(routes.indexOf('i.slot === "standard" && i.mode === undefined'))
      .toBeGreaterThan(-1);
    expect(routes.indexOf("Choose when Standard starts")).toBeGreaterThan(-1);
  });
});
