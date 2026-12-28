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
  /** Outbox category (transactional/daily_summary/announcements);
   *  picks the sender when fromEmail is absent. */
  category?: string;
}

/** Pola C sender door: broadcast (announcements) sends from the
 *  broadcast address so its reputation never drags mandatory mail;
 *  mandatory/summary send from the team address. Both live in
 *  site.config (one owner). No category = no opinion: the saved
 *  plugin sender / config default applies. */
export function senderForCategory(
  category?: string | null,
): string | undefined {
  if (category === "announcements")
    return siteConfig.community.broadcastEmail;
  if (category === "transactional" || category === "daily_summary")
    return siteConfig.community.supportEmail;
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
  // Sender default from config (Pola C): an empty saved from-email
  // never blocks sending while site.config names the sender.
  const savedFromEmail = typeof fromEmail === "string" && fromEmail.trim()
    ? fromEmail : siteConfig.mailFromEmail;
  // One sender identity (acceptance 13): the community brand name
  // members recognize wins when it can be read; the saved plugin
  // from-name and the site.config default are fallbacks only. The
  // from email stays the configured sender on the site domain.
  // Dynamic import: community email pulls the store graph, and this
  // door must stay importable from anonymous host routes.
  const brandName = await import("../../community/src/email")
    .then((m) => m.communityBrandName())
    .catch(() => "");
  const result = await sendViaMailketing(cleanMessage, {
    apiToken,
    defaultFromEmail: cleanMessage.fromEmail ?? savedFromEmail,
    defaultFromName: brandName.trim()
      || (typeof fromName === "string" && fromName.trim() ? fromName : siteConfig.mailFromName),
  });
  return { via: "direct", messageId: result.messageId };
}
