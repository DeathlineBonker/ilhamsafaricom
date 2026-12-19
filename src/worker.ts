import {
	EmDashWorker,
	EmDashRoom,
	EmDashRoomSite,
	PluginBridge,
} from "@emdash-cms/cloudflare/worker";
import { ingestEmail, type IncomingEmailMessage } from "./lib/email-inbox-store";

export { EmDashRoom, EmDashRoomSite, PluginBridge };

/**
 * Site Worker entrypoint. Extends the EmDash Worker so the site keeps the
 * default scheduled behaviour, and adds two custom handlers: email()
 * (Cloudflare Email Routing: incoming mail is ingested into the Email
 * Inbox plugin's D1/R2 storage) and fetch() (www -> apex 301, below).
 */
export default class extends EmDashWorker {
	// One canonical hostname: www.* 301-redirects to the apex, path and
	// query intact, before EmDash/Astro can serve anything on the wrong
	// host. Generic (no domain name) so a copy works for any client
	// domain. Every other hostname keeps the default behaviour exactly.
	override fetch(request: Request): Response | Promise<Response> {
		const url = new URL(request.url);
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
