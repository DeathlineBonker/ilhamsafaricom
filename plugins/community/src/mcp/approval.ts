// MCP approval requests (Henry, 2026-12-17): AI/staff preview an
// owner-class action -> the owner (Henry) approves in Manage ->
// execution is bound to that approval. Staff never receive a confirm
// token for owner-class actions and there is deliberately NO MCP
// approve tool: deciding happens only in Manage, through
// handleApprovalAction() below (wired by the Manage site route).
//
// MIGRATION DEBT: community_mcp_approval_requests is created
// idempotently here (ensureApprovalSchema, CREATE TABLE IF NOT
// EXISTS) instead of schema.ts, because a sibling slice owns the
// schema.ts v37 edit and this slice must not conflict with it. Move
// this DDL verbatim into the next schema version and delete
// ensureApprovalSchema once that lands; the table shape is final.
//
// Binding: a request stores action + payload_json + payload_hash
// (canonical hash from guard.ts, same as confirmations) + summary.
// Approval executes exactly that payload through the executor
// registry; the payload hash is re-verified before the atomic
// approved -> executed claim, so a tampered/corrupt row never runs.
// TTL is 72 hours: long enough for the owner to see it in Manage,
// short enough that a stale preview (prices, gates, member state)
// cannot execute days later without a fresh preview. Expired
// pending/approved rows are swept to status=expired on every read.
import { COMMUNITY_ID, COMMUNITY_SLUG } from "../constants";
import { canRoleNumber } from "../capability";
import type { D1DatabaseLike } from "../schema";
import {
  currentOwnerId, getCommunityBySlug, getDb, logAdmin, membershipStatus,
} from "../store";
import { gateContext } from "../tiers";
import {
  fail, isOwnerCaller, payloadHash, type Caller,
} from "./guard";

export const APPROVAL_TTL_MS = 72 * 60 * 60 * 1000;
const MAX_PAYLOAD_CHARS = 256_000;

export type ApprovalStatus =
  | "pending" | "approved" | "rejected" | "executed" | "expired";

export interface ApprovalRow {
  id: string;
  community_id: string;
  requested_by: string;
  action: string;
  payload_json: string;
  payload_hash: string;
  summary: string;
  status: ApprovalStatus;
  approved_by: string | null;
  decided_at: string | null;
  executed_at: string | null;
  expires_at: string;
  created_at: string;
  result_json: string | null;
}

/** Actor deciding in Manage (or polling via MCP). `id` must be in the
 *  same id space as currentOwnerId() (canonical person_id, matching
 *  Caller.userId/personId from guard.ts); the owner check is
 *  explicit id equality, never role alone. */
export interface ApprovalActor {
  id?: string;
  userId?: string;
  role?: number;
}

export interface ApprovalDeps {
  /** Injected DB (tests / Manage route); defaults to getDb(). */
  db?: D1DatabaseLike;
  /** Injected owner id (tests); defaults to currentOwnerId(). */
  ownerId?: string | null;
  /** Injected clock (tests). */
  now?: Date;
  /** Executor override (tests / explicit Manage wiring). */
  executor?: ApprovalExecutor;
  /** Host ctx forwarded to executors (e.g. broadcast origin). */
  ctx?: unknown;
  /** Audit override (tests); defaults to logAdmin / direct insert. */
  audit?: (actor: string, action: string, target: string,
    detail: string, reason: string) => Promise<void>;
}

export interface ApprovalExecution {
  /** The approving owner; executors run with owner authority. */
  actor: { userId: string; role: number };
  approval: ApprovalRow;
  payload: any;
  ctx?: unknown;
}

export type ApprovalExecutor =
  (execution: ApprovalExecution) => Promise<unknown>;

// ---------- Executor registry (one system) ----------
// write.ts registers classroom/staff tool executors and sensitive.ts
// registers `sensitive:<action>` executors at module load. This
// module never statically imports them (they import this module);
// resolveExecutor() dynamic-imports them only when the registry is
// cold, e.g. a Manage route that imported approval.ts alone.
const executors = new Map<string, ApprovalExecutor>();

export function registerApprovalExecutor(
  action: string, executor: ApprovalExecutor,
): void {
  executors.set(action, executor);
}

export function getApprovalExecutor(
  action: string,
): ApprovalExecutor | undefined {
  return executors.get(action);
}

/** Test-only: drop a registration made by a test. */
export function unregisterApprovalExecutor(action: string): void {
  executors.delete(action);
}

async function resolveExecutor(
  action: string, deps: ApprovalDeps,
): Promise<ApprovalExecutor> {
  if (deps.executor) return deps.executor;
  const registered = executors.get(action);
  if (registered) return registered;
  // Cold registry (Manage-only import): load the registering modules.
  await import("./write");
  await import("./sensitive");
  const loaded = executors.get(action);
  if (!loaded)
    fail("INVALID_INPUT",
      `No executor is registered for approval action "${action}". The request stays pending; this is a wiring bug, not an approval.`);
  return loaded!;
}

// ---------- Schema (idempotent; see migration debt above) ----------

const ensuredDbs = new WeakSet<object>();

export async function ensureApprovalSchema(
  db?: D1DatabaseLike,
): Promise<D1DatabaseLike> {
  const database = db ?? (await getDb());
  if (ensuredDbs.has(database)) return database;
  await database.prepare(
    `CREATE TABLE IF NOT EXISTS community_mcp_approval_requests (
       id TEXT PRIMARY KEY, community_id TEXT NOT NULL,
       requested_by TEXT NOT NULL, action TEXT NOT NULL,
       payload_json TEXT NOT NULL, payload_hash TEXT NOT NULL,
       summary TEXT NOT NULL DEFAULT '',
       status TEXT NOT NULL DEFAULT 'pending'
         CHECK (status IN ('pending','approved','rejected','executed','expired')),
       approved_by TEXT, decided_at TEXT, executed_at TEXT,
       expires_at TEXT NOT NULL, created_at TEXT NOT NULL,
       result_json TEXT)`,
  ).run();
  await database.prepare(
    "CREATE INDEX IF NOT EXISTS idx_mcp_approvals_status ON community_mcp_approval_requests (community_id, status, expires_at)",
  ).run();
  await database.prepare(
    "CREATE INDEX IF NOT EXISTS idx_mcp_approvals_requester ON community_mcp_approval_requests (community_id, requested_by, created_at)",
  ).run();
  // One live pending request per identical preview: re-previewing the
  // same action+payload returns the existing request instead of
  // spamming Manage with duplicates.
  await database.prepare(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_approvals_pending_dedupe
       ON community_mcp_approval_requests
          (community_id, requested_by, action, payload_hash)
       WHERE status = 'pending'`,
  ).run();
  ensuredDbs.add(database);
  return database;
}

const nowOf = (deps: ApprovalDeps) => deps.now ?? new Date();
const actorIdOf = (actor: ApprovalActor): string =>
  String(actor.userId ?? actor.id ?? "");

async function auditApproval(
  deps: ApprovalDeps, db: D1DatabaseLike, actor: string, event: string,
  row: Pick<ApprovalRow, "id" | "action" | "requested_by">,
  reason = "",
): Promise<void> {
  const action = `mcp.approval_${event}`;
  const target = `${row.action}:${row.id}`;
  const detail = `via=mcp approval:${row.id} requested_by:${row.requested_by}`;
  if (deps.audit) return deps.audit(actor, action, target, detail, reason);
  if (!deps.db) return logAdmin(actor, action, target, detail, reason);
  // Injected DB: write the same community_admin_log row logAdmin
  // would, through the injected connection (tests, Manage route).
  await db.prepare(
    "INSERT INTO community_admin_log (id, community_id, actor, action, target, detail, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(crypto.randomUUID(), COMMUNITY_ID, actor, action, target,
    detail, reason.slice(0, 500), nowOf(deps).toISOString()).run();
}

/** Expire sweep on read: pending/approved past expires_at can never
 *  execute. Approved-but-unexecuted only exists after a crash between
 *  decide and execute; it expires on the same TTL. */
export async function expireApprovals(
  deps: ApprovalDeps = {},
): Promise<number> {
  const db = await ensureApprovalSchema(deps.db);
  const now = nowOf(deps).toISOString();
  const stale = await db.prepare(
    `SELECT id, action, requested_by FROM community_mcp_approval_requests
      WHERE community_id = ? AND status IN ('pending','approved')
        AND expires_at <= ?`,
  ).bind(COMMUNITY_ID, now).all<Pick<ApprovalRow, "id" | "action" | "requested_by">>();
  const rows = stale.results ?? [];
  if (!rows.length) return 0;
  const res = await db.prepare(
    `UPDATE community_mcp_approval_requests SET status = 'expired'
      WHERE community_id = ? AND status IN ('pending','approved')
        AND expires_at <= ?`,
  ).bind(COMMUNITY_ID, now).run() as { meta?: { changes?: number } };
  for (const row of rows)
    await auditApproval(deps, db, row.requested_by, "expired", row);
  return res.meta?.changes ?? rows.length;
}

async function findApproval(
  db: D1DatabaseLike, id: string,
): Promise<ApprovalRow | null> {
  const row = await db.prepare(
    "SELECT * FROM community_mcp_approval_requests WHERE community_id = ? AND id = ?",
  ).bind(COMMUNITY_ID, id).first<ApprovalRow>();
  return row ?? null;
}

/** Public shape for Manage + staff polling: payload/result parsed. */
export function publicApproval(row: ApprovalRow) {
  const parse = (json: string | null) => {
    if (!json) return null;
    try { return JSON.parse(json); } catch { return null; }
  };
  return {
    id: row.id,
    approval_request_id: row.id,
    action: row.action,
    summary: row.summary,
    payload: parse(row.payload_json),
    requested_by: row.requested_by,
    status: row.status,
    approved_by: row.approved_by,
    decided_at: row.decided_at,
    executed_at: row.executed_at,
    expires_at: row.expires_at,
    created_at: row.created_at,
    result: parse(row.result_json),
  };
}
export type PublicApproval = ReturnType<typeof publicApproval>;

// ---------- Create / read ----------

export async function createApprovalRequest(
  input: {
    requestedBy: string;
    action: string;
    payload: unknown;
    summary: string;
    reason?: string;
  },
  deps: ApprovalDeps = {},
): Promise<PublicApproval & { deduped: boolean }> {
  if (!input.requestedBy || !input.action)
    fail("INVALID_INPUT", "Approval request needs a requester and an action.");
  // JSON round-trip first so the stored payload and its hash agree
  // exactly (undefined fields cannot survive storage).
  const payload = JSON.parse(JSON.stringify(input.payload ?? {}));
  const payloadJson = JSON.stringify(payload);
  if (payloadJson.length > MAX_PAYLOAD_CHARS)
    fail("INVALID_INPUT",
      "This preview is too large to hold for owner approval. Split it into smaller changes.");
  const db = await ensureApprovalSchema(deps.db);
  await expireApprovals(deps);
  const hash = await payloadHash(input.action, payload);
  const existing = await db.prepare(
    `SELECT * FROM community_mcp_approval_requests
      WHERE community_id = ? AND requested_by = ? AND action = ?
        AND payload_hash = ? AND status = 'pending'`,
  ).bind(COMMUNITY_ID, input.requestedBy, input.action, hash)
    .first<ApprovalRow>();
  if (existing) return { ...publicApproval(existing), deduped: true };
  const now = nowOf(deps);
  const row: ApprovalRow = {
    id: crypto.randomUUID(),
    community_id: COMMUNITY_ID,
    requested_by: input.requestedBy,
    action: input.action,
    payload_json: payloadJson,
    payload_hash: hash,
    summary: String(input.summary ?? "").slice(0, 1000),
    status: "pending",
    approved_by: null,
    decided_at: null,
    executed_at: null,
    expires_at: new Date(now.getTime() + APPROVAL_TTL_MS).toISOString(),
    created_at: now.toISOString(),
    result_json: null,
  };
  try {
    await db.prepare(
      `INSERT INTO community_mcp_approval_requests
         (id, community_id, requested_by, action, payload_json,
          payload_hash, summary, status, approved_by, decided_at,
          executed_at, expires_at, created_at, result_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?, ?, NULL)`,
    ).bind(row.id, row.community_id, row.requested_by, row.action,
      row.payload_json, row.payload_hash, row.summary,
      row.expires_at, row.created_at).run();
  } catch (e) {
    // Concurrent identical preview won the dedupe index race.
    const raced = await db.prepare(
      `SELECT * FROM community_mcp_approval_requests
        WHERE community_id = ? AND requested_by = ? AND action = ?
          AND payload_hash = ? AND status = 'pending'`,
    ).bind(COMMUNITY_ID, input.requestedBy, input.action, hash)
      .first<ApprovalRow>();
    if (raced) return { ...publicApproval(raced), deduped: true };
    throw e;
  }
  await auditApproval(deps, db, input.requestedBy, "requested", row,
    String(input.reason ?? payload?.reason ?? ""));
  return { ...publicApproval(row), deduped: false };
}

export async function listApprovalRequests(
  filter: { status?: ApprovalStatus; requestedBy?: string; limit?: number } = {},
  deps: ApprovalDeps = {},
): Promise<PublicApproval[]> {
  const db = await ensureApprovalSchema(deps.db);
  await expireApprovals(deps);
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 100);
  const clauses = ["community_id = ?"];
  const binds: unknown[] = [COMMUNITY_ID];
  if (filter.status) { clauses.push("status = ?"); binds.push(filter.status); }
  if (filter.requestedBy) {
    clauses.push("requested_by = ?"); binds.push(filter.requestedBy);
  }
  const out = await db.prepare(
    `SELECT * FROM community_mcp_approval_requests
      WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?`,
  ).bind(...binds, limit).all<ApprovalRow>();
  return (out.results ?? []).map(publicApproval);
}

/** Manage inbox: everything awaiting the owner's decision. */
export const listPendingApprovals = (
  deps: ApprovalDeps = {},
): Promise<PublicApproval[]> =>
  listApprovalRequests({ status: "pending" }, deps);

export async function getApprovalRequest(
  id: string, deps: ApprovalDeps = {},
): Promise<PublicApproval | null> {
  const db = await ensureApprovalSchema(deps.db);
  await expireApprovals(deps);
  const row = await findApproval(db, id);
  return row ? publicApproval(row) : null;
}

// ---------- Decide / execute (owner only, Manage) ----------

async function assertApprovalOwner(
  actor: ApprovalActor, deps: ApprovalDeps,
): Promise<string> {
  const actorId = actorIdOf(actor);
  const ownerId = deps.ownerId !== undefined
    ? deps.ownerId : await currentOwnerId(deps.db);
  if (!actorId || !ownerId || actorId !== ownerId)
    fail("FORBIDDEN",
      "Only the community owner can approve or reject approval requests, in Manage.");
  return actorId;
}

/** Atomic approved -> executed claim, then run the executor exactly
 *  once. A failed execution still consumes the approval (same rule
 *  as confirm tokens): the failure is stored in result_json and
 *  rethrown, and staff preview again for a fresh request. */
export async function executeApproved(
  actor: ApprovalActor, id: string, deps: ApprovalDeps = {},
): Promise<PublicApproval> {
  const ownerId = await assertApprovalOwner(actor, deps);
  const db = await ensureApprovalSchema(deps.db);
  await expireApprovals(deps);
  const row = await findApproval(db, id);
  if (!row) fail("NOT_FOUND", "Approval request not found.");
  if (row!.status !== "approved")
    fail("CONFLICT",
      `Approval request is ${row!.status}, not approved; it cannot execute.`);
  const payload = JSON.parse(row!.payload_json);
  if ((await payloadHash(row!.action, payload)) !== row!.payload_hash)
    fail("CONFLICT",
      "Approval payload mismatch (stored payload changed since preview). It will not execute; preview again.");
  const executor = await resolveExecutor(row!.action, deps);
  const now = nowOf(deps).toISOString();
  const claim = await db.prepare(
    `UPDATE community_mcp_approval_requests
        SET status = 'executed', executed_at = ?
      WHERE id = ? AND community_id = ? AND status = 'approved'
        AND expires_at > ?`,
  ).bind(now, id, COMMUNITY_ID, now).run() as
    { meta?: { changes?: number } };
  if (!claim.meta?.changes)
    fail("CONFLICT",
      "This approval was already executed or expired. Preview again for a fresh request.");
  let result: unknown;
  try {
    result = await executor({
      actor: { userId: ownerId, role: Math.max(actor.role ?? 50, 50) },
      approval: { ...row!, status: "executed", executed_at: now },
      payload,
      ctx: deps.ctx,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Execution failed.";
    await db.prepare(
      "UPDATE community_mcp_approval_requests SET result_json = ? WHERE id = ? AND community_id = ?",
    ).bind(JSON.stringify({ ok: false, error: message }), id, COMMUNITY_ID).run();
    await auditApproval(deps, db, ownerId, "execute_failed", row!,
      String(payload?.reason ?? ""));
    throw e;
  }
  await db.prepare(
    "UPDATE community_mcp_approval_requests SET result_json = ? WHERE id = ? AND community_id = ?",
  ).bind(JSON.stringify(result ?? { ok: true }), id, COMMUNITY_ID).run();
  await auditApproval(deps, db, ownerId, "executed", row!,
    String(payload?.reason ?? ""));
  const done = await findApproval(db, id);
  return publicApproval(done!);
}

/** Owner decision. Approve = atomic pending -> approved, then
 *  executeApproved (which claims approved -> executed). Reject never
 *  executes. Non-owner decide is FORBIDDEN before any state change. */
export async function decideApproval(
  actor: ApprovalActor,
  id: string,
  decision: "approve" | "reject",
  deps: ApprovalDeps & { reason?: string } = {},
): Promise<PublicApproval> {
  const ownerId = await assertApprovalOwner(actor, deps);
  const db = await ensureApprovalSchema(deps.db);
  await expireApprovals(deps);
  const row = await findApproval(db, id);
  if (!row) fail("NOT_FOUND", "Approval request not found.");
  if (row!.status !== "pending")
    fail("CONFLICT",
      `Approval request is already ${row!.status}; it cannot be decided again.`);
  const now = nowOf(deps).toISOString();
  if (decision === "approve") {
    // Fail before deciding if nothing can execute this action, so the
    // request stays pending instead of approved-but-stuck.
    await resolveExecutor(row!.action, deps);
    const claim = await db.prepare(
      `UPDATE community_mcp_approval_requests
          SET status = 'approved', approved_by = ?, decided_at = ?
        WHERE id = ? AND community_id = ? AND status = 'pending'
          AND expires_at > ?`,
    ).bind(ownerId, now, id, COMMUNITY_ID, now).run() as
      { meta?: { changes?: number } };
    if (!claim.meta?.changes)
      fail("CONFLICT",
        "This approval was already decided or expired. Refresh Manage.");
    await auditApproval(deps, db, ownerId, "approved", row!,
      String(deps.reason ?? ""));
    return executeApproved(actor, id, deps);
  }
  const claim = await db.prepare(
    `UPDATE community_mcp_approval_requests
        SET status = 'rejected', approved_by = ?, decided_at = ?
      WHERE id = ? AND community_id = ? AND status = 'pending'
        AND expires_at > ?`,
  ).bind(ownerId, now, id, COMMUNITY_ID, now).run() as
    { meta?: { changes?: number } };
  if (!claim.meta?.changes)
    fail("CONFLICT",
      "This approval was already decided or expired. Refresh Manage.");
  await auditApproval(deps, db, ownerId, "rejected", row!,
    String(deps.reason ?? ""));
  const done = await findApproval(db, id);
  return publicApproval(done!);
}

// ---------- Manage dispatch (sibling route wires this) ----------

/** One entry point for the Manage site route. Input:
 *  { action: "list" | "get" | "approve" | "reject",
 *    approval_request_id?, status?, limit?, reason? }
 *  (`decision`/`op` accepted as aliases for action, `id` for
 *  approval_request_id.) Owner lists everything; staff list/get only
 *  their own requests. Approve/reject are owner-only. Throws
 *  McpToolError (guard.ts) — map with errorResult() in the route. */
export async function handleApprovalAction(
  actor: ApprovalActor, input: any, deps: ApprovalDeps = {},
): Promise<Record<string, unknown>> {
  const verb = String(input?.action ?? input?.decision ?? input?.op ?? "list");
  const id = String(input?.approval_request_id ?? input?.id ?? "");
  const actorId = actorIdOf(actor);
  const ownerId = deps.ownerId !== undefined
    ? deps.ownerId : await currentOwnerId(deps.db);
  const isOwner = !!actorId && !!ownerId && actorId === ownerId;
  if (verb === "list") {
    const status = input?.status as ApprovalStatus | undefined;
    const requests = isOwner
      ? await listApprovalRequests(
          { status: status ?? "pending", limit: input?.limit }, deps)
      : await listApprovalRequests(
          { status, requestedBy: actorId, limit: input?.limit }, deps);
    return { ok: true, approval_requests: requests };
  }
  if (verb === "get") {
    if (!id) fail("INVALID_INPUT", "approval_request_id is required.");
    const request = await getApprovalRequest(id, deps);
    if (!request || (!isOwner && request!.requested_by !== actorId))
      fail("NOT_FOUND", "Approval request not found.");
    return { ok: true, approval_request: request };
  }
  if (verb === "approve" || verb === "reject") {
    if (!id) fail("INVALID_INPUT", "approval_request_id is required.");
    const request = await decideApproval(actor, id, verb,
      { ...deps, reason: String(input?.reason ?? "") });
    return { ok: true, approval_request: request };
  }
  return fail("INVALID_INPUT",
    `Unknown approval action "${verb}". Use list, get, approve, or reject.`);
}

/** Caller for executing an approved request with owner authority.
 *  The actor id is a person_id already verified === currentOwnerId()
 *  by executeApproved, so this must NOT go through resolveCaller
 *  (which maps an EmDash door id to a person and would mis-map a
 *  person_id). There is no EmDash door session behind a Manage
 *  decision; emdashUserId mirrors personId and is not door auth. */
export async function approvalOwnerCaller(
  actor: { userId: string; role: number },
): Promise<Caller> {
  const community = await getCommunityBySlug(COMMUNITY_SLUG);
  if (!community) fail("NOT_FOUND", "Community not found.");
  const role = Math.max(actor.role, 50);
  const [status, gate] = await Promise.all([
    membershipStatus(community!.id, actor.userId),
    gateContext(actor.userId),
  ]);
  return {
    userId: actor.userId, personId: actor.userId,
    emdashUserId: actor.userId, role,
    staff: canRoleNumber(role, "gate.view", { isOwner: true }),
    community: community!, status, activeMember: true, gate,
  };
}

// ---------- Polling tools (read-only; decide is Manage-only) ----------
// The requester polls their own requests (staff, or an assigned
// moderator who previewed a ban/mute); the owner reads all. Scoping
// below is the gate — a caller with no requests sees an empty list.

export const approvalHandlers = {
  async list_approval_requests(c: Caller, input: any) {
    const owner = await isOwnerCaller(c);
    const requests = await listApprovalRequests({
      status: input.status,
      requestedBy: owner ? undefined : c.userId,
      limit: input.limit,
    });
    return {
      ok: true,
      approval_requests: requests,
      next: owner
        ? "Approve or reject pending requests in Manage; there is no MCP approve tool."
        : "The owner approves or rejects in Manage. Poll this tool for the outcome; executed requests carry their result.",
    };
  },

  async get_approval_request(c: Caller, input: any) {
    const request = await getApprovalRequest(
      String(input.approval_request_id));
    const owner = await isOwnerCaller(c);
    if (!request || (!owner && request!.requested_by !== c.userId))
      fail("NOT_FOUND", "Approval request not found.");
    return { ok: true, approval_request: request };
  },
};

export type ApprovalTool = keyof typeof approvalHandlers;
