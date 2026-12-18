// Personal MCP token management (Stage 5): the signed-in person
// (Better Auth member door or EmDash team door, resolved to one
// person by viewerUser) lists, creates, and revokes their own
// tokens for POST /api/community/mcp. The plaintext token is
// returned exactly once, at creation. Active membership (or
// staff/owner) required to create; banned/left/removed cannot.
import type { APIRoute } from "astro";
import { viewerUser } from "../../../lib/identity";
import { apiFail, apiOk, csrfGuard } from "../../../lib/api";
import {
  createMcpToken, listMcpTokens, resolveTokenCaller, revokeMcpToken,
} from "../../../../plugins/community/src/mcp/access-token";
import { McpToolError } from "../../../../plugins/community/src/mcp/guard";

export const prerender = false;

const publicRow = (r: Awaited<ReturnType<typeof listMcpTokens>>[number]) => ({
  id: r.id, label: r.label, scope: r.scope,
  expires_at: r.expires_at, revoked_at: r.revoked_at,
  last_used_at: r.last_used_at, created_at: r.created_at,
});

export const GET: APIRoute = async ({ locals, request }) => {
  const user = viewerUser(locals);
  if (!user) return apiFail("Sign in first.", 401);
  const tokens = await listMcpTokens(user.id);
  return apiOk({
    endpoint: new URL("/api/community/mcp", request.url).toString(),
    tokens: tokens.map(publicRow),
  });
};

export const POST: APIRoute = async ({ locals, request }) => {
  const user = viewerUser(locals);
  if (!user) return apiFail("Sign in first.", 401);
  const denied = csrfGuard(request);
  if (denied) return denied;
  let body: { label?: unknown; scope?: unknown; expires_days?: unknown };
  try { body = await request.json(); } catch {
    return apiFail("Invalid JSON.", 400);
  }
  const caller = await resolveTokenCaller(user.id);
  if (caller.status === "banned" || caller.status === "left"
    || caller.status === "removed" || !caller.activeMember)
    return apiFail(
      "An active membership is required to create an MCP token.", 403);
  try {
    const { token, row } = await createMcpToken(user.id, {
      label: body.label, scope: body.scope,
      expiresDays: body.expires_days,
    });
    return apiOk({
      token,
      endpoint: new URL("/api/community/mcp", request.url).toString(),
      ...publicRow(row),
      note: "Copy this token now. It is shown once and cannot be recovered; revoke it and create a new one if you lose it.",
    }, 201);
  } catch (e) {
    if (e instanceof McpToolError) return apiFail(e.message, 409);
    throw e;
  }
};

export const DELETE: APIRoute = async ({ locals, request }) => {
  const user = viewerUser(locals);
  if (!user) return apiFail("Sign in first.", 401);
  const denied = csrfGuard(request);
  if (denied) return denied;
  let body: { id?: unknown };
  try { body = await request.json(); } catch {
    return apiFail("Invalid JSON.", 400);
  }
  const id = String(body.id ?? "");
  if (!id) return apiFail("Token id is required.", 400);
  const revoked = await revokeMcpToken(user.id, id);
  return revoked
    ? apiOk({ revoked: true, id })
    : apiFail("Token not found or already revoked.", 404);
};
