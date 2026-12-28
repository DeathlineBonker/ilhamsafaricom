// Stage 5 MCP member behavior: members connect through the
// personal-token door (/api/community/mcp) only — there is no
// EmDash MCP host registration. Role comes from the membership
// row (member|staff|editor|admin; owner = owner_user_id);
// moderators/owner act per capability; outside the role is
// rejected, never queued.
// Fixture: real SQLite as D1; membership + personal token only,
// no identity-link rows.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  __resetSchemaReadyForTests, ensureSchema, type D1DatabaseLike,
} from "../src/schema";
import { resolveMcpCaller } from "../src/mcp/access-token";
import { visibleTools } from "../src/mcp/endpoint";
import { callerCan, isOwnerCaller } from "../src/mcp/guard";
import { communityTools } from "../src/mcp/tools";
// authorize.ts imports the Workers OAuth Provider, which needs
// cloudflare:workers at import time; mock the module surface the
// consent logic uses, then import the real handler.
// @ts-ignore - bun:test types are supplied by Bun.
import { mock } from "bun:test";
mock.module("@cloudflare/workers-oauth-provider", () => {
  class AuthorizationError extends Error {
    code: string; description: string; redirectTo?: string;
    constructor(code: string, options: any = {}) {
      super(options.description ?? code);
      this.code = code; this.description = options.description ?? code;
      this.redirectTo = options.redirectTo;
    }
  }
  class CimdFetchError extends Error {}
  return { AuthorizationError, CimdFetchError,
    getOAuthApi: () => { throw new Error("no provider in tests"); } };
});
const { handleAuthorize, isOAuthProviderRoute,
  normalizeClientRegistration, normalizeTokenRequest,
  oauthProviderOptions } =
  await import("../src/mcp/authorize");
const { AuthorizationError } = await import(
  "@cloudflare/workers-oauth-provider");

function d1(db: any): D1DatabaseLike {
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

const gateStub = async () => ({
  activeMember: true, tier: "standard", tier_expires_at: null, points: 0,
  level: 1, overrides: new Set<string>(), read_only: false,
  pending_tier: null, pending_starts_at: null,
}) as any;

async function freshDb() {
  const raw = new Database(":memory:");
  const db = d1(raw);
  __resetSchemaReadyForTests();
  await ensureSchema(db);
  const now = new Date().toISOString();
  // Membership is the whole fixture identity: role stamped on the
  // row, ba_user_id naming the Better Auth account that owns it.
  const member = (personId: string, status = "active", role = "member") =>
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, role, ba_user_id)
      VALUES (?, 'sdq', ?, ?, ?, ?, ?, ?)`)
      .run(`sdq:${personId}`, personId, `${personId}@example.com`,
        status, now, role, `ba:${personId}`);
  const setOwner = (personId: string) =>
    raw.query("UPDATE community SET owner_user_id = ? WHERE id = 'sdq'")
      .run(personId);
  const community = {
    id: "sdq", slug: "sdq", name: "Self Dev Quest", description: "",
    visibility: "public", cover_url: "", join_mode: "open",
    moderation_default: "first_time", post_min_level: 0,
    comment_min_level: 0, leaderboard_min_level: 0,
    owner_user_id: null as string | null,
  } as any;
  const deps = { community, gateContextFn: gateStub };
  return { raw, db, member, setOwner, community, deps };
}

describe("fase2 oauth registry", () => {
  test("one registry, readOnly flags; no EmDash host registration", () => {
    const tools = communityTools();
    // 99 + 7 Fase 7 plans/invites/access tools + 2 Fase 8
    // analytics report/test tools.
    expect(tools).toHaveLength(126);
    const readOnly = tools.filter((t) => t.readOnly).map((t) => t.name);
    expect(readOnly).toHaveLength(39); // staff settings/analytics/payment reads need write scope
    expect(readOnly).toContain("get_my_profile");
    expect(readOnly).toContain("list_courses_admin");
    // The two new staff reads are readOnly (but privileged:
    // write scope + capability, proven in visible-tools below).
    expect(readOnly).toContain("search_resources");
    expect(readOnly).toContain("list_categories_admin");
    for (const write of ["set_module_gate", "move_course",
      "move_module", "bulk_courses", "rename_category",
      "reorder_category", "delete_category", "update_event",
      "delete_event", "update_quest", "delete_quest",
      "reorder_quest", "review_quest_submission",
      "withdraw_quest_submission"])
      expect(readOnly, write).not.toContain(write);
    for (const read of ["list_events_admin", "get_event_admin",
      "list_quests_admin", "get_quest_admin",
      "list_quest_submissions", "list_moderation_queue",
      "list_hidden_content", "get_overview_stats",
      "list_admin_log", "list_reviews_admin",
      "get_email_outbox_status"])
      expect(readOnly, read).toContain(read);
    for (const write of ["set_category_slowmode", "bulk_moderate",
      "dismiss_review_signal", "set_review_status",
      "requeue_email_outbox", "cleanup_orphan_uploads"])
      expect(readOnly, write).not.toContain(write);
    expect(readOnly).not.toContain("create_post");
    expect(readOnly).not.toContain("moderate");
    expect(readOnly).not.toContain("confirm_sensitive_action");
    const plugin = readFileSync(
      "plugins/community/src/plugin.ts", "utf8");
    for (const hostFn of ["writeRoutes", "memberReadTools",
      "writeTools", "memberReadRoutes", "writePermissions"])
      expect(plugin, hostFn).not.toContain(hostFn);
  });

  test("token caller: owner carries admin role + moderator categories load", async () => {
    const { db, member, setOwner, community, deps, raw } = await freshDb();
    member("person-owner"); member("person-mod");
    setOwner("person-owner"); community.owner_user_id = "person-owner";
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'person-mod', 'cat-1', 'person-owner', ?)`)
      .run(new Date().toISOString());
    // Owner membership role is plain 'member': owner identity lifts
    // the numeric role so domain checks do not block them.
    const owner = await resolveMcpCaller("person-owner", db, deps);
    expect(owner.role).toBe(50);
    expect(owner.staff).toBe(true);
    expect(owner.door).toBe("community-oauth");
    expect(callerCan(owner, "business.decide")).toBe(true);
    expect(callerCan(owner, "classroom.manage")).toBe(true);
    const mod = await resolveMcpCaller("person-mod", db, deps);
    expect(mod.role).toBe(10);
    expect(mod.moderatorCategories).toEqual(["cat-1"]);
    expect(callerCan(mod, "moderation.queue")).toBe(true);
    expect(callerCan(mod, "member.ban")).toBe(true);
    expect(callerCan(mod, "broadcast")).toBe(false);
    expect(callerCan(mod, "gate.view")).toBe(false);
  });
});

describe("fase2 oauth door caller (live role)", () => {
  test("plain member: member role, no staff, active", async () => {
    const { db, member, deps } = await freshDb();
    member("person-ba");
    const caller = await resolveMcpCaller("person-ba", db, deps);
    expect(caller).toMatchObject({
      personId: "person-ba", role: 10, staff: false,
      activeMember: true, status: "active", door: "community-oauth",
      moderatorCategories: [],
    });
    expect(callerCan(caller, "content.participate")).toBe(true);
    expect(callerCan(caller, "moderation.queue")).toBe(false);
    expect(callerCan(caller, "broadcast")).toBe(false);
    expect(callerCan(caller, "business.decide")).toBe(false);
  });

  test("moderator: category authority, never broadcast/staff", async () => {
    const { db, member, deps, raw } = await freshDb();
    member("person-mod");
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'person-mod', '', 'owner', ?)`)
      .run(new Date().toISOString());
    const caller = await resolveMcpCaller("person-mod", db, deps);
    expect(caller.role).toBe(10);
    expect(caller.staff).toBe(false);
    expect(caller.moderatorCategories).toEqual([""]);
    expect(callerCan(caller, "moderation.queue")).toBe(true);
    expect(callerCan(caller, "member.ban")).toBe(true);
    expect(callerCan(caller, "broadcast")).toBe(false);
    expect(callerCan(caller, "classroom.manage")).toBe(false);
  });

  test("owner person (membership + token): full owner capability", async () => {
    const { db, member, setOwner, community, deps } = await freshDb();
    member("person-owner");
    setOwner("person-owner"); community.owner_user_id = "person-owner";
    const caller = await resolveMcpCaller("person-owner", db, deps);
    expect(caller.role).toBe(50);
    expect(caller.staff).toBe(true);
    for (const cap of ["business.decide", "gate.free", "tier.grant",
      "classroom.manage", "broadcast", "member.exportPii"] as const)
      expect(callerCan(caller, cap), cap).toBe(true);
    expect(await isOwnerCaller(caller, db)).toBe(true);
  });

  test("staff rights only from membership role; plain member never lifts", async () => {
    const { db, member, deps } = await freshDb();
    // Plain membership: no staff rights, whatever the email/name.
    member("person-plain");
    const plain = await resolveMcpCaller("person-plain", db, deps);
    expect(plain.role).toBe(10);
    expect(plain.staff).toBe(false);
    expect(callerCan(plain, "classroom.manage")).toBe(false);
    expect(callerCan(plain, "broadcast")).toBe(false);
    // Staff stamped on the membership: staff gate, no classroom.
    member("person-staff", "active", "moderator");
    const staff = await resolveMcpCaller("person-staff", db, deps);
    expect(staff.role).toBe(20);
    expect(staff.staff).toBe(true);
    expect(callerCan(staff, "broadcast")).toBe(false); // moderator cannot broadcast
    expect(callerCan(staff, "classroom.manage")).toBe(false);
    expect(callerCan(staff, "business.decide")).toBe(false);
    // Editor stamped on the membership: classroom yes, business
    // decisions still owner-only.
    member("person-editor", "active", "editor");
    const editor = await resolveMcpCaller("person-editor", db, deps);
    expect(editor.role).toBe(40);
    expect(editor.staff).toBe(true);
    expect(callerCan(editor, "classroom.manage")).toBe(true);
    expect(callerCan(editor, "broadcast")).toBe(true);
    expect(callerCan(editor, "business.decide")).toBe(false);
    expect(callerCan(editor, "gate.free")).toBe(false);
    // Admin stamped on the membership is still not the owner.
    member("person-admin", "active", "editor");
    const admin = await resolveMcpCaller("person-admin", db, deps);
    expect(admin.role).toBe(40);
    expect(admin.staff).toBe(true);
    expect(callerCan(admin, "business.decide")).toBe(false);
    expect(await isOwnerCaller(admin, db)).toBe(false);
  });
});

describe("fase2 cloudflare oauth foundation", () => {
  test("personal token door is dead; one issuer, Better Auth login", () => {
    const endpoint = readFileSync(
      "plugins/community/src/mcp/endpoint.ts", "utf8");
    const authorize = readFileSync(
      "plugins/community/src/mcp/authorize.ts", "utf8");
    const access = readFileSync(
      "plugins/community/src/mcp/access-token.ts", "utf8");
    const worker = readFileSync("src/worker.ts", "utf8");
    expect(endpoint.includes("createMcpHandler")).toBe(true);
    expect(authorize.includes("resolveViewer")).toBe(true);
    expect(authorize).toContain("props: { person_id: personId }");
    expect(authorize).not.toContain('from "@better-auth/mcp"');
    for (const dead of ["createMcpToken", "authenticateMcpToken",
      "community_mcp_tokens"])
      expect(access, dead).not.toContain(dead);
  });

  test("oauth provider owns only its routes; homepage stays site fetch", () => {
    // Homepage staging 404 (2026-12-26): wrapping every site
    // route through the provider cut `/` and `/id`.
    for (const site of ["/", "/id", "/contact", "/community/sdq",
      "/oauth/authorize", "/posts"])
      expect(isOAuthProviderRoute(site), site).toBe(false);
    for (const oauth of ["/api/community/mcp", "/oauth/token",
      "/oauth/register", "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-protected-resource/api/community/mcp"])
      expect(isOAuthProviderRoute(oauth), oauth).toBe(true);
    const worker = readFileSync("src/worker.ts", "utf8");
    expect(worker).toContain("isOAuthProviderRoute(url.pathname)");
    expect(worker).toContain("return super.fetch(request)");
  });


  test("muse-like registration metadata is normalized, redirects stay strict", async () => {
    const payload = {
      client_name: "Muse",
      redirect_uris: ["https://agent.meta.ai/api/hatch/oauth/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code", "token"],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
      logo_uri: "/logo.png", client_uri: "data:text/plain,x",
      contacts: "support@example.com",
      scope: "mcp:read mcp:write offline_access",
    };
    const req = new Request("https://sdq-dev.nulis.in/oauth/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const out = await (await normalizeClientRegistration(req)).json() as any;
    expect(out.response_types).toEqual(["code"]);
    expect(out.token_endpoint_auth_method).toBe("none");
    expect(out.token_endpoint_auth_methods_supported).toBeUndefined();
    expect(out.logo_uri).toBeUndefined();
    expect(out.client_uri).toBeUndefined();
    expect(out.contacts).toEqual(["support@example.com"]);
    expect(out.redirect_uris).toEqual(payload.redirect_uris);
    const worker = readFileSync("src/worker.ts", "utf8");
    expect(worker).toContain("normalizeClientRegistration(request)");
    expect(worker).toContain('url.pathname === "/oauth/register"');
  });

  test("any-agent token JSON and registration variations normalize safely", async () => {
    // Muse shape: JSON token exchange.
    const muse = new Request("https://sdq-dev.nulis.in/oauth/token", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "authorization_code",
        code: "abc", client_id: "https://agent.example/client.json",
        redirect_uri: "https://agent.example/callback",
        code_verifier: "verifier", resource: "https://sdq-dev.nulis.in/api/community/mcp" }),
    });
    const museOut = await normalizeTokenRequest(muse);
    expect(museOut.headers.get("content-type"))
      .toContain("application/x-www-form-urlencoded");
    const museForm = new URLSearchParams(await museOut.text());
    expect(museForm.get("grant_type")).toBe("authorization_code");
    expect(museForm.get("code_verifier")).toBe("verifier");
    // Other agents: charset, scope array, repeated resource, scalars.
    const other = new Request("https://sdq-dev.nulis.in/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ grant_type: "refresh_token",
        refresh_token: "r", scope: ["mcp:read", "mcp:write"],
        resource: ["https://a.example/mcp", "https://b.example/mcp"],
        client_id: 123, extra: null }),
    });
    const otherForm = new URLSearchParams(
      await (await normalizeTokenRequest(other)).text());
    expect(otherForm.get("scope")).toBe("mcp:read mcp:write");
    expect(otherForm.getAll("resource")).toHaveLength(2);
    expect(otherForm.get("client_id")).toBe("123");
    expect(otherForm.has("extra")).toBe(false);
    // Form body and broken JSON pass through untouched.
    const formReq = new Request("https://sdq-dev.nulis.in/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=r",
    });
    expect(await (await normalizeTokenRequest(formReq)).text())
      .toBe("grant_type=refresh_token&refresh_token=r");
    const broken = new Request("https://sdq-dev.nulis.in/oauth/token", {
      method: "POST", headers: { "content-type": "application/json" },
      body: "{broken",
    });
    expect(await (await normalizeTokenRequest(broken)).text()).toBe("{broken");
    // Registration variations from other agents.
    const reg = new Request("https://sdq-dev.nulis.in/oauth/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Other Agent",
        redirect_uris: "https://agent.example/callback",
        grant_types: ["authorization_code", "urn:ietf:params:oauth:grant-type:device_code", "refresh_token"],
        response_types: ["code"], token_endpoint_auth_method: "none",
        scope: ["mcp:read", "offline_access"], contacts: ["a@example.com", 7] }),
    });
    const regOut = await (await normalizeClientRegistration(reg)).json() as any;
    expect(regOut.redirect_uris).toEqual(["https://agent.example/callback"]);
    expect(regOut.grant_types).toEqual(["authorization_code", "refresh_token"]);
    expect(regOut.scope).toBe("mcp:read offline_access");
    expect(regOut.contacts).toEqual(["a@example.com"]);
    const worker = readFileSync("src/worker.ts", "utf8");
    expect(worker).toContain("normalizeTokenRequest(request)");
    expect(worker).toContain('url.pathname === "/oauth/token"');
  });

  test("oauth options log registration errors without payload", () => {
    const options: any = oauthProviderOptions(
      { BETTER_AUTH_URL: "https://sdq-dev.nulis.in" } as never,
      async () => new Response("x"));
    expect(typeof options.onError).toBe("function");
    const lines: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => lines.push(args.join(" "));
    try {
      options.onError({ code: "invalid_client_metadata",
        description: "rejected", status: 400,
        internal: { category: "client-registration",
          reason: "unsupported_token_auth_method" } });
    } finally { console.warn = original; }
    expect(lines.join(" ")).toContain("client-registration");
    expect(lines.join(" ")).toContain("invalid_client_metadata");
  });

  test("visible tools: read scope member reads only; editor no owner tools; owner all", async () => {
    const { db, member, setOwner, community, deps } = await freshDb();
    member("person-member"); member("person-editor", "active", "editor");
    member("person-moderator", "active", "moderator");
    member("person-owner"); setOwner("person-owner");
    community.owner_user_id = "person-owner";
    // Fase 2 parity tools split by capability: classroom tools
    // need classroom.manage (Editor+), category tools gate.view
    // (global Moderator+); plain members see none of them.
    const classroomTools = ["set_module_gate", "move_course",
      "move_module", "bulk_courses", "search_resources"];
    const categoryTools = ["list_categories_admin", "rename_category",
      "reorder_category", "delete_category"];
    const memberCaller = await resolveMcpCaller("person-member", db, deps);
    const readNames = visibleTools(memberCaller, "read").map((t) => t.name);
    expect(readNames).toContain("get_my_profile");
    expect(readNames).not.toContain("create_post");
    expect(readNames).not.toContain("list_courses_admin");
    const memberNames = visibleTools(memberCaller, "write")
      .map((t) => t.name);
    for (const name of [...classroomTools, ...categoryTools]) {
      expect(memberNames, name).not.toContain(name);
      expect(readNames, name).not.toContain(name);
    }
    // Fase 4: member withdraws own submission, sees no admin tool.
    expect(memberNames).toContain("withdraw_quest_submission");
    for (const name of ["create_event", "list_events_admin",
      "update_event", "delete_event", "create_quest",
      "list_quests_admin", "list_quest_submissions",
      "update_quest", "delete_quest", "reorder_quest",
      "review_quest_submission"])
      expect(memberNames, name).not.toContain(name);
    const moderator = await resolveMcpCaller("person-moderator", db, deps);
    const moderatorNames = visibleTools(moderator, "write")
      .map((t) => t.name);
    for (const name of categoryTools)
      expect(moderatorNames, name).toContain(name);
    for (const name of classroomTools)
      expect(moderatorNames, name).not.toContain(name);
    // Fase 4 moderator: quest review/admin reads yes, event and
    // quest CRUD no (human parity).
    for (const name of ["list_quests_admin", "get_quest_admin",
      "list_quest_submissions", "review_quest_submission"])
      expect(moderatorNames, name).toContain(name);
    for (const name of ["create_event", "list_events_admin",
      "get_event_admin", "update_event", "delete_event",
      "create_quest", "update_quest", "delete_quest",
      "reorder_quest"])
      expect(moderatorNames, name).not.toContain(name);
    const editor = await resolveMcpCaller("person-editor", db, deps);
    const editorNames = visibleTools(editor, "write").map((t) => t.name);
    expect(editorNames).toContain("upload_asset");
    expect(editorNames).toContain("update_community_settings");
    expect(editorNames).toContain("list_payment_orders");
    expect(editorNames).toContain("payment_order_action");
    // Fase 9: editor desk audit/check/test/proof yes, cashier no.
    for (const name of ["get_payment_order_audit",
      "check_payments", "test_payment_connection",
      "get_payment_proof"])
      expect(editorNames, name).toContain(name);
    for (const name of ["get_cashier_settings",
      "update_cashier_settings"]) {
      expect(editorNames, name).not.toContain(name);
      expect(memberNames, name).not.toContain(name);
    }
    for (const name of [...classroomTools, ...categoryTools])
      expect(editorNames, name).toContain(name);
    for (const name of ["create_event", "list_events_admin",
      "get_event_admin", "update_event", "delete_event",
      "create_quest", "list_quests_admin", "get_quest_admin",
      "list_quest_submissions", "update_quest", "delete_quest",
      "reorder_quest", "review_quest_submission"])
      expect(editorNames, name).toContain(name);
    // Fase 5: editor overview/moderation yes, email outbox no;
    // moderator queue yes, outbox no; member none of them.
    for (const name of ["list_moderation_queue",
      "list_hidden_content", "bulk_moderate",
      "dismiss_review_signal", "get_overview_stats",
      "list_admin_log", "list_reviews_admin",
      "set_category_slowmode", "set_review_status",
      "cleanup_orphan_uploads"])
      expect(editorNames, name).toContain(name);
    for (const name of ["get_email_outbox_status",
      "requeue_email_outbox"]) {
      expect(editorNames, name).not.toContain(name);
      expect(moderatorNames, name).not.toContain(name);
      expect(memberNames, name).not.toContain(name);
    }
    for (const name of ["list_moderation_queue",
      "list_hidden_content", "bulk_moderate",
      "dismiss_review_signal"])
      expect(moderatorNames, name).toContain(name);
    for (const name of ["list_moderation_queue",
      "get_overview_stats", "list_admin_log",
      "bulk_moderate", "cleanup_orphan_uploads"])
      expect(memberNames, name).not.toContain(name);
    expect(editorNames).not.toContain("get_analytics_settings");
    expect(editorNames).not.toContain("update_analytics_settings");
    expect(editorNames).not.toContain("get_analytics_report");
    expect(editorNames).not.toContain("send_analytics_test_event");
    expect(moderatorNames).not.toContain("get_analytics_report");
    expect(memberNames).not.toContain("send_analytics_test_event");
    expect(editorNames).not.toContain("confirm_sensitive_action");
    const owner = await resolveMcpCaller("person-owner", db, deps);
    const ownerNames = visibleTools(owner, "write").map((t) => t.name);
    expect(ownerNames).toHaveLength(126);
    expect(ownerNames).toContain("update_analytics_settings");
    expect(ownerNames).toContain("get_analytics_report");
    expect(ownerNames).toContain("send_analytics_test_event");
    expect(ownerNames).toContain("get_cashier_settings");
    expect(ownerNames).toContain("update_cashier_settings");
    expect(ownerNames).toContain("get_payment_proof");
  });

  test("profile: URL connect, connected agents, no token form", () => {
    const profile = readFileSync(
      "src/pages/community/[slug]/profile.astro", "utf8");
    expect(profile).toContain("Connected AI agents");
    expect(profile).toContain("No token to copy");
    expect(profile).not.toContain("mcp-create");
    expect(profile).not.toContain("Create token");
  });
});

// Consent behavior (2026-12-25 repair): GET parses + describes +
// begins; POST carries ONLY the handle and must reach
// approve/deny without re-parsing (the live bug: Allow and Deny
// both answered "invalid"). Fake provider helpers record calls;
// viewer/caller are the live-role seams.
describe("oauth consent GET/POST behavior", () => {
  const viewer = async () => ({
    personId: "person-owner", email: "owner@example.com", name: "Owner",
  });
  const caller = async () => ({
    activeMember: true, status: "active", role: 50,
    community: { owner_user_id: "person-owner" },
  });
  function fakeOauth(overrides: Record<string, unknown> = {}) {
    const calls: string[] = [];
    const oauth = {
      parseAuthRequest: async (req: Request) => {
        calls.push(`parse:${req.method}`);
        if (req.method !== "GET") throw new Error("POST must not parse");
        return { scope: ["mcp:read", "mcp:write", "offline_access"] };
      },
      describeConsent: async () => {
        calls.push("describe");
        return {
          clientId: "client-1", clientName: "Muse",
          redirectUri: "https://agent.example/callback",
          redirectHost: "agent.example", redirectIsLoopback: false,
          scope: ["mcp:read", "mcp:write", "offline_access"],
        };
      },
      beginConsent: async () => {
        calls.push("begin");
        return { handle: "handle-1",
          headers: new Headers({ "Content-Security-Policy":
            "frame-ancestors 'none'" }) };
      },
      approveConsent: async (_req: Request, handle: string,
        opts: { scope: string[] }) => {
        calls.push(`approve:${handle}:${opts.scope.join(",")}`);
        return { request: { scope: opts.scope }, headers: new Headers() };
      },
      denyConsent: async (_req: Request, handle: string) => {
        calls.push(`deny:${handle}`);
        return { request: {}, headers: new Headers(),
          redirectTo: "https://agent.example/callback?error=access_denied" };
      },
      completeAuthorization: async (opts: any) => {
        calls.push(`complete:${opts.userId}:${JSON.stringify(opts.props)}`);
        return { redirectTo: "https://agent.example/callback?code=x" };
      },
      ...overrides,
    };
    return { oauth: oauth as any, calls };
  }
  const post = (fields: Record<string, string[]>) => {
    const body = new FormData();
    for (const [k, vs] of Object.entries(fields))
      for (const v of vs) body.append(k, v);
    return new Request("https://dev.example/oauth/authorize",
      { method: "POST", body });
  };

  test("GET consent view carries redirect host, account, role, scopes", async () => {
    const { oauth, calls } = fakeOauth();
    const out = await handleAuthorize(
      new Request("https://dev.example/oauth/authorize?client_id=c1"),
      {} as never, { oauth, viewer, caller });
    expect(out.kind).toBe("consent");
    if (out.kind !== "consent") throw new Error("unreachable");
    expect(out.view).toMatchObject({
      clientName: "Muse", clientDomain: null,
      redirectHost: "agent.example", redirectIsLoopback: false,
      account: "owner@example.com", roleLabel: "Owner",
      handle: "handle-1", readChecked: true, writeChecked: true,
      offlineAccess: true,
    });
    expect(out.headers.get("Content-Security-Policy")
      ?.includes("frame-ancestors")).toBe(true);
    expect(calls).toEqual(["parse:GET", "describe", "begin"]);
  });

  test("POST Allow with handle only (no query) approves and redirects", async () => {
    const { oauth, calls } = fakeOauth();
    const out = await handleAuthorize(
      post({ handle: ["handle-1"], decision: ["approve"],
        scope: ["mcp:read", "mcp:write", "offline_access"] }),
      {} as never, { oauth, viewer, caller });
    expect(out.kind).toBe("redirect");
    if (out.kind !== "redirect") throw new Error("unreachable");
    expect(out.response.status).toBe(302);
    expect(out.response.headers.get("Location"))
      .toBe("https://agent.example/callback?code=x");
    expect(calls).toEqual([
      "approve:handle-1:mcp:read,mcp:write,offline_access",
      'complete:person-owner:{"person_id":"person-owner"}',
    ]);
  });

  test("POST Deny redirects access_denied, never invalid", async () => {
    const { oauth, calls } = fakeOauth();
    const out = await handleAuthorize(
      post({ handle: ["handle-1"], decision: ["deny"] }),
      {} as never, { oauth, viewer, caller });
    expect(out.kind).toBe("redirect");
    if (out.kind !== "redirect") throw new Error("unreachable");
    expect(out.response.headers.get("Location")
      ?.includes("access_denied")).toBe(true);
    expect(calls).toEqual(["deny:handle-1"]);
  });

  test("expired handle is an honest error outcome, not a 500", async () => {
    const expired = async () => {
      throw new AuthorizationError("invalid_request" as never,
        { description: "expired" } as never);
    };
    const { oauth } = fakeOauth({ approveConsent: expired });
    const out = await handleAuthorize(
      post({ handle: ["stale"], decision: ["approve"],
        scope: ["mcp:read"] }),
      {} as never, { oauth, viewer, caller });
    expect(out).toMatchObject({ kind: "error", status: 400,
      heading: "This connection page has expired" });
  });

  test("no HTML in authorize.ts; page renders AuthCard slotOnly", () => {
    const authorize = readFileSync(
      "plugins/community/src/mcp/authorize.ts", "utf8");
    expect(authorize).not.toContain("<!doctype");
    expect(authorize).not.toContain("style=");
    expect(authorize).not.toContain("text/plain");
    const page = readFileSync("src/pages/oauth/authorize.astro", "utf8");
    expect(page.includes("AuthCard")).toBe(true);
    expect(page.includes("slotOnly")).toBe(true);
    expect(page.includes("redirectHost")).toBe(true);
    const card = readFileSync(
      "src/components/community/AuthCard.astro", "utf8");
    expect(card.includes("slotOnly")).toBe(true);
  });
});
