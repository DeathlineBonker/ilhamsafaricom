// Pure business logic, MIME parsing, and validation schemas for the Email Inbox plugin.
// Pure TypeScript: no I/O, no Cloudflare bindings, no external dependencies.
// Testable with `bun test plugins/email-inbox/tests`.
import { z } from "astro/zod";
import cleanHtml from "sanitize-html";

// ---------- Types & Records ----------

export interface EmailMessageRecord {
  id: string;
  message_id: string;
  recipient: string;
  recipient_domain: string;
  recipient_alias: string;
  sender: string;
  sender_name: string;
  reply_to?: string;
  subject: string;
  snippet: string;
  text_body: string;
  html_body: string;
  headers_json: string;
  raw_size: number;
  is_unread: number; // 0 or 1
  is_starred: number; // 0 or 1
  is_archived: number; // 0 or 1
  received_at: string; // ISO 8601 UTC
  created_at: number; // Unix epoch ms
  attachment_count?: number;
}

export interface EmailAttachmentRecord {
  id: string;
  message_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  r2_key: string;
  created_at: number;
}

export interface ParsedEmailAttachment {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  data: Uint8Array;
}

export interface ParsedEmailResult {
  messageId: string;
  from: string;
  fromName: string;
  to: string;
  replyTo?: string;
  subject: string;
  date: string;
  snippet: string;
  textBody: string;
  htmlBody: string;
  headers: Record<string, string>;
  attachments: ParsedEmailAttachment[];
}

export interface InboxFilter {
  recipient?: string;
  domain?: string;
  search?: string;
  unread_only?: boolean;
  starred_only?: boolean;
  archived?: boolean;
  limit?: number;
  offset?: number;
}

export interface InboxStats {
  total: number;
  unread: number;
  starred: number;
  archived: number;
  by_alias: Array<{
    alias: string;
    total: number;
    unread: number;
    last_received_at: string;
  }>;
}

// ---------- Validation Schemas ----------

export const listInputSchema = z.object({
  recipient: z.string().max(320).optional(),
  domain: z.string().max(253).optional(),
  search: z.string().max(500).optional(),
  unread_only: z.boolean().optional(),
  starred_only: z.boolean().optional(),
  archived: z.boolean().optional(),
  limit: z.number().min(1).max(100).optional().default(20),
  offset: z.number().min(0).optional().default(0),
});

export const getInputSchema = z.object({
  id: z.string().min(1).max(200),
  mark_as_read: z.boolean().optional().default(true),
});

export const markInputSchema = z.object({
  id: z.string().max(200).optional(),
  ids: z.array(z.string().max(200)).max(100).optional(),
  is_unread: z.boolean().optional(),
  is_starred: z.boolean().optional(),
  is_archived: z.boolean().optional(),
});

export const statsInputSchema = z.object({
  domain: z.string().optional(),
});

export const attachmentInputSchema = z.object({
  id: z.string().min(1).max(200),
});

export const deleteInputSchema = z.object({
  id: z.string().max(200).optional(),
  ids: z.array(z.string().max(200)).max(100).optional(),
}).refine((data) => Boolean(data.id || (data.ids && data.ids.length > 0)), {
  message: "Either id or ids must be provided",
});

// ---------- Address & Alias Extraction ----------

/**
 * Extracts alias and domain from an email address or header.
 * E.g., "Ilham Safari <ham01@ilhamsafari.com>" -> alias "ham01", domain "ilhamsafari.com", clean "ham01@ilhamsafari.com".
 */
export function extractAliasAndDomain(address: string): {
  alias: string;
  domain: string;
  cleanAddress: string;
  displayName: string;
} {
  if (!address) {
    return { alias: "", domain: "", cleanAddress: "", displayName: "" };
  }

  let displayName = "";
  let emailPart = address.trim();

  const angleMatch = address.match(/^(.*?)\s*<([^>]+)>/);
  if (angleMatch) {
    displayName = decodeHeaderWords(angleMatch[1].replace(/^["']|["']$/g, "").trim());
    emailPart = angleMatch[2].trim();
  }

  const clean = emailPart.toLowerCase();
  const atIdx = clean.indexOf("@");

  if (atIdx === -1) {
    return { alias: clean, domain: "", cleanAddress: clean, displayName };
  }

  const alias = clean.slice(0, atIdx).trim();
  const domain = clean.slice(atIdx + 1).trim();

  return { alias, domain, cleanAddress: `${alias}@${domain}`, displayName };
}

// ---------- RFC 2047 & MIME Decoding ----------

/**
 * Decodes RFC 2047 encoded words in email headers (e.g. `=?UTF-8?B?...?=` or `=?ISO-8859-1?Q?...?=`).
 */
export function decodeHeaderWords(str: string): string {
  if (!str || !str.includes("=?")) return str;

  // RFC 2047 allows multiple encoded words separated by whitespace
  return str.replace(/=\?([^?]+)\?([BQbq])\?([^?]*)\?=/gi, (_match: string, charset: string, encoding: string, text: string) => {
    try {
      const enc = encoding.toUpperCase();
      if (enc === "B") {
        const binary = atob(text);
        const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
        return new TextDecoder(charset.toLowerCase() || "utf-8").decode(bytes);
      } else if (enc === "Q") {
        const decodedStr = text
          .replace(/_/g, " ")
          .replace(/=([0-9A-Fa-f]{2})/g, (_match: string, hex: string) => String.fromCharCode(parseInt(hex, 16)));
        const bytes = Uint8Array.from(decodedStr, (c: string) => c.charCodeAt(0));
        return new TextDecoder(charset.toLowerCase() || "utf-8").decode(bytes);
      }
    } catch {
      return text;
    }
    return text;
  });
}

/**
 * Decodes Quoted-Printable encoded body text.
 */
export function decodeQuotedPrintable(input: string, charset = "utf-8"): string {
  const normalized = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < normalized.length; i++) {
    if (
      normalized[i] === "=" &&
      i + 2 < normalized.length &&
      /[0-9A-Fa-f]{2}/.test(normalized.slice(i + 1, i + 3))
    ) {
      bytes.push(parseInt(normalized.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(normalized.charCodeAt(i));
    }
  }
  try {
    return new TextDecoder(charset).decode(new Uint8Array(bytes));
  } catch {
    return String.fromCharCode(...bytes);
  }
}

/**
 * Decodes Base64 string to raw Uint8Array bytes.
 */
export function decodeBase64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/[\r\n\s]/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Decodes Base64 string to text with charset fallback.
 */
export function decodeBase64Text(input: string, charset = "utf-8"): string {
  const bytes = decodeBase64ToBytes(input);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

// ---------- Snippet & Sanitization ----------

/**
 * Creates a clean single-line snippet from text or HTML body.
 */
export function createSnippet(text: string, maxLength = 200): string {
  if (!text) return "";
  let clean = text.replace(/<style[\s\S]*?<\/style>/gi, " ");
  clean = clean.replace(/<script[\s\S]*?<\/script>/gi, " ");
  clean = clean.replace(/<[^>]+>/g, " ");
  clean = clean.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, "\"");
  clean = clean.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (clean.length <= maxLength) return clean;
  return clean.slice(0, maxLength).trim() + "…";
}

/**
 * Neutralizes scripts, iframes, and javascript: links for safe HTML display.
 */
export function sanitizeHtml(html: string): string {
  if (!html) return "";
  // Retain sender media queries. Only the isolated reader may render this HTML:
  // its CSP blocks remote CSS, forms, frames and all sender-provided scripts.
  return cleanHtml(html, {
    allowedTags: [...cleanHtml.defaults.allowedTags, "img", "style", "font", "center"],
    allowVulnerableTags: true, // style is deliberate; script is never allowed.
    allowedAttributes: {
      "*": ["class", "id", "style", "width", "height", "align", "valign", "bgcolor", "role", "dir", "lang"],
      a: ["href", "name", "target", "rel", "title"],
      img: ["src", "alt", "title", "width", "height"],
      table: ["cellpadding", "cellspacing", "border"],
      td: ["colspan", "rowspan"], th: ["colspan", "rowspan"],
      font: ["color", "face", "size"],
      style: ["type", "media"],
    },
    allowedSchemes: ["https", "http", "mailto", "tel", "cid"],
    allowProtocolRelative: false,
    parseStyleAttributes: false,
    transformTags: { a: cleanHtml.simpleTransform("a", { target: "_blank", rel: "noopener noreferrer" }) },
  });
}

// ---------- MIME Parser ----------

interface RawHeaders {
  [key: string]: string;
}

function parseHeaderBlock(headerText: string): RawHeaders {
  const headers: RawHeaders = {};
  const lines = headerText.split(/\r?\n/);
  let currentKey = "";
  let currentValue = "";

  for (const line of lines) {
    if (/^[ \t]/.test(line) && currentKey) {
      // Continuation of folded header
      currentValue += " " + line.trim();
    } else {
      if (currentKey) {
        headers[currentKey.toLowerCase()] = decodeHeaderWords(currentValue.trim());
      }
      const colonIdx = line.indexOf(":");
      if (colonIdx !== -1) {
        currentKey = line.slice(0, colonIdx).trim();
        currentValue = line.slice(colonIdx + 1).trim();
      } else {
        currentKey = "";
        currentValue = "";
      }
    }
  }
  if (currentKey) {
    headers[currentKey.toLowerCase()] = decodeHeaderWords(currentValue.trim());
  }
  return headers;
}

function extractBoundary(contentType: string): string | null {
  if (!contentType) return null;
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  return match ? match[1] || match[2] : null;
}

function extractCharset(contentType: string): string {
  if (!contentType) return "utf-8";
  const match = contentType.match(/charset=(?:"([^"]+)"|([^;\s]+))/i);
  return match ? (match[1] || match[2]).toLowerCase() : "utf-8";
}

function decodePartContent(
  rawBody: string,
  transferEncoding: string,
  contentType: string
): { text: string; bytes: Uint8Array } {
  const encoding = (transferEncoding || "").toLowerCase().trim();
  const charset = extractCharset(contentType);

  if (encoding === "base64") {
    const bytes = decodeBase64ToBytes(rawBody);
    let text = "";
    try {
      text = new TextDecoder(charset).decode(bytes);
    } catch {
      text = new TextDecoder("utf-8").decode(bytes);
    }
    return { text, bytes };
  } else if (encoding === "quoted-printable") {
    const text = decodeQuotedPrintable(rawBody, charset);
    const bytes = new TextEncoder().encode(text);
    return { text, bytes };
  } else {
    // 7bit, 8bit, binary or default
    const bytes = new TextEncoder().encode(rawBody);
    return { text: rawBody, bytes };
  }
}

/**
 * Parses raw RFC 2822 email text into structured fields, text/html bodies, and attachments.
 */
export function parseRawEmail(rawText: string): ParsedEmailResult {
  const splitIdx = rawText.search(/\r?\n\r?\n/);
  const headerSection = splitIdx !== -1 ? rawText.slice(0, splitIdx) : rawText;
  const bodySection = splitIdx !== -1 ? rawText.slice(splitIdx).replace(/^\r?\n\r?\n/, "") : "";

  const headers = parseHeaderBlock(headerSection);

  const fromRaw = headers["from"] || "";
  const toRaw = headers["to"] || "";
  const subjectRaw = headers["subject"] || "(No subject)";
  const dateRaw = headers["date"] || new Date().toISOString();
  const messageIdRaw = headers["message-id"] || `<${Date.now()}@inbox.emdash>`;
  const replyToRaw = headers["reply-to"];

  const { displayName: fromName, cleanAddress: from } = extractAliasAndDomain(fromRaw);
  const { cleanAddress: to } = extractAliasAndDomain(toRaw);

  const contentType = headers["content-type"] || "text/plain";
  const boundary = extractBoundary(contentType);

  let textBody = "";
  let htmlBody = "";
  const attachments: ParsedEmailAttachment[] = [];

  if (boundary && contentType.toLowerCase().includes("multipart/")) {
    // Multipart message
    parseMultipart(bodySection, boundary, (partHeaders, partBody) => {
      const pContentType = partHeaders["content-type"] || "text/plain";
      const pTransferEnc = partHeaders["content-transfer-encoding"] || "";
      const pDisposition = partHeaders["content-disposition"] || "";
      const subBoundary = extractBoundary(pContentType);

      if (subBoundary && pContentType.toLowerCase().includes("multipart/")) {
        // Nested multipart (e.g. multipart/related inside multipart/mixed)
        parseMultipart(partBody, subBoundary, (nestedHeaders, nestedBody) => {
          handleSinglePart(nestedHeaders, nestedBody);
        });
      } else {
        handleSinglePart(partHeaders, partBody);
      }
    });
  } else {
    // Single-part message
    const transferEncoding = headers["content-transfer-encoding"] || "";
    const decoded = decodePartContent(bodySection, transferEncoding, contentType);
    if (contentType.toLowerCase().includes("text/html")) {
      htmlBody = decoded.text;
    } else {
      textBody = decoded.text;
    }
  }

  function handleSinglePart(pHeaders: RawHeaders, pBody: string) {
    const pContentType = pHeaders["content-type"] || "text/plain";
    const pTransferEnc = pHeaders["content-transfer-encoding"] || "";
    const pDisposition = pHeaders["content-disposition"] || "";

    const filenameMatch =
      pDisposition.match(/filename=(?:"([^"]+)"|([^;\s]+))/i) ||
      pContentType.match(/name=(?:"([^"]+)"|([^;\s]+))/i);
    const filename = filenameMatch ? decodeHeaderWords(filenameMatch[1] || filenameMatch[2]) : null;
    const isAttachment = pDisposition.toLowerCase().includes("attachment") || !!filename;

    const decoded = decodePartContent(pBody, pTransferEnc, pContentType);

    if (isAttachment && filename) {
      attachments.push({
        id: crypto.randomUUID(),
        filename,
        contentType: pContentType.split(";")[0].trim().toLowerCase(),
        sizeBytes: decoded.bytes.length,
        data: decoded.bytes,
      });
    } else if (pContentType.toLowerCase().includes("text/html")) {
      if (!htmlBody) htmlBody = decoded.text;
    } else if (pContentType.toLowerCase().includes("text/plain")) {
      if (!textBody) textBody = decoded.text;
    } else if (filename) {
      attachments.push({
        id: crypto.randomUUID(),
        filename,
        contentType: pContentType.split(";")[0].trim().toLowerCase(),
        sizeBytes: decoded.bytes.length,
        data: decoded.bytes,
      });
    }
  }

  function parseMultipart(body: string, bnd: string, onPart: (pHeaders: RawHeaders, pBody: string) => void) {
    const delimiter = "--" + bnd;
    const parts = body.split(delimiter);

    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed || trimmed === "--") continue; // epilogue or empty prelude

      const partSplit = part.search(/\r?\n\r?\n/);
      if (partSplit === -1) continue;

      const pHeaderStr = part.slice(0, partSplit).trim();
      const pBodyStr = part.slice(partSplit).replace(/^\r?\n\r?\n/, "").replace(/\r?\n$/, "");
      const pHeaders = parseHeaderBlock(pHeaderStr);
      onPart(pHeaders, pBodyStr);
    }
  }

  const snippet = createSnippet(textBody || htmlBody || "");

  return {
    messageId: messageIdRaw,
    from: from || fromRaw,
    fromName: fromName || from || fromRaw,
    to: to || toRaw,
    replyTo: replyToRaw ? extractAliasAndDomain(replyToRaw).cleanAddress : undefined,
    subject: subjectRaw,
    date: dateRaw,
    snippet,
    textBody: textBody.trim(),
    htmlBody: sanitizeHtml(htmlBody.trim()),
    headers,
    attachments,
  };
}

// ---------- Filter, Search & Stats Calculations ----------

/**
 * Pure filter logic for in-memory messages.
 */
export function filterMessages(
  messages: EmailMessageRecord[],
  filter: InboxFilter = {}
): {
  items: EmailMessageRecord[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
} {
  const {
    recipient,
    domain,
    search,
    unread_only,
    starred_only,
    archived = false,
    limit = 20,
    offset = 0,
  } = filter;

  let filtered = messages.filter((msg) => {
    // Archived filter
    if (archived) {
      if (!msg.is_archived) return false;
    } else {
      if (msg.is_archived) return false;
    }

    // Domain filter
    if (domain && msg.recipient_domain.toLowerCase() !== domain.toLowerCase()) {
      return false;
    }

    // Recipient filter (can match full email or alias)
    if (recipient) {
      const q = recipient.toLowerCase().trim();
      const matchesEmail = msg.recipient.toLowerCase() === q;
      const matchesAlias = msg.recipient_alias.toLowerCase() === q;
      if (!matchesEmail && !matchesAlias) return false;
    }

    // Unread only
    if (unread_only && !msg.is_unread) return false;

    // Starred only
    if (starred_only && !msg.is_starred) return false;

    // Keyword search
    if (search) {
      const term = search.toLowerCase().trim();
      const inSubject = msg.subject.toLowerCase().includes(term);
      const inSender = msg.sender.toLowerCase().includes(term) || msg.sender_name.toLowerCase().includes(term);
      const inRecipient = msg.recipient.toLowerCase().includes(term);
      const inSnippet = msg.snippet.toLowerCase().includes(term);
      const inText = msg.text_body ? msg.text_body.toLowerCase().includes(term) : false;
      if (!inSubject && !inSender && !inRecipient && !inSnippet && !inText) {
        return false;
      }
    }

    return true;
  });

  // Sort descending by created_at
  filtered.sort((a, b) => b.created_at - a.created_at);

  const total = filtered.length;
  const items = filtered.slice(offset, offset + limit);
  const has_more = offset + limit < total;

  return { items, total, limit, offset, has_more };
}

/**
 * Calculates summary statistics and per-alias distribution.
 */
export function calculateStats(messages: EmailMessageRecord[], domain?: string): InboxStats {
  const filtered = domain
    ? messages.filter((m) => m.recipient_domain.toLowerCase() === domain.toLowerCase())
    : messages;

  let total = 0;
  let unread = 0;
  let starred = 0;
  let archived = 0;
  const aliasMap: Record<string, { total: number; unread: number; last_received_at: string }> = {};

  for (const msg of filtered) {
    total++;
    if (msg.is_unread) unread++;
    if (msg.is_starred) starred++;
    if (msg.is_archived) archived++;

    const alias = msg.recipient_alias || "other";
    if (!aliasMap[alias]) {
      aliasMap[alias] = { total: 0, unread: 0, last_received_at: msg.received_at };
    }
    aliasMap[alias].total++;
    if (msg.is_unread) aliasMap[alias].unread++;
    if (msg.received_at > aliasMap[alias].last_received_at) {
      aliasMap[alias].last_received_at = msg.received_at;
    }
  }

  const by_alias = Object.entries(aliasMap)
    .map(([alias, data]) => ({
      alias,
      total: data.total,
      unread: data.unread,
      last_received_at: data.last_received_at,
    }))
    .sort((a, b) => b.total - a.total);

  return { total, unread, starred, archived, by_alias };
}
