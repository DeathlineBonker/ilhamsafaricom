// Community MCP OAuth authorize/consent (Fase 2, 2026-12-25).
//
// One token issuer: Cloudflare Workers OAuth Provider. One login:
// Better Auth (the community door). This handler is the provider's
// authorizeEndpoint: parse the OAuth request, require a Better Auth
// session (not signed in -> community sign-in, then back here),
// show consent with account + live role + requested scope, and on
// Allow complete authorization with props { person_id } ONLY.
// @better-auth/mcp is deliberately NOT installed: two authorization
// servers would mean two consent/revoke systems.
import {
  AuthorizationError, getOAuthApi,
  type OAuthHelpers, type OAuthProviderOptions,
} from "@cloudflare/workers-oauth-provider";
import { COMMUNITY_NAME, COMMUNITY_PATH } from "../constants";
import { canRoleNumber, isOwnerPerson } from "../capability";
import { resolveViewer } from "../../../../src/lib/identity";
import { resolveMcpCaller } from "./access-token";
import { handleMcpApiRequest, MCP_ROUTE, MCP_SCOPES } from "./endpoint";

export const AUTHORIZE_ROUTE = "/oauth/authorize";
export const TOKEN_ROUTE = "/oauth/token";
export const REGISTER_ROUTE = "/oauth/register";
const RETURN_COOKIE = "sdq_mcp_authorize";

export interface McpEnv {
  OAUTH_KV: unknown;
  OAUTH_PROVIDER?: OAuthHelpers;
  BETTER_AUTH_URL?: string;
  [key: string]: unknown;
}

/** The one OAuthProvider configuration. Resource = this
 *  environment's MCP URL (BETTER_AUTH_URL is the canonical origin
 *  per environment), so a staging token never works in production. */
export function oauthProviderOptions(
  env: McpEnv,
  defaultFetch: (req: Request, env: McpEnv, ctx: unknown) => Promise<Response>,
): OAuthProviderOptions<McpEnv> {
  const origin = (env.BETTER_AUTH_URL ?? "").replace(/\/$/, "");
  return {
    apiRoute: MCP_ROUTE,
    apiHandler: {
      fetch: (request: Request, e: McpEnv, ctx: unknown) =>
        handleMcpApiRequest(request, e, ctx),
    } as never,
    defaultHandler: {
      fetch: async (request: Request, e: McpEnv, ctx: unknown) => {
        if (new URL(request.url).pathname === AUTHORIZE_ROUTE)
          return handleAuthorize(request, e);
        return defaultFetch(request, e, ctx);
      },
    } as never,
    authorizeEndpoint: AUTHORIZE_ROUTE,
    tokenEndpoint: TOKEN_ROUTE,
    clientRegistrationEndpoint: REGISTER_ROUTE,
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: [...MCP_SCOPES],
    requiredScopes: ["mcp:read"],
    resourceMetadata: {
      resource: `${origin}${MCP_ROUTE}`,
      authorization_servers: [origin],
      resource_name: `${COMMUNITY_NAME} Community`,
      bearer_methods_supported: ["header"],
    },
  };
}

/** OAuth helpers outside the provider fetch (Profile revoke route). */
export function oauthHelpers(env: McpEnv): OAuthHelpers {
  if (env.OAUTH_PROVIDER) return env.OAUTH_PROVIDER;
  return getOAuthApi(
    oauthProviderOptions(env, async () =>
      new Response("Not found", { status: 404 })),
    env as never,
  );
}

const esc = (v: unknown) => String(v ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function roleLabel(role: number, owner: boolean): string {
  if (owner) return "Owner";
  if (canRoleNumber(role, "classroom.manage")) return "Editor";
  if (canRoleNumber(role, "gate.view")) return "Team";
  return "Member";
}

function cookieValue(request: Request, name: string): string {
  const raw = request.headers.get("Cookie") ?? "";
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return "";
}

export async function handleAuthorize(
  request: Request, env: McpEnv,
): Promise<Response> {
  const oauth = oauthHelpers(env);
  const url = new URL(request.url);
  // Sign-in returnTo is length-capped, so the full OAuth query rides
  // a short-lived httpOnly cookie across the login round-trip.
  if (request.method === "GET" && !url.searchParams.get("client_id")) {
    const saved = cookieValue(request, RETURN_COOKIE);
    if (saved) {
      const target = new URL(AUTHORIZE_ROUTE, url.origin);
      target.search = saved;
      return Response.redirect(target.toString(), 302);
    }
  }
  let authRequest;
  try {
    authRequest = await oauth.parseAuthRequest(request);
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo)
      return Response.redirect(e.redirectTo, 302);
    return new Response(
      "This connection request is invalid. Start again from your AI agent.",
      { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const viewer = await resolveViewer(request, null).catch(() => null);
  if (!viewer?.personId) {
    const signIn = new URL(`${COMMUNITY_PATH}/sign-in`, url.origin);
    signIn.searchParams.set("returnTo", AUTHORIZE_ROUTE);
    const headers = new Headers({ Location: signIn.toString() });
    headers.append("Set-Cookie",
      `${RETURN_COOKIE}=${encodeURIComponent(url.search.slice(1))}; Path=${AUTHORIZE_ROUTE}; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
    return new Response(null, { status: 302, headers });
  }
  const personId = viewer.personId;
  const caller = await resolveMcpCaller(personId).catch(() => null);
  if (!caller || !caller.activeMember
    || caller.status === "banned" || caller.status === "left"
    || caller.status === "removed")
    return new Response(
      "Your membership is not active, so an AI agent cannot connect as you.",
      { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });

  if (request.method === "GET") {
    const details = await oauth.describeConsent(authRequest);
    const consent = await oauth.beginConsent(authRequest);
    const requested = new Set(authRequest.scope ?? []);
    const owner = isOwnerPerson(personId, caller.community?.owner_user_id);
    const scopeBox = (scope: string, label: string, hint: string) => `
      <label style="display:block;margin:12px 0">
        <input type="checkbox" name="scope" value="${scope}"
          ${requested.has(scope) ? "checked" : ""}>
        <strong>${label}</strong> — ${hint}
      </label>`;
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect your AI</title></head>
<body style="font-family:system-ui,sans-serif;max-width:480px;margin:48px auto;padding:0 20px;line-height:1.5">
<h1 style="font-size:22px">Connect your AI agent?</h1>
<p><strong>${esc(details.clientName || "An AI agent")}</strong> wants to act
as <strong>${esc(viewer.email || viewer.name || "you")}</strong>
(${roleLabel(caller.role, owner)}) in ${esc(COMMUNITY_NAME)}.</p>
<p>It will only ever have your own access. Anything outside your role
is rejected, never queued. You can revoke this any time in
Profile → Connect your AI.</p>
<p style="color:#666;font-size:14px">Check the agent name is the one you
started from — anyone can register a similar name.</p>
<form method="post" action="${AUTHORIZE_ROUTE}">
<input type="hidden" name="handle" value="${esc(consent.handle)}">
${requested.has("offline_access")
  ? '<input type="hidden" name="scope" value="offline_access">' : ""}
${scopeBox("mcp:read", "Read", "see community content you can see")}
${scopeBox("mcp:write", "Write", "post, edit and manage inside your role")}
<div style="display:flex;gap:12px;margin-top:20px">
<button type="submit" name="decision" value="approve"
  style="flex:1;padding:12px;font-size:16px">Allow</button>
<button type="submit" name="decision" value="deny"
  style="flex:1;padding:12px;font-size:16px">Deny</button>
</div></form></body></html>`;
    consent.headers.set("Content-Type", "text/html; charset=utf-8");
    return new Response(html, { headers: consent.headers });
  }

  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const granted = form.getAll("scope").map(String)
    .filter((s) => (MCP_SCOPES as readonly string[]).includes(s));
  if (!granted.includes("mcp:read") && !granted.includes("mcp:write"))
    return new Response("Choose at least Read or Write, or Deny.",
      { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const approved = await oauth.approveConsent(request, handle,
    { scope: granted });
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: personId,
    metadata: {},
    scope: granted,
    props: { person_id: personId },
  });
  approved.headers.set("Location", redirectTo);
  approved.headers.append("Set-Cookie",
    `${RETURN_COOKIE}=; Path=${AUTHORIZE_ROUTE}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  return new Response(null, { status: 302, headers: approved.headers });
}
