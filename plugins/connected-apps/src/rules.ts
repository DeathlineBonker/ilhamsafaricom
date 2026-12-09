// Pure rules for the Connected apps screen. No EmDash imports, tested in CI.

export interface TokenRow {
  token_hash: string;
  token_type: string; // "access" | "refresh"
  user_id: string;
  scopes: string; // JSON array
  client_type: string;
  client_id: string | null;
  expires_at: string;
  refresh_token_hash: string | null;
  created_at: string | null;
}
export interface ClientRow { id: string; name: string }
export interface UserRow { id: string; email: string | null; name?: string | null }

export interface Connection {
  id: string; // opaque, never the full hash
  userId: string;
  userEmail: string;
  clientId: string | null;
  appName: string;
  scopes: string[];
  createdAt: string | null;
  lastRenewedAt: string | null;
  expiresAt: string;
  expired: boolean;
}
export interface AccountGroup { userId: string; userEmail: string; connections: Connection[] }

export const CLI_NAME = "EmDash CLI";
export const ID_LENGTH = 16;
export const LABEL_MAX_LENGTH = 80;

export const connectionId = (refreshHash: string) => refreshHash.slice(0, ID_LENGTH);

function parseScopes(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

const latest = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

/** One connection per refresh row; access rows only add "last renewed". */
export function buildConnections(tokens: TokenRow[], clients: ClientRow[], users: UserRow[], now: Date): Connection[] {
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  const email = new Map(users.map((u) => [u.id, u.email ?? u.name ?? u.id]));
  const renewed = new Map<string, string | null>();
  for (const t of tokens) {
    if (t.token_type === "access" && t.refresh_token_hash) {
      renewed.set(t.refresh_token_hash, latest(renewed.get(t.refresh_token_hash) ?? null, t.created_at));
    }
  }
  return tokens
    .filter((t) => t.token_type === "refresh")
    .map((t) => ({
      id: connectionId(t.token_hash),
      userId: t.user_id,
      userEmail: email.get(t.user_id) ?? t.user_id,
      clientId: t.client_id,
      appName: t.client_id ? clientName.get(t.client_id) ?? t.client_id : CLI_NAME,
      scopes: parseScopes(t.scopes),
      createdAt: t.created_at,
      lastRenewedAt: renewed.get(t.token_hash) ?? null,
      expiresAt: t.expires_at,
      expired: new Date(t.expires_at).getTime() <= now.getTime(),
    }))
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

export function groupByAccount(connections: Connection[]): AccountGroup[] {
  const groups = new Map<string, AccountGroup>();
  for (const c of connections) {
    const g = groups.get(c.userId) ?? { userId: c.userId, userEmail: c.userEmail, connections: [] };
    g.connections.push(c);
    groups.set(c.userId, g);
  }
  return [...groups.values()].sort((a, b) => a.userEmail.localeCompare(b.userEmail));
}

/** Server-side match for a revoke request: id + owner + app must all agree with one refresh row. */
export function findRefreshHash(tokens: TokenRow[], id: string, userId: string, clientId: string | null): string | null {
  if (typeof id !== "string" || id.length !== ID_LENGTH) return null;
  const matches = tokens.filter(
    (t) => t.token_type === "refresh" && connectionId(t.token_hash) === id && t.user_id === userId && (t.client_id ?? null) === clientId,
  );
  return matches.length === 1 ? matches[0].token_hash : null;
}

/** Refresh hashes for "revoke all for this app". */
export function refreshHashesForClient(tokens: TokenRow[], clientId: string | null): string[] {
  return tokens.filter((t) => t.token_type === "refresh" && (t.client_id ?? null) === clientId).map((t) => t.token_hash);
}

// ---------------------------------------------------------------------------
// Connection labels (admin-given names, e.g. "Lovable, workspace LeadHunt").
// One JSON map in the options table; the site API and the core patch validate
// with these pure functions.
// ---------------------------------------------------------------------------

/** A connection id is the first 16 chars of the base64url SHA-256 token hash, so it can contain
 * uppercase letters, "-" and "_"; only base64url characters of that length are accepted. */
export function isValidConnectionId(id: unknown): id is string {
  return typeof id === "string" && id.length === ID_LENGTH && /^[A-Za-z0-9_-]+$/.test(id);
}

/** Trim and bound a label; null means reject (empty or longer than the limit). */
export function normalizeLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim();
  return label.length > 0 && label.length <= LABEL_MAX_LENGTH ? label : null;
}

/** Merge saved labels onto a loaded connection list; unknown ids in the map are ignored. */
export function mergeLabels(connections: Connection[], labels: Record<string, string>): Array<Connection & { label?: string }> {
  return connections.map((c) => ({ ...c, label: labels[c.id] }));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const formatDate = (iso: string | null): string => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : "unknown date";
};

/** Human title before the admin names a connection: "Connected 20 Oct 2026". */
export const defaultLabel = (connection: Connection): string => `Connected ${formatDate(connection.createdAt)}`;

/** Revoke confirmation body: the saved name or the connect fallback, and always the connect date. */
export function revokeBody(connection: Connection & { label?: string }): string {
  return `Revoke ${connection.label || defaultLabel(connection)} for ${connection.userEmail}? Connected ${formatDate(connection.createdAt)}. This workspace must sign in again. Content, users and settings are untouched.`;
}

/** Distinct apps in one account group, with counts, for the per-app "Revoke all" actions. */
export type AppGroup = { appName: string; clientIds: Array<string | null>; count: number };

/**
 * Group connections by app name. Some apps (Lovable) register one OAuth client per workspace, all
 * with the same name, so grouping by client id gave one "Revoke all" button per connection.
 */
export function appGroups(connections: Connection[]): AppGroup[] {
  const groups = new Map<string, AppGroup>();
  for (const c of connections) {
    const entry = groups.get(c.appName) ?? { appName: c.appName, clientIds: [], count: 0 };
    entry.count += 1;
    const cid = c.clientId ?? null;
    if (!entry.clientIds.includes(cid)) entry.clientIds.push(cid);
    groups.set(c.appName, entry);
  }
  return [...groups.values()].sort((a, b) => a.appName.localeCompare(b.appName));
}

/** "Revoke all" only makes sense when an app has two or more connections. */
export const bulkRevokeGroups = (connections: Connection[]) => appGroups(connections).filter((g) => g.count >= 2);

/** Validate the client id list sent by the admin page; null entries mean EmDash CLI. */
export function parseClientIds(value: unknown): Array<string | null> | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null;
  if (!value.every((v) => v === null || (typeof v === "string" && v.length > 0 && v.length <= 200))) return null;
  return [...new Set(value as Array<string | null>)];
}
