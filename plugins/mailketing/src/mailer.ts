import { MAILKETING_API_URL } from "./constants";

export interface MailketingMessage {
  to?: string | string[];
  fromEmail?: string;
  fromName?: string;
  subject: string;
  html?: string;
  text?: string;
}

export type FetchFunction = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface MailketingSendOptions {
  apiToken: string;
  defaultFromEmail?: string;
  defaultFromName?: string;
  fetchFn?: FetchFunction;
}

export interface MailketingResult {
  messageId?: string;
  success: boolean;
}

export async function sendViaMailketing(
  message: MailketingMessage,
  options: MailketingSendOptions
): Promise<MailketingResult> {
  const token = options.apiToken?.trim();
  if (!token) {
    throw new Error("Mailketing API token is required. Set it in the Mailketing dashboard in the admin.");
  }

  const recipient = Array.isArray(message.to) ? message.to[0]?.trim() : message.to?.trim();
  if (!recipient) {
    throw new Error("Mailketing delivery failed: Recipient email is required.");
  }

  const fromEmail = message.fromEmail?.trim() || options.defaultFromEmail?.trim();
  if (!fromEmail) {
    throw new Error("Mailketing delivery failed: Sender email (from_email) is required.");
  }

  const fromName = message.fromName?.trim() || options.defaultFromName?.trim() || fromEmail;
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

  const messageId = json?.data?.message_id;
  return {
    success: true,
    messageId: typeof messageId === "string" ? messageId : undefined,
  };
}
