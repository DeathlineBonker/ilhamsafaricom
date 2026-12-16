// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  assertWriteScope, tokenScopesFromCtx,
} from "../src/mcp/guard";
import {
  canonicalJson, payloadHash, sensitivePayloadSchemas,
  CONFIRM_TTL_MS, SENSITIVE_ACTIONS,
} from "../src/mcp/sensitive";
import {
  memberReadTools, writeDestructive, writePermissions, writeRoutes,
  writeSchemas, writeTools,
} from "../src/mcp/tools";
import { memberWriteHandlers, staffWriteHandlers } from "../src/mcp/write";
import { sensitiveHandlers } from "../src/mcp/sensitive";

const src = (p: string) => readFileSync(p, "utf8");
const writeSrc = () => src("plugins/community/src/mcp/write.ts");
const sensitiveSrc = () => src("plugins/community/src/mcp/sensitive.ts");
const guardSrc = () => src("plugins/community/src/mcp/guard.ts");

const STAGE1 = [
  "create_post", "create_comment", "toggle_like", "rsvp_event",
  "submit_quest", "mark_lesson_done", "update_email_preferences",
];
const STAGE2 = [
  "moderate", "pin_post", "create_event", "create_course",
  "create_quest", "create_category", "create_announcement_draft",
];
const STAGE3 = ["preview_sensitive_action", "confirm_sensitive_action"];

describe("mcp write tool declarations (Stages 1-3)", () => {
  test("exactly 7 member + 7 staff + 2 sensitive tools, merged with reads", () => {
    expect(Object.keys(memberWriteHandlers).sort()).toEqual([...STAGE1].sort());
    expect(Object.keys(staffWriteHandlers).sort()).toEqual([...STAGE2].sort());
    expect(Object.keys(sensitiveHandlers).sort()).toEqual([...STAGE3].sort());
    const tools = writeTools() as Record<string, any>;
    expect(Object.keys(tools)).toHaveLength(16);
    expect(Object.keys(memberReadTools())).toHaveLength(22);
    for (const [name, tool] of Object.entries(tools)) {
      expect(tool.route).toBe(`mcp/${name}`);
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.input).toBe(writeSchemas[name as keyof typeof writeSchemas]);
      expect(tool.destructive).toBe(
        writeDestructive[name as keyof typeof writeDestructive]);
    }
    const plugin = src("plugins/community/src/plugin.ts");
    expect(plugin).toContain("...writeRoutes()");
    expect(plugin).toContain("...memberReadTools(), ...writeTools()");
  });

  test("permission levels: content:read member, content:create staff, plugins:manage owner", () => {
    // Host RBAC: Subscriber 10 / Contributor 20 (= staff) / Admin 50.
    // Handlers enforce active-member / staff / owner on top.
    for (const t of STAGE1)
      expect(writePermissions[t as keyof typeof writePermissions])
        .toBe("content:read");
    for (const t of STAGE2)
      expect(writePermissions[t as keyof typeof writePermissions])
        .toBe("content:create");
    for (const t of STAGE3)
      expect(writePermissions[t as keyof typeof writePermissions])
        .toBe("plugins:manage");
    const routes = writeRoutes() as Record<string, any>;
    expect(Object.keys(routes)).toHaveLength(16);
    for (const [route, def] of Object.entries(routes)) {
      const tool = route.replace("mcp/", "");
      expect(def.permission).toBe(
        writePermissions[tool as keyof typeof writePermissions]);
      expect(def.public).toBeUndefined();
      expect(def.request).toEqual({ body: "json" });
    }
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
    expect(writeDestructive.create_category).toBe(false);
    // Preview executes nothing; confirm runs the sensitive action.
    expect(writeDestructive.preview_sensitive_action).toBe(false);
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
    // Identity comes only from ctx.user via resolveCaller.
    expect(guardSrc()).toContain("const user = ctx?.user");
    expect(writeSrc()).not.toContain("input.user_id");
    expect(writeSrc()).not.toContain("input.actor");
  });

  test("draft defaults and announcement no-email are wired", () => {
    const w = writeSrc();
    expect(w).toContain('createEvent({ status: "draft"');
    expect(w).toContain('status: input.status ?? "draft"');
    expect(w).toContain("suppressCategoryEmail: true");
    expect(w).toContain('category_slug: "announcements"');
    expect(src("plugins/community/src/feed.ts"))
      .toContain("!opts.suppressCategoryEmail");
    // Member create_post can never email members.
    expect(w).not.toContain("email_members: true");
  });
});

describe("mcp write gates and audit", () => {
  test("member/staff/owner handler gates", () => {
    const g = guardSrc();
    expect(g).toContain("export function assertStaffCaller");
    expect(g).toContain("!isStaffRole(c.role)");
    expect(g).toContain("export async function assertOwnerCaller");
    expect(g).toContain("!isAdminRole(c.role)");
    expect(g).toContain("currentOwnerId()");
    const w = writeSrc();
    expect(w).toContain("assertActiveMemberCaller(c)");
    expect(w).toContain("assertStaffCaller(c)");
    // Both sensitive steps re-check owner authority.
    expect(sensitiveSrc().match(/assertOwnerCaller\(c\)/g)).toHaveLength(2);
  });

  test("every write audit-logs mcp.<tool> with via=mcp", () => {
    const w = writeSrc();
    expect(w).toContain("logAdmin(c.userId, `mcp.${tool}`, target, \"via=mcp\", reason)");
    // 14 stage 1+2 handlers each audit; 2 sensitive handlers audit.
    expect(w.match(/auditMcp\(c, "/g)).toHaveLength(14);
    expect(sensitiveSrc().match(/auditMcp\(c, "/g)).toHaveLength(2);
    expect(sensitiveSrc()).toContain('"preview_sensitive_action"');
    expect(sensitiveSrc()).toContain('"confirm_sensitive_action"');
  });

  test("domain reuse: one path for web and MCP", () => {
    const w = writeSrc();
    for (const fn of [
      "createPost(", "createComment(", "toggleLike(", "setRsvp(",
      "submitQuest(", "toggleProgress(", "updatePrefs(", "moderate(",
      "setPinned(", "createEvent(", "createCourse(", "createQuest(",
      "createCategory(",
    ]) expect(w).toContain(fn);
    const s = sensitiveSrc();
    for (const fn of [
      "assignTier(", "revokeTier(", "setStatus(", "issueSanction(",
      "broadcastAnnouncement(", "upsertOffer(",
    ]) expect(s).toContain(fn);
  });
});

describe("mcp sensitive two-step confirmation", () => {
  test("schema v30 table: hashed token, expiry, single-use claim", () => {
    const schema = src("plugins/community/src/schema.ts");
    expect(schema).toContain("SCHEMA_VERSION = 36");
    expect(schema).toContain("CREATE TABLE IF NOT EXISTS community_mcp_confirmations");
    expect(schema).toContain("token_hash TEXT NOT NULL");
    expect(schema).toContain("payload_hash TEXT NOT NULL");
    const s = sensitiveSrc();
    expect(CONFIRM_TTL_MS).toBe(10 * 60 * 1000);
    expect(s).toContain("await sha256(token)");
    expect(s).toContain("used_at IS NULL AND expires_at > ?");
    expect(s).toContain("row!.actor_id !== c.userId");
    expect(s).toContain("payloadHash(action, payload)) !== row!.payload_hash");
    expect([...SENSITIVE_ACTIONS]).toEqual([
      "grant_tier", "revoke_tier", "ban_member", "mute_member",
      "broadcast_announcement", "upsert_plan_offer",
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
  test("host ctx without scopes is a documented no-op (owner flow intact)", () => {
    expect(tokenScopesFromCtx({ user: { id: "u1" }, input: {} })).toBeNull();
    expect(tokenScopesFromCtx(null)).toBeNull();
    expect(() => assertWriteScope({ user: { id: "u1" } }, "member")).not.toThrow();
    expect(() => assertWriteScope({}, "staff")).not.toThrow();
    // The gap and the enforced permission floor are documented in code.
    expect(guardSrc()).toContain("does not expose tokenScopes");
    expect(guardSrc()).toContain("content:read + mcp:tools:community");
  });

  test("exposed read-only scopes block writes; write/admin scopes pass", () => {
    const readOnly = { tokenScopes: ["content:read", "mcp:tools:community"] };
    expect(() => assertWriteScope(readOnly, "member")).toThrow();
    expect(() => assertWriteScope(readOnly, "staff")).toThrow();
    expect(() => assertWriteScope(
      { tokenScopes: ["content:write", "mcp:tools:community"] }, "member"))
      .not.toThrow();
    // Staff authority is the host role (content:create route +
    // handler), so the holdable write scope is content:write;
    // owner-sensitive needs an admin-class scope. plugins:manage is
    // a route permission, never a token scope.
    expect(() => assertWriteScope(
      { tokenScopes: ["content:write"] }, "staff")).not.toThrow();
    expect(() => assertWriteScope(
      { tokenScopes: ["content:write"] }, "owner")).toThrow();
    expect(() => assertWriteScope({ tokenScopes: ["admin"] }, "member")).not.toThrow();
    expect(() => assertWriteScope({ tokenScopes: ["admin"] }, "staff")).not.toThrow();
    expect(() => assertWriteScope(
      { scopes: "settings:manage mcp:tools:community" }, "owner")).not.toThrow();
  });
});
