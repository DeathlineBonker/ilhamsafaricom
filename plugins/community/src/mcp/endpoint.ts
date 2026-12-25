// Community MCP endpoint (Fase 2, 2026-12-25): Cloudflare system.
//
// Transport is the Cloudflare Agents SDK stateless Streamable HTTP
// handler (createMcpHandler) with McpServer from the official MCP
// TypeScript SDK. OAuth 2.1 (discovery, registration, PKCE, consent
// grant, access+refresh, revoke) is the Cloudflare Workers OAuth
// Provider, the ONLY MCP token issuer. Login is Better Auth
// (authorize.ts). The old hand-built JSON-RPC transport and personal
// sdq_mcp_ tokens are dead; /api/community/mcp stays the one URL.
//
// OAuth props carry only person_id. Caller authority (role, tier,
// ban, moderator categories) is resolved live from D1 per request
// (access-token.ts), so a revoked role dies immediately. Scope
// mcp:read lists/calls member reads only — staff drafts need
// mcp:write. Tools outside the live role are not registered at all.
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { resolveMcpCaller, type McpScope } from "./access-token";
import { errorResult, fail, McpToolError, type Caller } from "./guard";
import {
  callCommunityTool, communityTools, toolVisibleToCaller,
} from "./tools";

export const MCP_ROUTE = "/api/community/mcp";
export const MCP_SCOPES = ["mcp:read", "mcp:write", "offline_access"] as const;

export interface McpAuthProps { person_id: string }

/** Tools this caller+scope may see and call. One answer for
 *  tools/list (registration) and tools/call (handler re-check). */
export function visibleTools(caller: Caller, scope: McpScope) {
  return communityTools().filter((t) =>
    toolVisibleToCaller(t, caller)
    && (scope === "write" || (t.readOnly && !t.privilegedRead)));
}

function createServer(caller: Caller, scope: McpScope, origin: string) {
  const server = new McpServer(
    { name: "community-mcp", version: "2.0.0" },
    {
      instructions:
        "You act as the person who connected you, inside their live " +
        "community role. Tools outside that role are rejected, never queued.",
    },
  );
  for (const tool of visibleTools(caller, scope)) {
    (server.registerTool as (...a: unknown[]) => unknown)(
      `community__${tool.name}`,
      {
        description: tool.description,
        inputSchema: tool.input as never,
        annotations: {
          readOnlyHint: tool.readOnly,
          destructiveHint: tool.destructive,
        },
      },
      async (input: unknown) => {
        const out = await callCommunityTool(caller, tool.name, input ?? {}, {
          user: { id: caller.personId, role: caller.role },
          tokenScopes: [`mcp:${scope}`],
          url: (path: string) => new URL(path, origin).toString(),
        });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(out, null, 2) }],
          structuredContent: out,
          isError: out.ok === false,
        };
      },
    );
  }
  return server;
}

/** apiHandler for the OAuthProvider in src/worker.ts. The provider
 *  has already validated the access token and set ctx.props/ctx.auth;
 *  this resolves the live caller and hands off to createMcpHandler. */
export async function handleMcpApiRequest(
  request: Request, env: unknown, ctx: unknown,
): Promise<Response> {
  const c = ctx as {
    props?: McpAuthProps;
    auth?: { scope?: string[]; clientId?: string };
  };
  const personId = c.props?.person_id;
  if (!personId)
    return Response.json(
      { ok: false, error: "UNAUTHENTICATED", message: "Reconnect your AI agent." },
      { status: 401, headers: { "Cache-Control": "private, no-store" } });
  const scopes = c.auth?.scope ?? [];
  if (!scopes.includes("mcp:read") && !scopes.includes("mcp:write"))
    return Response.json(
      { ok: false, error: "FORBIDDEN", message: "Reconnect and approve mcp:read or mcp:write scope." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } });
  const scope: McpScope = scopes.includes("mcp:write") ? "write" : "read";
  let caller: Caller;
  try {
    caller = await resolveMcpCaller(personId);
    if (caller.status === "banned" || caller.status === "left"
      || caller.status === "removed")
      fail("FORBIDDEN",
        "Your membership is not active, so MCP access is off. Contact the admin if you think this is a mistake.");
    if (!caller.activeMember)
      fail("FORBIDDEN", "An active membership is required to use MCP.");
  } catch (e) {
    const out = errorResult(e);
    const status = e instanceof McpToolError && e.code === "FORBIDDEN" ? 403 : 401;
    return Response.json(out, {
      status, headers: { "Cache-Control": "private, no-store" },
    });
  }
  const origin = new URL(request.url).origin;
  const handler = createMcpHandler(
    () => createServer(caller, scope, origin),
    { route: MCP_ROUTE },
  );
  return handler(request, env as never, ctx as never);
}
