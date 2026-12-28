// Community MCP OAuth authorize/consent (Fase 2, 2026-12-25;
// consent repair 2026-12-25).
//
// One token issuer: Cloudflare Workers OAuth Provider. One login:
// Better Auth (the community door). This module owns the OAuth
// LOGIC only — parse the GET request, require a Better Auth
// session (not signed in -> community sign-in, then back here),
// describe/begin consent, approve/deny by handle, complete with
// props { person_id } ONLY. It renders NOTHING: the one render
// surface is src/pages/oauth/authorize.astro on the community
// frontend system (AuthCard/tokens/brand), like sign-in. The old
// hand-written HTML template here was a second frontend and died
// in the same change. @better-auth/mcp is deliberately NOT
// installed: two authorization servers would mean two
// consent/revoke systems.
//
// Library contract (docs/consent-page.md): GET parses the OAuth
// query and begins consent; the form POST carries only the
// one-time browser-bound handle, so POST must NOT parse again —
// the request comes back from storage via approve/denyConsent.
// Parsing the POST was the bug that made Allow AND Deny answer
// "invalid" for every client.
import {
  AuthorizationError, CimdFetchError, getOAuthApi,
  type OAuthHelpers, type OAuthProviderOptions,
} from "@cloudflare/workers-oauth-provider";
import { COMMUNITY_NAME, COMMUNITY_PATH } from "../constants";
import { canRoleNumber, isOwnerPerson } from "../capability";
import { resolveViewer } from "../../../../src/lib/identity";
import { resolveMcpCaller } from "./access-token";
import { handleMcpApiRequest, MCP_ROUTE, MCP_SCOPES } from "./endpoint";

export const AUTHORIZE_ROUTE = "/oauth/authorize";
/** Routes the OAuthProvider itself must handle: the MCP apiRoute,
 *  token, register, and its discovery metadata. Everything else —
 *  homepage included — is the site's own fetch, untouched
 *  (homepage staging 404, 2026-12-26: wrapping every site route
 *  through the provider cut `/` and `/id` before Astro).
 *  AUTHORIZE_ROUTE is deliberately NOT here: consent renders in
 *  Astro like sign-in. */
export function isOAuthProviderRoute(pathname: string): boolean {
  return pathname === MCP_ROUTE
    || pathname === TOKEN_ROUTE
    || pathname === REGISTER_ROUTE
    || pathname.startsWith("/.well-known/oauth-");
}

/** Registration normalization door (2026-12-28): automatic MCP
 *  clients send richer metadata than the provider library accepts
 *  (our own metadata advertises private_key_jwt, which the
 *  registration validator rejects). Normalize only client
 *  metadata; redirect URIs, PKCE, consent, and live role stay
 *  strict. Returns a new request, or the original when the body
 *  is not a JSON object. */
export async function normalizeClientRegistration(
  request: Request,
): Promise<Request> {
  let body: unknown;
  try { body = await request.clone().json(); } catch { return request; }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return request;
  const meta = { ...(body as Record<string, unknown>) };
  // Any-agent tolerance (Henry, 2026-12-28): every AI agent must
  // be able to connect, not only Muse. Normalize safe metadata
  // variations; redirect/PKCE/consent/role stay strict.
  if (typeof meta.redirect_uris === "string")
    meta.redirect_uris = [meta.redirect_uris];
  if (Array.isArray(meta.grant_types)) {
    const kept = meta.grant_types.filter((g) =>
      g === "authorization_code" || g === "refresh_token");
    if (kept.length) meta.grant_types = kept;
  }
  if (Array.isArray(meta.scope))
    meta.scope = meta.scope.filter((v) => typeof v === "string").join(" ");
  if (meta.client_name !== undefined && typeof meta.client_name !== "string")
    delete meta.client_name;
  if (Array.isArray(meta.response_types))
    meta.response_types = ["code"];
  const accepted = ["client_secret_basic", "client_secret_post", "none"];
  if (typeof meta.token_endpoint_auth_method === "string"
    && !accepted.includes(meta.token_endpoint_auth_method))
    meta.token_endpoint_auth_method = "none";
  if (Array.isArray(meta.token_endpoint_auth_methods_supported)) {
    const kept = meta.token_endpoint_auth_methods_supported
      .filter((m) => typeof m === "string" && accepted.includes(m));
    if (kept.length) meta.token_endpoint_auth_methods_supported = kept;
    else delete meta.token_endpoint_auth_methods_supported;
    if (typeof meta.token_endpoint_auth_method === "string"
      && Array.isArray(meta.token_endpoint_auth_methods_supported)
      && !meta.token_endpoint_auth_methods_supported
        .includes(meta.token_endpoint_auth_method))
      meta.token_endpoint_auth_method =
        meta.token_endpoint_auth_methods_supported[0];
  }
  for (const field of ["logo_uri", "client_uri", "policy_uri",
    "tos_uri", "jwks_uri"]) {
    const value = meta[field];
    if (value === undefined) continue;
    let ok = false;
    if (typeof value === "string") {
      try { ok = ["http:", "https:"].includes(new URL(value).protocol); }
      catch { ok = false; }
    }
    if (!ok) delete meta[field];
  }
  if (typeof meta.contacts === "string") meta.contacts = [meta.contacts];
  else if (Array.isArray(meta.contacts))
    meta.contacts = meta.contacts.filter((c) => typeof c === "string");
  else if (meta.contacts !== undefined) delete meta.contacts;
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Request(request.url, {
    method: request.method, headers, body: JSON.stringify(meta),
  });
}

/** Token request normalization door (2026-12-28): Muse and
 *  other agents POST /oauth/token as JSON; the provider library
 *  only accepts form-urlencoded. Accept both: JSON object body
 *  becomes form (arrays repeated, scope array space-joined,
 *  scalars stringified, null/undefined dropped). Form bodies and
 *  broken JSON pass through untouched for the library to judge. */
export async function normalizeTokenRequest(
  request: Request,
): Promise<Request> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) return request;
  let body: unknown;
  try { body = await request.clone().json(); } catch { return request; }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return request;
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) {
      if (key === "scope") {
        form.set(key, value.filter((v) => typeof v === "string").join(" "));
      } else {
        for (const item of value)
          if (item !== null && item !== undefined)
            form.append(key, typeof item === "object"
              ? JSON.stringify(item) : String(item));
      }
    } else {
      form.set(key, typeof value === "object"
        ? JSON.stringify(value) : String(value));
    }
  }
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/x-www-form-urlencoded");
  headers.delete("content-length");
  return new Request(request.url, {
    method: request.method, headers, body: form.toString(),
  });
}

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
 *  per environment), so a staging token never works in production.
 *  The authorize route is NOT intercepted here: it falls through
 *  to Astro (src/pages/oauth/authorize.astro) like every other
 *  page; token/register/MCP stay with the provider. */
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
      fetch: (request: Request, e: McpEnv, ctx: unknown) =>
        defaultFetch(request, e, ctx),
    } as never,
    authorizeEndpoint: AUTHORIZE_ROUTE,
    tokenEndpoint: TOKEN_ROUTE,
    clientRegistrationEndpoint: REGISTER_ROUTE,
    clientIdMetadataDocumentEnabled: true,
    onError: ({ code, description, status, internal }: any) => {
      console.warn("oauth_error", JSON.stringify({
        code, description, status,
        category: internal?.category, reason: internal?.reason,
      }));
    },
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

/** OAuth helpers outside the provider fetch (Profile revoke route,
 *  authorize page). */
export function oauthHelpers(env: McpEnv): OAuthHelpers {
  if (env.OAUTH_PROVIDER) return env.OAUTH_PROVIDER;
  return getOAuthApi(
    oauthProviderOptions(env, async () =>
      new Response("Not found", { status: 404 })),
    env as never,
  );
}

/** Connected agents (operator Fase 10): ONE owner for listing and
 *  revoking a person's own OAuth grants — the Profile route
 *  (mcp-tokens.ts) and the MCP tools are thin consumers, so the
 *  human and the agent see/revoke exactly the same grants.
 *  Revoke is scoped by userId inside the provider: another
 *  person's grant id revokes nothing. */
export interface ConnectedAgent {
  id: string; client_name: string; scope: string[];
  created_at: string | null;
}
export async function listConnectedAgents(
  env: McpEnv, userId: string,
  oauth: OAuthHelpers = oauthHelpers(env),
): Promise<ConnectedAgent[]> {
  const { items } = await oauth.listUserGrants(userId, { limit: 50 });
  return Promise.all(items.map(async (g) => {
    const client = await oauth.lookupClient(g.clientId).catch(() => null);
    return {
      id: g.id,
      client_name: client?.clientName ?? "AI agent",
      scope: g.scope,
      created_at: g.createdAt ? new Date(g.createdAt * 1000).toISOString() : null,
    };
  }));
}
export async function revokeConnectedAgent(
  env: McpEnv, userId: string, grantId: string,
  oauth: OAuthHelpers = oauthHelpers(env),
): Promise<{ revoked: true; id: string }> {
  await oauth.revokeGrant(grantId, userId);
  return { revoked: true, id: grantId };
}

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

/** Everything the consent card shows. Client-supplied strings
 *  (clientName/clientDomain/redirectHost) are escaped by the
 *  Astro render, never here. */
export interface ConsentView {
  clientName: string;
  clientDomain: string | null;
  redirectHost: string;
  redirectIsLoopback: boolean;
  account: string;
  roleLabel: string;
  communityName: string;
  handle: string;
  readChecked: boolean;
  writeChecked: boolean;
  offlineAccess: boolean;
}

export type AuthorizeOutcome =
  | { kind: "redirect"; response: Response }
  | { kind: "consent"; headers: Headers; view: ConsentView }
  | { kind: "error"; status: number; heading: string; message: string };

const errorOutcome = (
  status: number, heading: string, message: string,
): AuthorizeOutcome => ({ kind: "error", status, heading, message });

const INVALID = () => errorOutcome(400, "This connection request is invalid",
  "Start again from your AI agent — open the connect flow there and "
  + "approve the fresh request it sends you to.");

const EXPIRED = () => errorOutcome(400, "This connection page has expired",
  "It was already used, opened in another browser, or waited too long. "
  + "Start again from your AI agent and approve the fresh request.");

/** Injectable seams for behavior tests; production uses the real
 *  provider helpers, Better Auth viewer, and live caller. */
export interface AuthorizeDeps {
  oauth?: OAuthHelpers;
  viewer?: (request: Request) => Promise<
    { personId?: string; email?: string; name?: string } | null>;
  caller?: (personId: string) => Promise<{
    activeMember: boolean; status: string; role: number;
    community?: { owner_user_id?: string | null } | null;
  } | null>;
}

export async function handleAuthorize(
  request: Request, env: McpEnv, deps: AuthorizeDeps = {},
): Promise<AuthorizeOutcome> {
  const oauth = deps.oauth ?? oauthHelpers(env);
  const url = new URL(request.url);
  const viewer = await (deps.viewer
    ? deps.viewer(request)
    : resolveViewer(request, null)).catch(() => null);
  if (!viewer?.personId) {
    // Sign-in returnTo is length-capped, so the full OAuth query
    // rides a short-lived httpOnly cookie across the login
    // round-trip (GET only; a POST handle cannot ride it).
    const signIn = new URL(`${COMMUNITY_PATH}/sign-in`, url.origin);
    signIn.searchParams.set("returnTo", AUTHORIZE_ROUTE);
    const headers = new Headers({ Location: signIn.toString() });
    if (request.method === "GET" && url.search)
      headers.append("Set-Cookie",
        `${RETURN_COOKIE}=${encodeURIComponent(url.search.slice(1))}; Path=${AUTHORIZE_ROUTE}; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
    return { kind: "redirect",
      response: new Response(null, { status: 302, headers }) };
  }
  const personId = viewer.personId;
  const caller = await (deps.caller
    ? deps.caller(personId)
    : resolveMcpCaller(personId)).catch(() => null);
  if (!caller || !caller.activeMember
    || caller.status === "banned" || caller.status === "left"
    || caller.status === "removed")
    return errorOutcome(403, "Membership not active",
      "Your membership is not active, so an AI agent cannot connect as you.");

  if (request.method === "POST") {
    // Consent decision: handle only, never a re-parse (see header).
    const form = await request.formData().catch(() => null);
    const handle = String(form?.get("handle") ?? "");
    if (!form || !handle) return EXPIRED();
    try {
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(request, handle);
        if (!denied.headers.has("Location"))
          denied.headers.set("Location", denied.redirectTo);
        return { kind: "redirect",
          response: new Response(null,
            { status: 302, headers: denied.headers }) };
      }
      const granted = form.getAll("scope").map(String)
        .filter((s) => (MCP_SCOPES as readonly string[]).includes(s));
      if (!granted.includes("mcp:read") && !granted.includes("mcp:write"))
        return errorOutcome(400, "Choose what the agent may do",
          "Tick at least Read or Write, or start again from your AI "
          + "agent and choose Deny there.");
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
      return { kind: "redirect",
        response: new Response(null,
          { status: 302, headers: approved.headers }) };
    } catch (e) {
      if (e instanceof AuthorizationError) return EXPIRED();
      throw e;
    }
  }

  // GET: restore the query saved across sign-in, then parse once.
  if (!url.searchParams.get("client_id")) {
    const saved = cookieValue(request, RETURN_COOKIE);
    if (saved) {
      const target = new URL(AUTHORIZE_ROUTE, url.origin);
      target.search = saved;
      return { kind: "redirect",
        response: Response.redirect(target.toString(), 302) };
    }
  }
  let authRequest;
  try {
    authRequest = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(authRequest);
    const consent = await oauth.beginConsent(authRequest);
    const requested = new Set(authRequest.scope ?? []);
    const owner = isOwnerPerson(personId, caller.community?.owner_user_id);
    return {
      kind: "consent",
      headers: consent.headers,
      view: {
        clientName: details.clientName || "An AI agent",
        clientDomain: details.clientDomain ?? null,
        redirectHost: details.redirectHost,
        redirectIsLoopback: details.redirectIsLoopback,
        account: viewer.email || viewer.name || "you",
        roleLabel: roleLabel(caller.role, owner),
        communityName: COMMUNITY_NAME,
        handle: consent.handle,
        readChecked: requested.has("mcp:read"),
        writeChecked: requested.has("mcp:write"),
        offlineAccess: requested.has("offline_access"),
      },
    };
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo)
      return { kind: "redirect",
        response: Response.redirect(e.redirectTo, 302) };
    if (e instanceof CimdFetchError)
      return errorOutcome(400, "This app could not be verified",
        "Its identity document could not be fetched. Start again from "
        + "your AI agent; if it keeps failing, the app is misconfigured.");
    if (e instanceof AuthorizationError) return INVALID();
    throw e;
  }
}
