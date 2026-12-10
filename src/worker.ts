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
 * default fetch/scheduled behaviour, and adds the Cloudflare Email Routing
 * handler: incoming mail is ingested into the Email Inbox plugin's D1/R2
 * storage. Only the email() handler is custom here.
 */
export default class extends EmDashWorker {
	async email(message: IncomingEmailMessage) {
		await ingestEmail(message, this.env);
	}
}
