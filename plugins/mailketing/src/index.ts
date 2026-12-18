import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_KEYS, SETTINGS_SCHEMA } from "./constants";
import { sendViaMailketing, takeLastDeliveryMessageId } from "./mailer";

export { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_SCHEMA, TEST_EMAIL_API_PATH } from "./constants";
// Consume-once provider messageId for callers that just sent through the
// pipeline (EmDash discards the email:deliver hook return value). See
// mailer.ts. sendViaMailketing itself is NOT exported: no direct door.
export { takeLastDeliveryMessageId } from "./mailer";
export type { MailketingMessage, MailketingResult } from "./mailer";

export const mailketingDescriptor = {
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  format: "native" as const,
  entrypoint: new URL("./plugin.ts", import.meta.url).pathname,
  // Settings schema for the auto-generated admin settings form and the
  // built-in plugin settings API (/_emdash/api/admin/plugins/mailketing/settings).
  settingsSchema: SETTINGS_SCHEMA,
  // React admin page, loaded only inside the EmDash admin.
  adminEntry: new URL("./admin.tsx", import.meta.url).pathname,
  adminPages: [...ADMIN_PAGES],
};

/** Email is not configured (no provider selected, or Mailketing
 *  credentials missing). Callers map this to a visible 503/400, never
 *  to a silent success. */
export class SiteEmailNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SiteEmailNotConfiguredError";
  }
}

export interface SiteEmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
}

export interface SiteEmailResult {
  /** "pipeline" = EmDash email:deliver hook; "direct" = declared
   *  anonymous-route fallback below. */
  via: "pipeline" | "direct";
  messageId?: string;
}

interface EmailPipelineLike {
  send: (message: SiteEmailMessage, source: string) => Promise<void>;
  isAvailable?: () => boolean;
}

let warnedDirectDoor = false;

/**
 * THE one site-side email door (host routes in src/). Preferred path
 * is always the EmDash pipeline (locals.emdash.email -> exclusive
 * email:deliver provider), so success proves the door the outboxes
 * use and an unselected provider fails visibly. Declared exception:
 * EmDash middleware gives anonymous requests partial locals with NO
 * pipeline (verified emdash@1.7.1), and magic link + contact cannot
 * wait for an outbox drain — those send via the mailer with the same
 * plugin settings, logged once per isolate. Still one door, owned by
 * the transport plugin. requirePipeline (test email) refuses the
 * fallback so its success proves the pipeline.
 */
export async function sendSiteEmail(
  locals: unknown,
  message: SiteEmailMessage,
  source: string,
  options: { requirePipeline?: boolean } = {},
): Promise<SiteEmailResult> {
  const pipeline = (locals as { emdash?: { email?: EmailPipelineLike | null } } | null | undefined)
    ?.emdash?.email;
  if (pipeline && typeof pipeline.send === "function") {
    if (typeof pipeline.isAvailable === "function" && !pipeline.isAvailable()) {
      throw new SiteEmailNotConfiguredError(
        "No email provider is selected. Select Mailketing in Settings > Email.",
      );
    }
    await pipeline.send(message, source);
    return { via: "pipeline", messageId: takeLastDeliveryMessageId(message.to, message.subject) };
  }
  if (options.requirePipeline) {
    throw new SiteEmailNotConfiguredError(
      "Email pipeline is unavailable on this request, so the test cannot prove delivery. Sign in as admin and retry.",
    );
  }
  if (!warnedDirectDoor) {
    warnedDirectDoor = true;
    console.warn(
      "[mailketing] email pipeline absent from locals (anonymous host route); using the declared direct site door",
    );
  }
  const { getPluginSetting } = await import("emdash");
  const [apiToken, fromEmail, fromName] = await Promise.all([
    getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.apiToken),
    getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromEmail),
    getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromName),
  ]);
  if (typeof apiToken !== "string" || !apiToken.trim() || typeof fromEmail !== "string" || !fromEmail.trim()) {
    throw new SiteEmailNotConfiguredError(
      "Mailketing is not configured. Set the API token and from email in the Mailketing dashboard in the admin.",
    );
  }
  const result = await sendViaMailketing(message, {
    apiToken,
    defaultFromEmail: fromEmail,
    defaultFromName: typeof fromName === "string" && fromName.trim() ? fromName : "Ilham Safari",
  });
  return { via: "direct", messageId: result.messageId };
}
