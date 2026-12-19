import { MAILKETING_API_URL } from "./constants";

// The Mailketing transport, owned by this plugin only. Nobody else
// imports sendViaMailketing: senders use the EmDash pipeline
// (ctx.email / locals.emdash.email -> email:deliver hook) or the one
// declared site door sendSiteEmail() in ./index.ts.

export interface MailketingMessage {
  to?: string | string[];
  fromEmail?: string;
  fromName?: string;
  subject: string;
  html?: string;
  // Plain-text fallback. The Mailketing payload has ONE content
  // field: html wins when present, text is sent only for text-only
  // mail (magic link, contact). No replyTo: the API has no such
  // field, so the type does not pretend otherwise.
  text?: string;
}

export type FetchFunction = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface MailketingSendOptions {
  apiToken: string;
  defaultFromEmail?: string;
  defaultFromName?: string;
  fetchFn?: FetchFunction;
  /** Abort the API call after this long. Must stay below the
   *  email:deliver hook timeout (15s in plugin.ts) so a hung API fails
   *  as a send error the caller can retry, not as a hook timeout race
   *  that can duplicate the delivery. */
  timeoutMs?: number;
}

export interface MailketingResult {
  messageId?: string;
  success: boolean;
}

export const MAILKETING_FETCH_TIMEOUT_MS = 10_000;

// EmDash's EmailPipeline discards the email:deliver hook's return value
// (send() resolves void), so the provider messageId cannot travel back
// to ctx.email.send callers through the pipeline. This plugin is native
// (same isolate), so the mailer records the last delivery here and the
// caller that just sent — outbox drains send sequentially — consumes it
// once, matched on recipient+subject so a concurrent unrelated send
// cannot be misattributed. Declared seam, not a second transport.
let lastDelivery: { messageId: string; to: string; subject: string; at: number } | null = null;

export function takeLastDeliveryMessageId(to: string, subject: string): string | undefined {
  const hit = lastDelivery;
  if (!hit || hit.to !== to || hit.subject !== subject) return undefined;
  if (Date.now() - hit.at > 60_000) return undefined;
  lastDelivery = null;
  return hit.messageId;
}

function extractMessageId(json: any): string | undefined {
  const candidates = [
    json?.data?.message_id,
    json?.data?.messageId,
    json?.data?.id,
    json?.message_id,
    json?.messageId,
    json?.id,
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

export async function sendViaMailketing(
  message: MailketingMessage,
  options: MailketingSendOptions
): Promise<MailketingResult> {
  const token = options.apiToken?.trim();
  if (!token) {
    throw new Error("Mailketing API token is required. Set it in the Mailketing dashboard in the admin.");
  }

  const recipients = (Array.isArray(message.to) ? message.to : [message.to])
    .map((value) => value?.trim())
    .filter((value): value is string => !!value);
  if (recipients.length === 0) {
    throw new Error("Mailketing delivery failed: Recipient email is required.");
  }
  if (recipients.length > 1) {
    // One recipient per API call; silently dropping the rest would lose
    // mail. Callers queue one outbox row per recipient.
    throw new Error("Mailketing delivery failed: one recipient per send; queue one message per recipient.");
  }
  const recipient = recipients[0];

  const fromEmail = message.fromEmail?.trim() || options.defaultFromEmail?.trim();
  if (!fromEmail) {
    throw new Error("Mailketing delivery failed: Sender email (from_email) is required.");
  }

  const fromName = message.fromName?.trim() || options.defaultFromName?.trim() || fromEmail;
  // One content field in the payload: html when present, else text.
  const content = message.html || message.text || "";
  const fetcher: FetchFunction = options.fetchFn ?? fetch;

  const payload = {
    from_name: fromName,
    from_email: fromEmail,
    recipient,
    subject: message.subject || "(No Subject)",
    content,
  };

  const response = await fetcher(MAILKETING_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(options.timeoutMs ?? MAILKETING_FETCH_TIMEOUT_MS),
  });

  let json: any = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }

  if (!response.ok || json?.success === false) {
    const errorDetail =
      (typeof json?.message === "string" && json.message) ||
      (json?.errors && JSON.stringify(json.errors)) ||
      `HTTP ${response.status} ${response.statusText}`;
    throw new Error(`Mailketing delivery failed: ${errorDetail}`);
  }

  const messageId = extractMessageId(json);
  if (messageId) {
    lastDelivery = { messageId, to: recipient, subject: payload.subject, at: Date.now() };
  }
  return { success: true, messageId };
}
