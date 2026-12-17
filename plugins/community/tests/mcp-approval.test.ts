// MCP approval requests: staff preview -> owner decides in Manage ->
// execution bound to the approved payload. Behavior tests run the
// real approval.ts against bun:sqlite as D1 (same shim pattern as
// one-plan-db.test.ts) with injected db/ownerId/executor; wiring
// tests assert sensitive/classroom/tools route into it.
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import {
  APPROVAL_TTL_MS, createApprovalRequest, decideApproval,
  ensureApprovalSchema, executeApproved, getApprovalExecutor,
  getApprovalRequest, handleApprovalAction, listPendingApprovals,
} from "../src/mcp/approval";
import { writePermissions, writeTools } from "../src/mcp/tools";
// Importing write/sensitive registers their approval executors.
import "../src/mcp/write";
import "../src/mcp/sensitive";

const src = (p: string) => readFileSync(p, "utf8");

function d1(db: any) {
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

const OWNER = { id: "owner1", role: 50 };
const STAFF = { id: "staff1", role: 20 };

async function setup() {
  const raw = new Database(":memory:");
  raw.query(`CREATE TABLE community_admin_log (
    id TEXT PRIMARY KEY, community_id TEXT NOT NULL, actor TEXT NOT NULL,
    action TEXT NOT NULL, target TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`).run();
  const db = d1(raw) as any;
  await ensureApprovalSchema(db);
  await ensureApprovalSchema(db); // idempotent
  let executions = 0;
  const executor = async ({ actor, payload }: any) => {
    executions++;
    return { ok: true, executed_by: actor.userId, payload };
  };
  const deps = { db, ownerId: "owner1", executor };
  return { raw, db, deps, executions: () => executions };
}

const preview = (deps: any, payload: any = { course_id: "c1", gate_tier: "premium", gate_level: 0, reason: "launch" }) =>
  createApprovalRequest({
    requestedBy: "staff1", action: "set_course_gate", payload,
    summary: 'Set gate of course "X" to premium level 0.',
    reason: "launch",
  }, deps);

describe("mcp approval requests (behavior, real SQLite)", () => {
  test("staff preview creates pending (72h), deduped, audited; nothing executes", async () => {
    const { raw, deps, executions } = await setup();
    const req = await preview(deps);
    expect(req.status).toBe("pending");
    expect(req.requested_by).toBe("staff1");
    expect(req.deduped).toBe(false);
    expect(new Date(req.expires_at).getTime()
      - new Date(req.created_at).getTime()).toBe(APPROVAL_TTL_MS);
    expect(APPROVAL_TTL_MS).toBe(72 * 60 * 60 * 1000);
    expect(executions()).toBe(0);
    // Identical re-preview returns the same pending request.
    const again = await preview(deps);
    expect(again.id).toBe(req.id);
    expect(again.deduped).toBe(true);
    const pending = await listPendingApprovals(deps);
    expect(pending.map((r) => r.id)).toEqual([req.id]);
    expect(pending[0].summary).toContain("premium");
    const audit = raw.query(
      "SELECT actor, action, reason FROM community_admin_log").all() as any[];
    expect(audit).toEqual([{
      actor: "staff1", action: "mcp.approval_requested", reason: "launch",
    }]);
  });

  test("non-owner decide is rejected and changes nothing", async () => {
    const { deps, executions } = await setup();
    const req = await preview(deps);
    await expect(decideApproval(STAFF, req.id, "approve", deps))
      .rejects.toThrow("Only the community owner");
    await expect(decideApproval(STAFF, req.id, "reject", deps))
      .rejects.toThrow("Only the community owner");
    await expect(handleApprovalAction(STAFF,
      { action: "approve", approval_request_id: req.id }, deps))
      .rejects.toThrow("Only the community owner");
    expect((await getApprovalRequest(req.id, deps))!.status).toBe("pending");
    expect(executions()).toBe(0);
  });

  test("owner approve executes exactly once, bound to payload; double execute blocked", async () => {
    const { raw, deps, executions } = await setup();
    const req = await preview(deps);
    const done = await decideApproval(OWNER, req.id, "approve", deps);
    expect(done.status).toBe("executed");
    expect(done.approved_by).toBe("owner1");
    expect(done.decided_at).toBeTruthy();
    expect(done.executed_at).toBeTruthy();
    expect(done.result.executed_by).toBe("owner1");
    expect(done.result.payload).toEqual({
      course_id: "c1", gate_tier: "premium", gate_level: 0, reason: "launch",
    });
    expect(executions()).toBe(1);
    // Double execute / double decide are both blocked.
    await expect(executeApproved(OWNER, req.id, deps))
      .rejects.toThrow("not approved");
    await expect(decideApproval(OWNER, req.id, "approve", deps))
      .rejects.toThrow("already executed");
    expect(executions()).toBe(1);
    const actions = (raw.query(
      "SELECT action FROM community_admin_log ORDER BY created_at, rowid",
    ).all() as any[]).map((r) => r.action);
    expect(actions).toEqual([
      "mcp.approval_requested", "mcp.approval_approved",
      "mcp.approval_executed",
    ]);
  });

  test("reject never executes; rejected request cannot be decided again", async () => {
    const { deps, executions } = await setup();
    const req = await preview(deps);
    const done = await handleApprovalAction(OWNER,
      { action: "reject", approval_request_id: req.id, reason: "not yet" },
      deps) as any;
    expect(done.approval_request.status).toBe("rejected");
    expect(done.approval_request.approved_by).toBe("owner1");
    expect(executions()).toBe(0);
    await expect(decideApproval(OWNER, req.id, "approve", deps))
      .rejects.toThrow("already rejected");
    expect(executions()).toBe(0);
  });

  test("expired requests sweep on read and cannot be approved", async () => {
    const { deps, executions } = await setup();
    const past = new Date(Date.now() - APPROVAL_TTL_MS - 1000);
    const req = await preview({ ...deps, now: past });
    expect(req.status).toBe("pending");
    // Read sweeps it to expired.
    expect((await getApprovalRequest(req.id, deps))!.status).toBe("expired");
    expect(await listPendingApprovals(deps)).toEqual([]);
    await expect(decideApproval(OWNER, req.id, "approve", deps))
      .rejects.toThrow("already expired");
    expect(executions()).toBe(0);
    // A fresh identical preview after expiry is a new request.
    const fresh = await preview(deps);
    expect(fresh.id).not.toBe(req.id);
    expect(fresh.status).toBe("pending");
  });

  test("tampered payload never executes (hash binding)", async () => {
    const { raw, deps, executions } = await setup();
    const req = await preview(deps);
    raw.query(
      "UPDATE community_mcp_approval_requests SET payload_json = ? WHERE id = ?",
    ).run(JSON.stringify({ course_id: "c1", gate_tier: "free", gate_level: 0 }), req.id);
    await expect(decideApproval(OWNER, req.id, "approve", deps))
      .rejects.toThrow("payload mismatch");
    expect(executions()).toBe(0);
  });

  test("handleApprovalAction list/get: owner sees all, staff only own", async () => {
    const { deps } = await setup();
    const mine = await preview(deps);
    await createApprovalRequest({
      requestedBy: "staff2", action: "delete_course",
      payload: { course_id: "c9" }, summary: "Delete course Y.",
    }, deps);
    const ownerList = await handleApprovalAction(OWNER,
      { action: "list" }, deps) as any;
    expect(ownerList.approval_requests).toHaveLength(2);
    const staffList = await handleApprovalAction(STAFF,
      { action: "list" }, deps) as any;
    expect(staffList.approval_requests.map((r: any) => r.id))
      .toEqual([mine.id]);
    const got = await handleApprovalAction(STAFF,
      { action: "get", approval_request_id: mine.id }, deps) as any;
    expect(got.approval_request.id).toBe(mine.id);
    const other = ownerList.approval_requests
      .find((r: any) => r.id !== mine.id);
    await expect(handleApprovalAction(STAFF,
      { action: "get", approval_request_id: other.id }, deps))
      .rejects.toThrow("not found");
  });
});

describe("mcp approval wiring", () => {
  test("executor registry covers classroom, gated create_*, sensitive", () => {
    for (const tool of [
      "create_event", "create_course", "create_quest", "create_category",
      "update_course", "set_course_gate", "set_lesson_gate",
      "delete_module", "create_lesson", "update_lesson",
      "delete_lesson", "delete_course",
    ]) expect(typeof getApprovalExecutor(tool)).toBe("function");
    for (const action of [
      "grant_tier", "revoke_tier", "ban_member", "mute_member",
      "broadcast_announcement", "upsert_plan_offer",
    ]) expect(typeof getApprovalExecutor(`sensitive:${action}`))
      .toBe("function");
  });

  test("sensitive preview: staff -> approval, owner -> token, staff confirm forbidden", () => {
    const s = src("plugins/community/src/mcp/sensitive.ts");
    // Kontrak D: preview gate is the per-action capability row
    // (broadcast staff+ only; ban/mute staff+moderator), not a
    // blanket staff gate — a moderator may preview ban/mute.
    expect(s).toContain("assertSensitiveCapability(c, action, payload, owner)");
    expect(s).toContain('callerCan(c, "broadcast")');
    expect(s).not.toContain("assertStaffCaller(c)");
    expect(s).toContain("createApprovalRequest({");
    expect(s).toContain("approval_request_id: request.id");
    expect(s).toContain('next: "Owner must approve in Manage.');
    // Confirm stays owner-only (the one assertOwnerCaller left).
    expect(s.match(/assertOwnerCaller\(c\)/g)).toHaveLength(1);
    // Preview is content:read, handler capability decides; confirm
    // stays Admin + owner handler gate.
    expect(writePermissions.preview_sensitive_action).toBe("content:read");
    expect(writePermissions.confirm_sensitive_action).toBe("plugins:manage");
  });

  test("classroom owner-class: staff -> approval before any token", () => {
    const w = src("plugins/community/src/mcp/write.ts");
    const step = w.slice(w.indexOf("async function confirmStep"));
    expect(step.indexOf("createApprovalRequest({"))
      .toBeLessThan(step.indexOf("issueConfirmation("));
    expect(step).toContain("requires_owner_approval: true");
    expect(w).toContain("gateAuthorityStep(c, \"create_course\"");
    expect(w).toContain("registerApprovalExecutor(tool");
    // No schema.ts edit in this slice: DDL lives in approval.ts with
    // the migration debt documented.
    const a = src("plugins/community/src/mcp/approval.ts");
    expect(a).toContain("MIGRATION DEBT");
    expect(a).toContain(
      "CREATE TABLE IF NOT EXISTS community_mcp_approval_requests");
    expect(a).toContain("ensureApprovalSchema");
  });

  test("polling tools declared content:read (own requests); no MCP approve tool", () => {
    const tools = writeTools() as Record<string, any>;
    expect(tools.list_approval_requests).toBeTruthy();
    expect(tools.get_approval_request).toBeTruthy();
    expect(tools.list_approval_requests.description)
      .toContain("no MCP approve tool");
    // Kontrak D: polling is content:read, scoped in the handler to
    // the requester's own requests (owner reads all).
    expect(writePermissions.list_approval_requests).toBe("content:read");
    expect(writePermissions.get_approval_request).toBe("content:read");
    for (const name of Object.keys(tools))
      expect(name).not.toMatch(/approve|reject/);
  });
});
