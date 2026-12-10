// Production MIME parsing uses postal-mime: it handles nested multipart, RFC encoded words,
// RFC 2231 filenames and non-UTF charsets with parser limits for untrusted input.
import PostalMime from "postal-mime";
import { createSnippet, sanitizeHtml, type ParsedEmailAttachment, type ParsedEmailResult } from "./rules";

const MAX_PARTS = 300;
const MAX_ATTACHMENT_COUNT = 50;
const MAX_HEADERS_BYTES = 256 * 1024;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_AGGREGATE_ATTACHMENT_BYTES = 9 * 1024 * 1024;

export async function parseIncomingEmail(raw: Uint8Array): Promise<ParsedEmailResult> {
  const parsed = await PostalMime.parse(raw, {
    attachmentEncoding: "arraybuffer",
    maxNestingDepth: 20,
    maxHeadersSize: MAX_HEADERS_BYTES,
    maxPartCount: MAX_PARTS,
    maxRfc822NestingDepth: 3,
    maxForwardedAddresses: 200,
  });
  const headers: Record<string, string> = {};
  for (const header of parsed.headers ?? []) {
    const key = String(header.key ?? "").toLowerCase();
    if (key && headers[key] === undefined) headers[key] = String(header.value ?? "").slice(0, 8000);
  }
  const addressText = (addresses: typeof parsed.to) => (addresses ?? []).flatMap((address) => address.group ? address.group.map((member) => member.address) : address.address ? [address.address] : []).join(", ");
  const from = parsed.from?.address ?? "";
  const to = addressText(parsed.to);
  const parsedAttachments = Array.isArray(parsed.attachments) ? parsed.attachments : [];
  if (parsedAttachments.length > MAX_ATTACHMENT_COUNT) throw new Error("Email contains too many attachments (maximum 50)");
  let aggregateBytes = 0;
  const attachments: ParsedEmailAttachment[] = parsedAttachments.map((attachment: any, index: number) => {
    const content = attachment.content;
    const data = content instanceof Uint8Array ? content : content instanceof ArrayBuffer ? new Uint8Array(content) : new TextEncoder().encode(content);
    if (data.byteLength > MAX_ATTACHMENT_BYTES) throw new Error("An email attachment exceeds the 8 MiB per-file limit");
    aggregateBytes += data.byteLength;
    if (aggregateBytes > MAX_AGGREGATE_ATTACHMENT_BYTES) throw new Error("Email attachments exceed the 9 MiB total limit");
    return {
      id: `parsed-${index}`,
      filename: String(attachment.filename || `attachment-${index + 1}`).slice(0, 255),
      contentType: String(attachment.mimeType || "application/octet-stream").split(";")[0].toLowerCase(),
      sizeBytes: data.byteLength,
      data,
    };
  });
  const textBody = String(parsed.text ?? "").slice(0, 2_000_000);
  const htmlBody = sanitizeHtml(String(parsed.html ?? "").slice(0, 2_000_000));
  const messageId = String(parsed.messageId ?? headers["message-id"] ?? "").trim();
  return {
    messageId,
    from,
    fromName: parsed.from?.name ?? "",
    to,
    replyTo: addressText(parsed.replyTo),
    subject: String(parsed.subject ?? "(No subject)").slice(0, 2000),
    date: String(parsed.date ?? ""),
    snippet: createSnippet(textBody || htmlBody),
    textBody,
    htmlBody,
    headers,
    attachments,
  };
}
