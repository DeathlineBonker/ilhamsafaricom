// Stage 5 MCP member behavior: Better-Auth-only members connect
// through the community-token door (/api/community/mcp) in the
// member role; moderators/owner act per capability; outside the
// role is rejected. The EmDash host door floor is content:read
// because its numeric-role gate cannot express moderator/owner
// identity (and cannot authenticate BA-only members at all).
// Fixture: real SQLite as D1, same shim as identity-link.test.ts.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  __resetSchemaReadyForTests, ensureSchema, type D1DatabaseLike,
} from "../src/schema";
import {
  authenticateMcpToken, createMcpToken, listMcpTokens,
  resolveTokenCaller, revokeMcpToken,
} from "../src/mcp/access-token";
import { handleCommunityMcpRequest } from "../src/mcp/endpoint";
import {
  callerCan, isOwnerCaller, resolveCallerIdentity,
} from "../src/mcp/guard";
import { communityTools, writePermissions } from "../src/mcp/tools";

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
  raw.query(`CREATE TABLE users (
    id TEXT PRIMARY KEY, email TEXT, name TEXT,
    role INTEGER NOT NULL DEFAULT 10, disabled INTEGER)`).run();
  const now = new Date().toISOString();
  const member = (personId: string, status = "active") =>
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at)
      VALUES (?, 'sdq', ?, ?, ?, ?)`)
      .run(`sdq:${personId}`, personId, `${personId}@example.com`, status, now);
  const link = (personId: string, provider: string, providerId: string,
    method = "created") =>
    raw.query(`INSERT INTO community_identity_links
      (person_id, provider, provider_user_id, email_at_link, link_method, created_at)
      VALUES (?, ?, ?, '', ?, ?)`)
      .run(personId, provider, providerId, method, now);
  const emdashUser = (id: string, role: number, disabled: number | null = null) =>
    raw.query("INSERT INTO users (id, email, name, role, disabled) VALUES (?, ?, ?, ?, ?)")
      .run(id, `${id}@example.com`, id, role, disabled);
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
  return { raw, db, member, link, emdashUser, setOwner, community, deps };
}

const rpc = (token: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://dev.example.com/api/community/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`, ...headers,
    },
    body: JSON.stringify(body),
  });

describe("stage5 host door floor", () => {
  test("every write tool route is content:read; handler capability decides", () => {
    for (const [tool, permission] of Object.entries(writePermissions))
      expect(permission, tool).toBe("content:read");
    const tools = communityTools();
    expect(tools).toHaveLength(54); // 22 member read + 32 write
    const readOnly = tools.filter((t) => t.readOnly).map((t) => t.name);
    expect(readOnly).toContain("get_my_profile");
    expect(readOnly).toContain("list_courses_admin");
    expect(readOnly).not.toContain("create_post");
    expect(readOnly).not.toContain("moderate");
    expect(readOnly).not.toContain("confirm_sensitive_action");
  });

  test("host caller: owner person carries admin role + moderator categories load", async () => {
    const { db, member, link, setOwner, community, raw } = await freshDb();
    member("person-owner"); member("person-mod");
    link("person-owner", "emdash", "emdash-owner");
    link("person-mod", "emdash", "emdash-mod");
    setOwner("person-owner"); community.owner_user_id = "person-owner";
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'person-mod', 'cat-1', 'person-owner', ?)`)
      .run(new Date().toISOString());
    // Owner whose EmDash role is only Subscriber: capability owner,
    // numeric role lifted so domain checks do not host-block them.
    const owner = await resolveCallerIdentity({
      emdashUserId: "emdash-owner", role: 10, community, db,
      gateContextFn: gateStub,
    });
    expect(owner.role).toBe(50);
    expect(owner.staff).toBe(true);
    expect(callerCan(owner, "business.decide")).toBe(true);
    expect(callerCan(owner, "classroom.manage")).toBe(true);
    const mod = await resolveCallerIdentity({
      emdashUserId: "emdash-mod", role: 10, community, db,
      gateContextFn: gateStub,
    });
    expect(mod.role).toBe(10);
    expect(mod.moderatorCategories).toEqual(["cat-1"]);
    expect(callerCan(mod, "moderation.queue")).toBe(true);
    expect(callerCan(mod, "member.ban")).toBe(true);
    expect(callerCan(mod, "broadcast")).toBe(false);
    expect(callerCan(mod, "gate.view")).toBe(false);
  });
});

describe("stage5 community-token door caller", () => {
  test("BA-only member: member role, no staff, active", async () => {
    const { db, member, link, deps } = await freshDb();
    member("person-ba");
    link("person-ba", "better-auth", "ba-1");
    const caller = await resolveTokenCaller("person-ba", db, deps);
    expect(caller).toMatchObject({
      personId: "person-ba", role: 10, staff: false,
      activeMember: true, status: "active", door: "community-token",
      moderatorCategories: [],
    });
    expect(callerCan(caller, "content.participate")).toBe(true);
    expect(callerCan(caller, "moderation.queue")).toBe(false);
    expect(callerCan(caller, "broadcast")).toBe(false);
    expect(callerCan(caller, "business.decide")).toBe(false);
  });

  test("BA-only moderator: category authority, never broadcast/staff", async () => {
    const { db, member, link, deps, raw } = await freshDb();
    member("person-mod");
    link("person-mod", "better-auth", "ba-mod");
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'person-mod', '', 'owner', ?)`)
      .run(new Date().toISOString());
    const caller = await resolveTokenCaller("person-mod", db, deps);
    expect(caller.role).toBe(10);
    expect(caller.staff).toBe(false);
    expect(caller.moderatorCategories).toEqual([""]);
    expect(callerCan(caller, "moderation.queue")).toBe(true);
    expect(callerCan(caller, "member.ban")).toBe(true);
    expect(callerCan(caller, "broadcast")).toBe(false);
    expect(callerCan(caller, "classroom.manage")).toBe(false);
  });

  test("owner person (BA door, no EmDash user): full owner capability", async () => {
    const { db, member, link, setOwner, community, deps } = await freshDb();
    member("person-owner");
    link("person-owner", "better-auth", "ba-owner");
    setOwner("person-owner"); community.owner_user_id = "person-owner";
    const caller = await resolveTokenCaller("person-owner", db, deps);
    expect(caller.role).toBe(50);
    expect(caller.staff).toBe(true);
    for (const cap of ["business.decide", "gate.free", "tier.grant",
      "classroom.manage", "broadcast", "member.exportPii"] as const)
      expect(callerCan(caller, cap), cap).toBe(true);
    expect(await isOwnerCaller(caller, db)).toBe(true);
  });

  test("staff rights only via trusted link + live role; email/provisioning never lifts", async () => {
    const { db, member, link, emdashUser, deps } = await freshDb();
    emdashUser("emdash-editor", 40);
    // Untrusted: provisioned EmDash link only -> plain member.
    member("person-untrusted");
    link("person-untrusted", "better-auth", "ba-u");
    link("person-untrusted", "emdash", "emdash-editor", "created");
    const untrusted = await resolveTokenCaller("person-untrusted", db, deps);
    expect(untrusted.role).toBe(10);
    expect(untrusted.staff).toBe(false);
    expect(callerCan(untrusted, "classroom.manage")).toBe(false);
    // Trusted ceremony link -> live Editor role, classroom yes,
    // business decisions still owner-only.
    member("person-editor");
    link("person-editor", "better-auth", "ba-e", "both-sessions");
    // one emdash id per person: give the editor their own EmDash row
    emdashUser("emdash-editor-2", 40);
    link("person-editor", "emdash", "emdash-editor-2", "both-sessions");
    const editor = await resolveTokenCaller("person-editor", db, deps);
    expect(editor.role).toBe(40);
    expect(editor.staff).toBe(true);
    expect(callerCan(editor, "classroom.manage")).toBe(true);
    expect(callerCan(editor, "broadcast")).toBe(true);
    expect(callerCan(editor, "business.decide")).toBe(false);
    expect(callerCan(editor, "gate.free")).toBe(false);
  });
});

describe("stage5 token lifecycle + endpoint protocol", () => {
  test("create stores hash only; list/revoke/expire/banned enforced", async () => {
    const { db, member, deps, raw } = await freshDb();
    member("person-ba");
    const { token, row } = await createMcpToken(
      "person-ba", { label: "Claude", scope: "write" }, db);
    expect(token.startsWith("sdq_mcp_")).toBe(true);
    const stored = raw.query(
      "SELECT token_hash FROM community_mcp_tokens WHERE id = ?")
      .get(row.id) as any;
    expect(stored.token_hash).not.toContain(token);
    expect(stored.token_hash).toHaveLength(64);
    expect((await listMcpTokens("person-ba", db))).toHaveLength(1);
    const auth = await authenticateMcpToken(token, db, deps);
    expect(auth.scope).toBe("write");
    expect(auth.caller.personId).toBe("person-ba");
    await expect(authenticateMcpToken("sdq_mcp_" + "0".repeat(64), db, deps))
      .rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(await revokeMcpToken("person-ba", row.id, db)).toBe(true);
    expect(await revokeMcpToken("person-ba", row.id, db)).toBe(false);
    await expect(authenticateMcpToken(token, db, deps))
      .rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    // Expired token refused; banned member refused by name.
    const exp = await createMcpToken("person-ba", { scope: "read" }, db);
    raw.query("UPDATE community_mcp_tokens SET expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), exp.row.id);
    await expect(authenticateMcpToken(exp.token, db, deps))
      .rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    const banned = await createMcpToken("person-ba", { scope: "read" }, db);
    raw.query("UPDATE community_memberships SET status = 'banned' WHERE user_id = 'person-ba'").run();
    await expect(authenticateMcpToken(banned.token, db, deps))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("endpoint: initialize/list/ping, read token cannot write, member outside role rejected, moderator passes moderate gate", async () => {
    const { db, member, link, deps, raw } = await freshDb();
    member("person-ba"); link("person-ba", "better-auth", "ba-1");
    member("person-mod"); link("person-mod", "better-auth", "ba-mod");
    raw.query(`INSERT INTO community_moderators
      (community_id, user_id, category_id, assigned_by, created_at)
      VALUES ('sdq', 'person-mod', 'cat-1', 'owner', ?)`)
      .run(new Date().toISOString());
    const read = await createMcpToken("person-ba", { scope: "read" }, db);
    const write = await createMcpToken("person-ba", { scope: "write" }, db);
    const modWrite = await createMcpToken("person-mod", { scope: "write" }, db);
    const call = (token: string, body: unknown, headers = {}) =>
      handleCommunityMcpRequest(rpc(token, body, headers),
        { db, callerDeps: deps });

    const init = await (await call(read.token, {
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    })).json() as any;
    expect(init.result.protocolVersion).toBe("2025-03-26");
    expect(init.result.serverInfo.name).toBe("self-dev-quest-community");

    const list = await (await call(read.token, {
      jsonrpc: "2.0", id: 2, method: "tools/list",
    })).json() as any;
    const names = list.result.tools.map((t: any) => t.name);
    expect(names).toContain("community__get_my_profile");
    expect(names).not.toContain("community__create_post");
    expect(names).not.toContain("community__moderate");
    const writeList = await (await call(write.token, {
      jsonrpc: "2.0", id: 3, method: "tools/list",
    })).json() as any;
    expect(writeList.result.tools).toHaveLength(54);
    expect(writeList.result.tools[0].inputSchema.type).toBe("object");

    // Read token write attempt: refused before the handler.
    const readWrite = await (await call(read.token, {
      jsonrpc: "2.0", id: 4, method: "tools/call",
      params: { name: "community__create_post",
        arguments: { title: "Hi", category_slug: "general" } },
    })).json() as any;
    expect(readWrite.result.isError).toBe(true);
    expect(readWrite.result.structuredContent.error).toBe("FORBIDDEN");

    // Member write token, staff tool: capability rejects, not queued.
    const pin = await (await call(write.token, {
      jsonrpc: "2.0", id: 5, method: "tools/call",
      params: { name: "community__pin_post", arguments: { post_id: "p1" } },
    })).json() as any;
    expect(pin.result.isError).toBe(true);
    expect(pin.result.structuredContent.error).toBe("FORBIDDEN");

    // Member moderate: forbidden. Moderator moderate with a bad
    // action/target combo reaches validation (gate passed).
    const memberMod = await (await call(write.token, {
      jsonrpc: "2.0", id: 6, method: "tools/call",
      params: { name: "community__moderate",
        arguments: { action: "hide", target_type: "post", target_id: "p1" } },
    })).json() as any;
    expect(memberMod.result.structuredContent.error).toBe("FORBIDDEN");
    const modMod = await (await call(modWrite.token, {
      jsonrpc: "2.0", id: 7, method: "tools/call",
      params: { name: "community__moderate",
        arguments: { action: "trust", target_type: "post", target_id: "p1" } },
    })).json() as any;
    expect(modMod.result.structuredContent.error).toBe("INVALID_INPUT");

    // Protocol edges: notification 202, unknown tool, no auth 401,
    // cross-origin 403, GET 405.
    const notif = await call(read.token, {
      jsonrpc: "2.0", method: "notifications/initialized",
    });
    expect(notif.status).toBe(202);
    const unknown = await (await call(read.token, {
      jsonrpc: "2.0", id: 8, method: "tools/call",
      params: { name: "community__nope", arguments: {} },
    })).json() as any;
    expect(unknown.error.code).toBe(-32602);
    const noAuth = await handleCommunityMcpRequest(
      new Request("https://dev.example.com/api/community/mcp", {
        method: "POST", body: "{}",
      }), { db, callerDeps: deps });
    expect(noAuth.status).toBe(401);
    const cross = await call(read.token, {
      jsonrpc: "2.0", id: 9, method: "ping",
    }, { Origin: "https://evil.example.com" });
    expect(cross.status).toBe(403);
    const get = await handleCommunityMcpRequest(
      new Request("https://dev.example.com/api/community/mcp"),
      { db, callerDeps: deps });
    expect(get.status).toBe(405);
  });
});
