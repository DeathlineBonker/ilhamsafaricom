// SSO bridge to the MCP platform (siteConfig.mcpUrl).
//
// The MCP worker's /auth/login sends the browser here. If the visitor is
// signed in to this site (EmDash, e.g. with Google), we mint a one-time
// ticket in the KV namespace the MCP worker reads (MCP_SSO_KV, bound to
// the same namespace as the worker's SESSION_KV) and redirect to its
// /auth/callback, which deletes the ticket and issues the personal MCP
// token. Ticket TTL is 60 seconds and it is single-use by construction
// on the callback side.
//
// Only the "mcp" app is allowlisted. The callback URL is fixed in code,
// never taken from the request, so this route cannot be used as an open
// redirect. Ported in minimal form from the previous site
// (DeathlineBonker/orchestra src/pages/sso/[app].ts), without the old
// entitlements lookup: the MCP worker only reads userId, email and role.
import type { APIRoute } from "astro";
import { siteConfig } from "../../../site.config";
import { COMMUNITY_PATH } from "../../../plugins/community/src/constants";
import { canRoleNumber } from "../../../plugins/community/src/capability";

export const prerender = false;

// Cookie that remembers an in-flight MCP login across the Google sign-in
// round trip. src/middleware.ts consumes it on the post-login landing
// pages and sends the browser back here. Keep the name in sync there.
const MCP_SSO_RETURN_COOKIE = "mcp_sso_return";

// Empty mcpUrl in site.config = SSO disabled, 404 clean (below).
const MCP_CALLBACK_URL = siteConfig.mcpUrl
  ? `${siteConfig.mcpUrl.replace(/\/$/, "")}/auth/callback`
  : "";
const TICKET_TTL_SECONDS = 60;
const RETURN_COOKIE_MAX_AGE_SECONDS = 10 * 60;

interface SsoKv {
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

interface SsoUser {
  id?: string;
  email?: string;
  name?: string;
  role?: number;
  disabled?: boolean;
}

function redirectWithReturnCookie(request: Request): Response {
  const secure = new URL(request.url).protocol === "https:";
  const headers = new Headers({
    Location: `${COMMUNITY_PATH}/sign-in`,
    "Set-Cookie": [
      `${MCP_SSO_RETURN_COOKIE}=1`,
      "Path=/",
      `Max-Age=${RETURN_COOKIE_MAX_AGE_SECONDS}`,
      "HttpOnly",
      "SameSite=Lax",
      ...(secure ? ["Secure"] : []),
    ].join("; "),
  });
  return new Response(null, { status: 302, headers });
}

export const GET: APIRoute = async ({ params, locals, request, redirect }) => {
  if (params.app !== "mcp" || !MCP_CALLBACK_URL) {
    return new Response("Unknown SSO application", { status: 404 });
  }

  const user = locals.user as SsoUser | undefined;
  if (!user?.id || user.disabled) {
    return redirectWithReturnCookie(request);
  }

  const { env } = (await import("virtual:emdash/env")) as {
    env: Record<string, unknown>;
  };
  const kv = env.MCP_SSO_KV as SsoKv | undefined;
  if (!kv) {
    console.error("[SSO Bridge] MCP_SSO_KV binding unavailable");
    return new Response("SSO session store unavailable", { status: 503 });
  }

  const ticket = crypto.randomUUID().replace(/-/g, "");
  const payload = JSON.stringify({
    ticket,
    userId: user.id,
    email: user.email ?? "",
    // Owner/admin set (member.exportPii row = old Admin-50 parity); the
    // MCP worker maps "admin" to its admin role, else subscriber.
    role: canRoleNumber(user.role, "member.exportPii") ? "admin" : "subscriber",
    name: user.name || (user.email ? user.email.split("@")[0] : "Member"),
    appId: "mcp",
    issuedAt: new Date().toISOString(),
  });

  try {
    await kv.put(`sso_ticket:${ticket}`, payload, {
      expirationTtl: TICKET_TTL_SECONDS,
    });
  } catch (error) {
    console.error("[SSO Bridge] Failed to store ticket:", error);
    return new Response("Internal SSO error", { status: 500 });
  }

  return redirect(`${MCP_CALLBACK_URL}?ticket=${ticket}`, 302);
};
