import {
	EmDashWorker,
	EmDashRoom,
	EmDashRoomSite,
	PluginBridge,
} from "@emdash-cms/cloudflare/worker";
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { ingestEmail, type IncomingEmailMessage } from "./lib/email-inbox-store";
import {
	oauthProviderOptions, type McpEnv,
} from "../plugins/community/src/mcp/authorize";

export { EmDashRoom, EmDashRoomSite, PluginBridge };

/**
 * Site Worker entrypoint. Extends the EmDash Worker so the site keeps the
 * default scheduled behaviour, and adds: email() (Cloudflare Email
 * Routing into the Email Inbox plugin) and fetch() (www -> apex 301,
 * then the Cloudflare Workers OAuth Provider for the community MCP
 * route + token/register endpoints; every other route — including
 * /oauth/authorize, rendered by Astro on the community frontend
 * system — is the untouched EmDash/Astro fetch as the provider's
 * defaultHandler).
 */
export default class extends EmDashWorker {
	override fetch(request: Request): Response | Promise<Response> {
		const url = new URL(request.url);
		if (url.hostname.startsWith("www.")) {
			url.hostname = url.hostname.slice(4);
			return Response.redirect(url.toString(), 301);
		}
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
