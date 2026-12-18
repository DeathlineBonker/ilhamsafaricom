// Community MCP endpoint (Stage 5): POST JSON-RPC with a personal
// token (Authorization: Bearer sdq_mcp_…). This is the door for
// Better-Auth-only members, whom the EmDash host MCP cannot
// authenticate (it knows only EmDash users). Same tools and
// capability checks as the host door; see
// plugins/community/src/mcp/endpoint.ts.
import type { APIRoute } from "astro";
import { handleCommunityMcpRequest } from "../../../../plugins/community/src/mcp/endpoint";

export const prerender = false;

export const POST: APIRoute = ({ request }) =>
  handleCommunityMcpRequest(request);

export const GET: APIRoute = ({ request }) =>
  handleCommunityMcpRequest(request);

export const DELETE: APIRoute = ({ request }) =>
  handleCommunityMcpRequest(request);
