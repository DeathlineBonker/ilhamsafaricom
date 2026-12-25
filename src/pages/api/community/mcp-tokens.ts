// Connected AI agents (Fase 2): the signed-in person lists and
// revokes their OAuth grants for /api/community/mcp. Personal
// tokens are dead — agents connect by URL + login + consent, and
// the Cloudflare Workers OAuth Provider owns the grants in OAUTH_KV.
import type { APIRoute } from "astro";
import { viewerUser } from "../../../lib/identity";
import { apiFail, apiOk, csrfGuard } from "../../../lib/api";
import {
  oauthHelpers, type McpEnv,
} from "../../../../plugins/community/src/mcp/authorize";

export const prerender = false;

async function helpers() {
  const { env } = (await import("virtual:emdash/env")) as unknown as { env: McpEnv };
  return oauthHelpers(env);
}

export const GET: APIRoute = async ({ locals, request }) => {
  const user = viewerUser(locals);
  if (!user) return apiFail("Sign in first.", 401);
  const oauth = await helpers();
  const { items } = await oauth.listUserGrants(user.id, { limit: 50 });
  const agents = await Promise.all(items.map(async (g) => {
    const client = await oauth.lookupClient(g.clientId).catch(() => null);
    return {
      id: g.id,
      client_name: client?.clientName ?? "AI agent",
      scope: g.scope,
      created_at: g.createdAt ?? null,
    };
  }));
  return apiOk({
    endpoint: new URL("/api/community/mcp", request.url).toString(),
    agents,
  });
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
  if (!id) return apiFail("Agent id is required.", 400);
  const oauth = await helpers();
  await oauth.revokeGrant(id, user.id);
  return apiOk({ revoked: true, id });
};
