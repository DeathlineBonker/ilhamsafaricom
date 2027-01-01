import { siteConfig } from "../../../site.config";
import { PLUGIN_ID, SETTINGS_KEYS } from "./constants";
import { sanitizeSubject, sendViaMailketing, takeLastDeliveryMessageId } from "./mailer";

// Runtime-safe site door: NEVER import ./index at runtime — the
// descriptor there evaluates new URL(..., import.meta.url), which is
// a file URL only at build time; in the bundled Worker it throws
// Invalid URL and every route 404s (PR #246 regression).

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
  /** Explicit sender; wins over the category mapping below. The
   *  EmDash pipeline passes the message object through to the
   *  email:deliver hook, where the mailer honors fromEmail. */
  fromEmail?: string;
  /** Outbox category (transactional/recap/announcements);
   *  picks the sender when fromEmail is absent. */
  category?: string;
}

/** Sender door: an explicit fromEmail on the message wins;
 *  otherwise the saved plugin sender / site.config default
 *  applies. (Community category senders live in nulis-in.) */
export function senderForCategory(
  _category?: string | null,
): string | undefined {
  return undefined;
}

/** Consume-once provider messageId seam for pipeline senders,
 *  re-exported through this declared runtime-safe door. Callers
 *  must not import ./index (build-time descriptor; importing it at
 *  runtime 404s every route, PR #246) or ./mailer directly. */
export { takeLastDeliveryMessageId };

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
  // Sanitize once at this door so the subject the pipeline delivers
  // is byte-identical to the one takeLastDeliveryMessageId matches
  // on; the mailer sanitizes again as the final gate (idempotent).
  const chosenFromEmail = message.fromEmail?.trim()
    || senderForCategory(message.category);
  const cleanMessage: SiteEmailMessage = {
    ...message, subject: sanitizeSubject(message.subject),
    ...(chosenFromEmail ? { fromEmail: chosenFromEmail } : {}),
  };
  const pipeline = (locals as { emdash?: { email?: EmailPipelineLike | null } } | null | undefined)
    ?.emdash?.email;
  if (pipeline && typeof pipeline.send === "function") {
    if (typeof pipeline.isAvailable === "function" && !pipeline.isAvailable()) {
      throw new SiteEmailNotConfiguredError(
        "No email provider is selected. Select Mailketing in Settings > Email.",
      );
    }
    await pipeline.send(cleanMessage, source);
    return { via: "pipeline", messageId: takeLastDeliveryMessageId(cleanMessage.to, cleanMessage.subject) };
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
  if (typeof apiToken !== "string" || !apiToken.trim()) {
    throw new SiteEmailNotConfiguredError(
      "Mailketing is not configured. Set the API token in the Mailketing dashboard in the admin.",
    );
  }
  // Sender default from config: an empty saved from-email
  // never blocks sending while site.config names the sender.
  const savedFromEmail = typeof fromEmail === "string" && fromEmail.trim()
    ? fromEmail : siteConfig.mailFromEmail;
  const result = await sendViaMailketing(cleanMessage, {
    apiToken,
    defaultFromEmail: cleanMessage.fromEmail ?? savedFromEmail,
    defaultFromName: (typeof fromName === "string" && fromName.trim() ? fromName : siteConfig.mailFromName),
  });
  return { via: "direct", messageId: result.messageId };
}
