// Durable D1/R2 storage for incoming mail. All access is behind the plugin's authenticated
// routes, which use EmDash's `plugins:manage` permission for both admin and MCP callers.
import {
  extractAliasAndDomain,
  type EmailMessageRecord,
  type InboxFilter,
  type InboxStats,
} from "../../plugins/email-inbox/src/rules";
import { parseIncomingEmail } from "../../plugins/email-inbox/src/mime";

const MAX_ATTACHMENT_TOOL_BYTES = 2 * 1024 * 1024;

type D1Result<T = unknown> = { results?: T[]; success?: boolean; meta?: { changes?: number } };
type D1Prepared = {
  bind(...values: unknown[]): D1Prepared;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
};
type D1DatabaseLike = { prepare(query: string): D1Prepared; batch<T = unknown>(statements: D1Prepared[]): Promise<D1Result<T>[]> };
type R2ObjectLike = { body: ReadableStream<Uint8Array>; httpMetadata?: { contentType?: string } };
type R2BucketLike = {
  get(key: string): Promise<R2ObjectLike | null>;
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType: string } }): Promise<unknown>;
  delete?(keys: string | string[]): Promise<unknown>;
};

export interface IncomingEmailMessage {
  from: string;
  to: string;
  headers: Headers;
  raw: ReadableStream<Uint8Array>;
  rawSize: number;
}

// A0: the inbox DDL lives in the repo. These tables were inherited from
// orchestra with no CREATE TABLE anywhere, so a fresh database failed
// ingest. Idempotent; legacy tables gain updated_at/updated_by (used by
// updateMessages) if missing.
let inboxSchemaReady: Promise<void> | null = null;
export function ensureInboxSchema(DB: D1DatabaseLike): Promise<void> {
  inboxSchemaReady ??= (async () => {
    await DB.batch([
      DB.prepare(`CREATE TABLE IF NOT EXISTS email_inbox_messages (
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, recipient TEXT NOT NULL,
        recipient_domain TEXT NOT NULL DEFAULT '', recipient_alias TEXT NOT NULL DEFAULT '',
        sender TEXT NOT NULL DEFAULT '', sender_name TEXT NOT NULL DEFAULT '',
        reply_to TEXT, subject TEXT NOT NULL DEFAULT '', snippet TEXT NOT NULL DEFAULT '',
        text_body TEXT, html_body TEXT, headers_json TEXT NOT NULL DEFAULT '{}',
        raw_size INTEGER NOT NULL DEFAULT 0, is_unread INTEGER NOT NULL DEFAULT 1,
        is_starred INTEGER NOT NULL DEFAULT 0, is_archived INTEGER NOT NULL DEFAULT 0,
        received_at TEXT NOT NULL, created_at INTEGER NOT NULL,
        updated_at INTEGER, updated_by TEXT)`),
      DB.prepare(`CREATE TABLE IF NOT EXISTS email_inbox_attachments (
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, filename TEXT NOT NULL,
        content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        size_bytes INTEGER NOT NULL DEFAULT 0, r2_key TEXT NOT NULL,
        created_at INTEGER NOT NULL)`),
      DB.prepare("CREATE INDEX IF NOT EXISTS idx_email_inbox_list ON email_inbox_messages (is_archived, created_at DESC)"),
      DB.prepare("CREATE INDEX IF NOT EXISTS idx_email_inbox_domain ON email_inbox_messages (recipient_domain, created_at DESC)"),
      DB.prepare("CREATE INDEX IF NOT EXISTS idx_email_inbox_attach_msg ON email_inbox_attachments (message_id)"),
    ]);
    const cols = await DB.prepare("PRAGMA table_info(email_inbox_messages)").all<{ name: string }>();
    const names = new Set((cols.results ?? []).map((r) => r.name));
    for (const [name, ddl] of [["updated_at", "INTEGER"], ["updated_by", "TEXT"]] as const)
      if (!names.has(name))
        await DB.prepare(`ALTER TABLE email_inbox_messages ADD COLUMN ${name} ${ddl}`).run();
  })().catch((err) => { inboxSchemaReady = null; throw err; });
  return inboxSchemaReady;
}

const getEnv = async () => (await import("virtual:emdash/env")).env as unknown as { DB: D1DatabaseLike; MEDIA: R2BucketLike };

// The Worker email() event passes its own env: outside a fetch request the virtual module
// may not resolve, so prefer the event bindings and fall back to the virtual env.
export async function ingestEmail(message: IncomingEmailMessage, eventEnv?: { DB?: unknown; MEDIA?: unknown }): Promise<{ id: string; sender: string; subject: string }> {
  const { DB, MEDIA } = (eventEnv?.DB && eventEnv?.MEDIA ? eventEnv : await getEnv()) as { DB: D1DatabaseLike; MEDIA: R2BucketLike };
  if (!DB || !MEDIA) throw new Error("Email inbox storage bindings are unavailable");
  await ensureInboxSchema(DB);
  if (!message.to) throw new Error("Email envelope is missing a recipient");
  if (!Number.isFinite(message.rawSize) || message.rawSize < 0 || message.rawSize > 10 * 1024 * 1024) {
    throw new Error(`Email exceeds inbox processing limit (10 MiB; received ${message.rawSize} bytes)`);
  }
  const rawBytes = await readBounded(message.raw, 10 * 1024 * 1024);
  const parsed = await parseIncomingEmail(rawBytes);
  const recipient = extractAliasAndDomain(message.to).cleanAddress;
  const target = extractAliasAndDomain(recipient);
  // RFC-compliant bounce/DSN messages may have an empty envelope MAIL FROM. Use the parsed
  // header as a display fallback only when absent; preserve an empty envelope sender otherwise.
  const sender = message.from ? extractAliasAndDomain(message.from).cleanAddress : "";
  if (!isMailbox(recipient) || (sender && !isMailbox(sender))) throw new Error("Email envelope contains an invalid address");
  const now = Date.now();
  const receivedAt = validDate(parsed.date) ?? new Date(now).toISOString();
  const contentDigest = await sha256Hex(rawBytes);
  const canonicalMessageId = parsed.messageId.slice(0, 998) || `sha256:${contentDigest}`;
  // Message-ID alone is sender-controlled. Include the exact content digest so only exact
  // retransmissions deduplicate; a reused Message-ID with different content is retained.
  const id = await stableId(`${canonicalMessageId}\n${recipient}\n${contentDigest}`);
  const attachments = parsed.attachments.map((attachment, index) => ({
    ...attachment,
    id: `att_${id}_${index}`,
    r2Key: `email-inbox/attachments/${id}/${index}`,
  }));

  // Write immutable/deterministically-keyed blobs first. D1's batch below makes metadata
  // insertion atomic. Re-delivery overwrites the same keys and is safe to retry.
  for (const attachment of attachments) {
    await MEDIA.put(attachment.r2Key, attachment.data, {
      httpMetadata: { contentType: attachment.contentType || "application/octet-stream" },
    });
  }

  const statements: D1Prepared[] = [
    DB.prepare(`INSERT OR IGNORE INTO email_inbox_messages
      (id,message_id,recipient,recipient_domain,recipient_alias,sender,sender_name,reply_to,subject,snippet,text_body,html_body,headers_json,raw_size,is_unread,is_starred,is_archived,received_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,0,0,?,?)`)
      .bind(id, canonicalMessageId, recipient, target.domain, target.alias, sender, parsed.fromName || sender,
        parsed.replyTo ?? null, parsed.subject || "(No subject)", parsed.snippet, parsed.textBody, parsed.htmlBody,
        JSON.stringify(selectSafeHeaders(parsed.headers)), rawBytes.byteLength, receivedAt, now),
    ...attachments.map((attachment) => DB.prepare(`INSERT OR IGNORE INTO email_inbox_attachments
      (id,message_id,filename,content_type,size_bytes,r2_key,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(attachment.id, id, safeFilename(attachment.filename), attachment.contentType || "application/octet-stream",
        attachment.sizeBytes, attachment.r2Key, now)),
  ];
  await DB.batch(statements);

  // Note: orchestra also dispatched a Telegram notification here when the
  // recipient was in telegram_monitored_emails, via the telegram-notifier
  // plugin. That plugin is not ported to this repo, so the notification step
  // is intentionally omitted; ingestion succeeds without it.

  // Plain summary for the admin new-email alert (sender name and subject only, never body).
  return { id, sender: parsed.fromName || sender, subject: parsed.subject || "(No subject)" };
}

function selectSafeHeaders(headers: Record<string, string>): Record<string, string> {
  const allowed = ["from", "to", "cc", "reply-to", "subject", "date", "message-id", "in-reply-to", "references", "content-type"];
  return Object.fromEntries(allowed.flatMap((key) => headers[key] ? [[key, headers[key].slice(0, 2000)]] : []));
}

function isMailbox(value: string): boolean {
  return value.length <= 320 && /^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(value);
}

function safeFilename(value: string): string {
  const cleaned = value.replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim().slice(0, 255);
  return cleaned || "attachment";
}

function validDate(value: string): string | null {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function stableId(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function readBounded(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel("Email exceeds inbox processing limit");
        throw new Error(`Email exceeds inbox processing limit (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

const messageColumns = `id,message_id,recipient,recipient_domain,recipient_alias,sender,sender_name,reply_to,subject,snippet,text_body,html_body,headers_json,raw_size,is_unread,is_starred,is_archived,received_at,created_at`;
const summaryColumns = `id,message_id,recipient,recipient_domain,recipient_alias,sender,sender_name,reply_to,subject,snippet,raw_size,is_unread,is_starred,is_archived,received_at,created_at`;

export async function listMessages(filter: InboxFilter & { limit?: number; offset?: number }) {
  const { DB } = await getEnv();
  await ensureInboxSchema(DB);
  const limit = Math.max(1, Math.min(100, Math.trunc(filter.limit ?? 20)));
  const offset = Math.max(0, Math.trunc(filter.offset ?? 0));
  const where: string[] = [];
  const args: unknown[] = [];
  if (filter.archived) where.push("is_archived = 1"); else where.push("is_archived = 0");
  if (filter.domain) { where.push("recipient_domain = ?"); args.push(filter.domain.toLowerCase()); }
  if (filter.recipient) {
    where.push("(recipient = ? OR recipient_alias = ?)");
    args.push(filter.recipient.toLowerCase(), filter.recipient.toLowerCase());
  }
  if (filter.unread_only) where.push("is_unread = 1");
  if (filter.starred_only) where.push("is_starred = 1");
  if (filter.search?.trim()) {
    const q = `%${filter.search.trim().replace(/[\\%_]/g, "\\$&").toLowerCase()}%`;
    where.push("(lower(subject) LIKE ? ESCAPE '\\' OR lower(sender) LIKE ? ESCAPE '\\' OR lower(sender_name) LIKE ? ESCAPE '\\' OR lower(recipient) LIKE ? ESCAPE '\\' OR lower(snippet) LIKE ? ESCAPE '\\' OR lower(text_body) LIKE ? ESCAPE '\\')");
    args.push(q, q, q, q, q, q);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const countRow = await DB.prepare(`SELECT COUNT(*) AS total FROM email_inbox_messages ${clause}`).bind(...args).first<{ total: number }>();
  const rows = await DB.prepare(`SELECT ${summaryColumns}, (SELECT COUNT(*) FROM email_inbox_attachments a WHERE a.message_id=email_inbox_messages.id) AS attachment_count FROM email_inbox_messages ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .bind(...args, limit, offset).all<EmailMessageRecord>();
  return {
    items: (rows.results ?? []).map((row) => ({ ...row, text_body: undefined, html_body: undefined, headers_json: undefined })),
    total: Number(countRow?.total ?? 0), limit, offset, has_more: offset + limit < Number(countRow?.total ?? 0),
  };
}

export async function getMessage(id: string, markAsRead = true) {
  const { DB } = await getEnv();
  if (markAsRead) await DB.prepare("UPDATE email_inbox_messages SET is_unread=0 WHERE id=?").bind(id).run();
  const row = await DB.prepare(`SELECT ${messageColumns} FROM email_inbox_messages WHERE id=?`).bind(id).first<EmailMessageRecord>();
  if (!row) return { found: false };
  const attachments = await DB.prepare("SELECT id,filename,content_type,size_bytes,created_at FROM email_inbox_attachments WHERE message_id=? ORDER BY created_at,id")
    .bind(id).all<Record<string, unknown>>();
  let headers: Record<string, string> = {};
  try { headers = JSON.parse(row.headers_json || "{}"); } catch { /* legacy row */ }
  return { found: true, message: { ...row, headers }, attachments: attachments.results ?? [] };
}

export async function updateMessages(input: {
  id?: string; ids?: string[]; is_unread?: boolean; is_starred?: boolean; is_archived?: boolean;
}, actor: string) {
  const ids = [...new Set([...(input.id ? [input.id] : []), ...(input.ids ?? [])])].slice(0, 100);
  if (!ids.length) throw new Error("Provide an id or ids (up to 100 messages)");
  const fields: string[] = [];
  const args: unknown[] = [];
  for (const key of ["is_unread", "is_starred", "is_archived"] as const) {
    if (input[key] !== undefined) { fields.push(`${key}=?`); args.push(input[key] ? 1 : 0); }
  }
  if (!fields.length) throw new Error("Provide at least one state to update");
  fields.push("updated_at=?", "updated_by=?");
  const setArgs = [...args, Date.now(), actor.slice(0, 200)];
  let updated = 0;
  for (let i = 0; i < ids.length; i += 85) {
    const part = ids.slice(i, i + 85);
    const result = await (await getEnv()).DB.prepare(
      `UPDATE email_inbox_messages SET ${fields.join(",")} WHERE id IN (${part.map(() => "?").join(",")})`,
    ).bind(...setArgs, ...part).run();
    updated += result.meta?.changes ?? 0;
  }
  return { updated, requested: ids.length };
}

export async function deleteMessages(input: { id?: string; ids?: string[] }) {
  const ids = [...new Set([...(input.id ? [input.id] : []), ...(input.ids ?? [])])].slice(0, 100);
  if (!ids.length) throw new Error("Provide an id or ids (up to 100 messages)");
  const { DB, MEDIA } = await getEnv();
  const attachRows: { results: { r2_key: string }[] } = { results: [] };
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const rows = await DB.prepare(
      `SELECT r2_key FROM email_inbox_attachments WHERE message_id IN (${part.map(() => "?").join(",")})`,
    ).bind(...part).all<{ r2_key: string }>();
    attachRows.results.push(...(rows.results ?? []));
  }
  const r2Keys = (attachRows.results ?? []).map((r) => r.r2_key).filter(Boolean);

  if (r2Keys.length > 0 && MEDIA && typeof MEDIA.delete === "function") {
    try {
      for (let i = 0; i < r2Keys.length; i += 100) await MEDIA.delete(r2Keys.slice(i, i + 100));
    } catch (err) {
      console.error("Failed to delete attachments from R2:", err);
    }
  }

  let deleted = 0;
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const ph = part.map(() => "?").join(",");
    await DB.prepare(`DELETE FROM email_inbox_attachments WHERE message_id IN (${ph})`).bind(...part).run();
    const result = await DB.prepare(`DELETE FROM email_inbox_messages WHERE id IN (${ph})`).bind(...part).run();
    deleted += result.meta?.changes ?? 0;
  }
  return { deleted, requested: ids.length, attachments_purged: r2Keys.length };
}

export async function getStats(domain?: string): Promise<InboxStats> {
  const { DB } = await getEnv();
  const where = domain ? "WHERE recipient_domain=?" : "";
  const bind = domain ? [domain.toLowerCase()] : [];
  const row = await DB.prepare(`SELECT SUM(CASE WHEN is_archived=0 THEN 1 ELSE 0 END) AS total, SUM(CASE WHEN is_archived=0 THEN is_unread ELSE 0 END) AS unread, SUM(CASE WHEN is_archived=0 THEN is_starred ELSE 0 END) AS starred, SUM(is_archived) AS archived FROM email_inbox_messages ${where}`).bind(...bind).first<Record<string, number>>();
  const aliases = await (await getEnv()).DB.prepare(`SELECT recipient_alias AS alias, COUNT(*) AS total, SUM(is_unread) AS unread, MAX(received_at) AS last_received_at FROM email_inbox_messages ${where} GROUP BY recipient_alias ORDER BY total DESC LIMIT 200`).bind(...bind).all<InboxStats["by_alias"][number]>();
  return {
    total: Number(row?.total ?? 0), unread: Number(row?.unread ?? 0), starred: Number(row?.starred ?? 0), archived: Number(row?.archived ?? 0),
    by_alias: aliases.results ?? [],
  };
}

export async function getAttachment(id: string) {
  const { DB, MEDIA } = await getEnv();
  const row = await DB.prepare("SELECT id,message_id,filename,content_type,size_bytes,r2_key FROM email_inbox_attachments WHERE id=?").bind(id).first<{
    id: string; message_id: string; filename: string; content_type: string; size_bytes: number; r2_key: string;
  }>();
  if (!row) return { found: false };
  if (row.size_bytes > MAX_ATTACHMENT_TOOL_BYTES) {
    return { found: true, available: false, reason: `Attachment is ${row.size_bytes} bytes; MCP retrieval is limited to ${MAX_ATTACHMENT_TOOL_BYTES} bytes.`, attachment: { id: row.id, filename: row.filename, content_type: row.content_type, size_bytes: row.size_bytes } };
  }
  const object = await MEDIA.get(row.r2_key);
  if (!object) throw new Error("Attachment storage is temporarily unavailable");
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  return {
    found: true, available: true,
    attachment: { id: row.id, filename: row.filename, content_type: row.content_type, size_bytes: row.size_bytes, content_base64: bytesToBase64(bytes) },
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) out += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(out);
}

// Re-exported to keep the storage module's imports tree-shakeable for focused tests/build tooling.
