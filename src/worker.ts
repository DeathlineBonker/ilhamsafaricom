import {
	EmDashWorker,
	EmDashRoom,
	EmDashRoomSite,
	PluginBridge,
} from "@emdash-cms/cloudflare/worker";
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { ingestEmail, type IncomingEmailMessage } from "./lib/email-inbox-store";
import {
	isOAuthProviderRoute, normalizeClientRegistration,
	normalizeTokenRequest,
	oauthProviderOptions, type McpEnv,
} from "../plugins/community/src/mcp/authorize";
import {
	communityHostRoute, faviconPathForHostname, isCommunityHostname,
	legacyCommunityRedirect, manifestForHostname, shortenCommunityHrefs,
	shortenCommunityLocation,
} from "../plugins/community/src/constants";

export { EmDashRoom, EmDashRoomSite, PluginBridge };

/**
 * Site Worker entrypoint. Extends the EmDash Worker so the site keeps the
 * default scheduled behaviour, and adds: email() (Cloudflare Email
 * Routing into the Email Inbox plugin) and fetch() (www -> apex 301,
 * then the Cloudflare Workers OAuth Provider ONLY for its own
 * routes (community MCP + token/register/discovery, owned by
 * authorize.ts); every other route — homepage, /oauth/authorize
 * rendered by Astro on the community frontend system — is the
 * untouched EmDash/Astro fetch, exactly as production. Wrapping
 * every site route through the provider 404ed the staging
 * homepage (2026-12-26).)
 */
export default class extends EmDashWorker {
	override async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		// Fase 2C-2: deployment pribadi tidak melayani komunitas.
		// Route komunitas/member/payment/MCP jujur 404 di rumah
		// pribadi; permukaan EmDash/website lewat seperti biasa.
		// Legacy door (Fase 2B/2C-3): the old website address of the
		// community 301s to the production community hostname,
		// short path + query (referral ref) intact. Website
		// staging host is never claimed.
		const legacy = legacyCommunityRedirect(url);
		if (legacy) return Response.redirect(legacy, 301);
		const deployment = (this.env as { DEPLOYMENT?: string }).DEPLOYMENT;
		if (deployment === "personal" && (
			url.pathname === "/community" || url.pathname.startsWith("/community/")
			|| url.pathname.startsWith("/api/community/")
			|| url.pathname.startsWith("/api/auth/")
			|| url.pathname.startsWith("/pay/")
			|| url.pathname.startsWith("/oauth/")
			|| url.pathname.startsWith("/.well-known/oauth")
		)) return new Response("Not found", { status: 404 });
		// Manifest/favicon per hostname, one door in constants.
		if (url.pathname === "/manifest.webmanifest"
			|| url.pathname === "/manifest-community.webmanifest")
			return new Response(manifestForHostname(url.hostname), {
				headers: { "content-type": "application/manifest+json",
					"cache-control": "private, no-store" },
			});
		if (url.pathname === "/favicon.ico")
			return Response.redirect(
				new URL(faviconPathForHostname(url.hostname), url).toString(), 302);
		// Community hostname door (Fase 1): community hostnames'
		// short paths rewrite internally to the community routes;
		// the long community prefix redirects to the short path
		// with the query intact (production 301, staging 302).
		// Other hostnames are untouched.
		const hostRoute = communityHostRoute(url);
		if (hostRoute?.kind === "redirect")
			return Response.redirect(
				new URL(hostRoute.location, url).toString(), hostRoute.status);
		if (hostRoute?.kind === "rewrite") {
			url.pathname = hostRoute.pathname;
			request = new Request(url.toString(), request);
		}
		if (url.hostname.startsWith("www.")) {
			url.hostname = url.hostname.slice(4);
			return Response.redirect(url.toString(), 301);
		}
		if (!isOAuthProviderRoute(url.pathname)) {
			if (!isCommunityHostname(url.hostname))
				return super.fetch(request);
			const response = await super.fetch(request);
			// Pola C: community hostname redirects carry the short
			// path in Location too (guest /manage -> one hop to
			// /sign-in?returnTo=%2Fmanage, never the long prefix).
			const location = response.headers.get("location");
			if (location) {
				const short = shortenCommunityLocation(location, request.url);
				if (short !== location) {
					const headers = new Headers(response.headers);
					headers.set("location", short);
					return new Response(response.body, {
						status: response.status,
						statusText: response.statusText, headers,
					});
				}
			}
			// Fase 1C: community hostname HTML carries short hrefs.
			if (isCommunityHostname(url.hostname)
				&& response.headers.get("content-type")?.includes("text/html")) {
				const html = shortenCommunityHrefs(await response.text());
				const headers = new Headers(response.headers);
				headers.delete("content-length");
				return new Response(html, {
					status: response.status, statusText: response.statusText, headers,
				});
			}
			return response;
		}
		if (url.pathname === "/oauth/register"
			&& request.method === "POST")
			request = await normalizeClientRegistration(request);
		if (url.pathname === "/oauth/token"
			&& request.method === "POST")
			request = await normalizeTokenRequest(request);
		const env = this.env as unknown as McpEnv;
		const provider = new OAuthProvider<McpEnv>(
			oauthProviderOptions(env, (req) =>
				Promise.resolve(super.fetch(req))),
		);
		return provider.fetch(request, env, this.ctx);
	}

	async email(message: IncomingEmailMessage) {
		await ingestEmail(message, this.env);
	}
}
