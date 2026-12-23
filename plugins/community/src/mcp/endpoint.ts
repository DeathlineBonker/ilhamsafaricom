// Stage 5: the community MCP endpoint (POST /api/community/mcp).
//
// Streamable-HTTP MCP, stateless, JSON responses: initialize,
// notifications/initialized, ping, tools/list, tools/call. Auth is
// a personal token (access-token.ts) as `Authorization: Bearer …`
// — the door Better-Auth-only members can actually connect
// through, since the EmDash host MCP authenticates only EmDash
// users. Tool names match the host door (community__<tool>; the
// bare name is also accepted). Tools are listed only inside the
// person's capability (member / moderator category / staff /
// owner): a member never sees staff or owner tools. A
// read-scoped token lists and calls member read tools only —
// staff admin reads (drafts) need a write-scoped token, so
// "read only" never reads a draft. Handlers still enforce
// per-action/target limits.
import { z } from "astro/zod";
import type { D1DatabaseLike } from "../schema";
import {
  authenticateMcpToken, type AuthenticatedMcpToken,
} from "./access-token";
import { errorResult, McpToolError } from "./guard";
import {
  callCommunityTool, communityTools, toolVisibleToCaller,
} from "./tools";

export const MCP_PROTOCOL_VERSIONS = [
  "2025-06-18", "2025-03-26", "2024-11-05",
] as const;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const rpcResult = (id: unknown, result: unknown) => ({
  jsonrpc: "2.0", id: id ?? null, result,
});
const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: "2.0", id: id ?? null, error: { code, message },
});

function toolList(auth: AuthenticatedMcpToken) {
  return communityTools()
    .filter((t) => toolVisibleToCaller(t, auth.caller)
      && (auth.scope === "write" || (t.readOnly && !t.privilegedRead)))
    .map((t) => {
      let inputSchema: Record<string, unknown>;
      try {
        inputSchema = z.toJSONSchema(t.input) as Record<string, unknown>;
        delete inputSchema.$schema;
      } catch {
        inputSchema = { type: "object", properties: {} };
      }
      return {
        name: `community__${t.name}`,
        description: t.description,
        inputSchema,
        annotations: {
          readOnlyHint: t.readOnly,
          destructiveHint: t.destructive,
        },
      };
    });
}

async function handleOne(
  req: JsonRpcRequest, auth: AuthenticatedMcpToken, origin: string,
): Promise<Record<string, unknown> | null> {
  const { id, method, params } = req;
  switch (method) {
    case "initialize": {
      const requested = String(params?.protocolVersion ?? "");
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[])
        .includes(requested) ? requested : MCP_PROTOCOL_VERSIONS[0];
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "self-dev-quest-community", version: "1.0.0" },
        instructions:
          "You act as the member who issued this token, inside their role. " +
          "Tools outside that role are rejected, never queued.",
      });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null; // notification: no response body
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: toolList(auth) });
    case "tools/call": {
      const rawName = String(params?.name ?? "");
      const name = rawName.startsWith("community__")
        ? rawName.slice("community__".length) : rawName;
      const tool = communityTools().find((t) => t.name === name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${rawName}`);
      if ((auth.scope === "read" && !tool.readOnly)
        || (auth.scope === "read" && tool.privilegedRead)) {
        const out = {
          ok: false, error: "FORBIDDEN",
          message: "This MCP token is read-only: published member content only, no changes and no staff drafts. Create a write token in your profile for those.",
        };
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(out) }],
          structuredContent: out, isError: true,
        });
      }
      if (!toolVisibleToCaller(tool, auth.caller)) {
        const out = {
          ok: false, error: "FORBIDDEN",
          message: "This tool is outside your role. Your agent acts as you; tools outside that role are rejected, never queued.",
        };
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(out) }],
          structuredContent: out, isError: true,
        });
      }
      const out = await callCommunityTool(
        auth.caller, name, params?.arguments ?? {},
        {
          user: { id: auth.caller.personId, role: auth.caller.role },
          tokenScopes: [`community:${auth.scope}`],
          url: (path: string) => new URL(path, origin).toString(),
        },
      );
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        structuredContent: out,
        isError: out.ok === false,
      });
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method ?? ""}`);
  }
}

const json = (body: unknown, status = 200) => new Response(
  JSON.stringify(body),
  { status, headers: {
    "Content-Type": "application/json",
    "Cache-Control": "private, no-store",
  } },
);

/** Route entry. deps is the test seam (fixture db + caller deps);
 *  production passes nothing. */
export async function handleCommunityMcpRequest(
  request: Request,
  deps: {
    db?: D1DatabaseLike;
    callerDeps?: Parameters<typeof authenticateMcpToken>[2];
  } = {},
): Promise<Response> {
  if (request.method !== "POST")
    return json(rpcError(null, -32000,
      "Method not allowed. This is a stateless MCP endpoint — use POST."), 405);
  // DNS-rebinding guard (MCP streamable HTTP): a browser Origin,
  // when sent, must be this origin. MCP clients send none.
  const originHeader = request.headers.get("Origin");
  const url = new URL(request.url);
  if (originHeader && originHeader !== url.origin)
    return json(rpcError(null, -32000, "Cross-origin request refused."), 403);
  const bearer = request.headers.get("Authorization") ?? "";
  const token = bearer.startsWith("Bearer ") ? bearer.slice(7).trim() : "";
  let auth: AuthenticatedMcpToken;
  try {
    auth = await authenticateMcpToken(token, deps.db, deps.callerDeps);
  } catch (e) {
    const out = errorResult(e);
    const status = e instanceof McpToolError && e.code === "FORBIDDEN"
      ? 403 : 401;
    return new Response(JSON.stringify(out), {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "private, no-store",
        ...(status === 401
          ? { "WWW-Authenticate": 'Bearer realm="community-mcp"' } : {}),
      },
    });
  }
  let body: unknown;
  try { body = await request.json(); } catch {
    return json(rpcError(null, -32700, "Parse error: body must be JSON."), 400);
  }
  const requests = (Array.isArray(body) ? body : [body]) as JsonRpcRequest[];
  if (!requests.length || requests.some((r) => !r || typeof r !== "object"))
    return json(rpcError(null, -32600, "Invalid Request."), 400);
  const responses: Record<string, unknown>[] = [];
  for (const req of requests) {
    const res = await handleOne(req, auth, url.origin);
    if (res) responses.push(res);
  }
  if (!responses.length) return new Response(null, { status: 202 });
  return json(Array.isArray(body) ? responses : responses[0]);
}
