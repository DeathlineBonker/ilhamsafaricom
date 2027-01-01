import {
	EmDashWorker,
	EmDashRoom,
	EmDashRoomSite,
	PluginBridge,
} from "@emdash-cms/cloudflare/worker";
import { ingestEmail, type IncomingEmailMessage } from "./lib/email-inbox-store";
import {
	legacyCommunityRedirect, manifestForHostname, siteConfig,
} from "../site.config";

export { EmDashRoom, EmDashRoomSite, PluginBridge };

/**
 * Personal website Worker entrypoint. Extends the EmDash Worker
 * and adds: email() (Cloudflare Email Routing into the Email
 * Inbox plugin) and fetch() (legacy community door 301 to
 * sdq.nulis.in, manifest/favicon, www -> apex 301; every other
 * route is the untouched EmDash/Astro fetch). Community,
 * member-auth, payment and MCP routes do not exist in this repo
 * (Fase 4 repo split) and honestly 404.
 */
export default class extends EmDashWorker {
	override async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const legacy = legacyCommunityRedirect(url);
		if (legacy) return Response.redirect(legacy, 301);
		if (url.pathname === "/community" || url.pathname.startsWith("/community/")
			|| url.pathname.startsWith("/api/community/")
			|| url.pathname.startsWith("/api/auth/")
			|| url.pathname.startsWith("/pay/")
			|| url.pathname.startsWith("/oauth/")
			|| url.pathname.startsWith("/sso/")
			|| url.pathname.startsWith("/.well-known/oauth"))
			return new Response("Not found", { status: 404 });
		if (url.pathname === "/manifest.webmanifest"
			|| url.pathname === "/manifest-community.webmanifest")
			return new Response(manifestForHostname(), {
				headers: { "content-type": "application/manifest+json",
					"cache-control": "private, no-store" },
			});
		if (url.pathname === "/favicon.ico")
			return Response.redirect(
				new URL(siteConfig.manifest.websiteFavicon, url).toString(), 302);
		if (url.hostname.startsWith("www.")) {
			url.hostname = url.hostname.slice(4);
			return Response.redirect(url.toString(), 301);
		}
		return super.fetch(request);
	}

	async email(message: IncomingEmailMessage) {
		await ingestEmail(message, this.env);
	}
}
