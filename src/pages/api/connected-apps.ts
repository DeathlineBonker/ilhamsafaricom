// Admin-only API for the Connected apps page.
//
// Lists OAuth/MCP connections derived from EmDash's sign-in tables, renames
// them (labels live in the options table), and revokes them. Only the short
// 16-character connection id ever leaves the server — never a token hash.
// Revoke removes the connection's access-token rows and refresh-token row;
// it does not delete the OAuth app registration or touch content, users or
// settings.

import { OptionsRepository } from "emdash";
import { getDb } from "emdash/runtime";
import type { APIRoute } from "astro";
import { LABELS_OPTIONS_KEY } from "../../../plugins/connected-apps/src/constants";
import {
  asLabels,
  validateRenameInput,
  validateRevokeAllInput,
  validateRevokeInput,
} from "../../../plugins/connected-apps/src/api";
import {
  buildConnections,
  connectionId,
  findRefreshHash,
  groupByAccount,
  mergeLabels,
  refreshHashesForClient,
  type ClientRow,
  type TokenRow,
  type UserRow,
} from "../../../plugins/connected-apps/src/rules";

// EmDash RBAC: role 50 is Admin. Only admins may manage connected apps.
const ADMIN_ROLE = 50;

type Db = Awaited<ReturnType<typeof getDb>>;
type ApiContext = Parameters<APIRoute>[0];

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function error(code: string, message: string, status: number): Response {
  return json({ success: false, error: { code, message } }, status);
}

export const prerender = false;

/** Admin + CSRF gate, same convention as src/pages/api/mailketing-settings.ts. */
function adminError({
  locals,
  request,
}: Pick<ApiContext, "locals" | "request">): Response | null {
  const user = locals.user;
  if (!user) {
    return error("UNAUTHORIZED", "Sign in as an admin to manage connected apps.", 401);
  }
  if (user.role < ADMIN_ROLE) {
    return error("FORBIDDEN", "Only an admin can manage connected apps.", 403);
  }
  // Same CSRF convention as EmDash API routes: the admin client sends
  // `X-EmDash-Request: 1` (see `apiFetch` in `emdash/plugin-utils`).
  if (request.headers.get("X-EmDash-Request") !== "1") {
    return error("CSRF_REJECTED", "Missing required header.", 403);
  }
  return null;
}

async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, response: error("INVALID_REQUEST", "Request body must be valid JSON.", 400) };
  }
  return { ok: true, value: body };
}

interface Store {
  tokens: TokenRow[];
  clients: ClientRow[];
  users: UserRow[];
  labels: Record<string, string>;
}

/** Load the raw sign-in rows and the saved labels map. */
async function loadStore(db: Db, options: OptionsRepository): Promise<Store> {
  const tokenRows = await db.selectFrom("_emdash_oauth_tokens").selectAll().execute();
  const clientRows = await db.selectFrom("_emdash_oauth_clients").select(["id", "name"]).execute();
  const userRows = await db.selectFrom("users").select(["id", "email", "name"]).execute();
  return {
    tokens: tokenRows.map((t) => ({
      token_hash: t.token_hash,
      token_type: t.token_type,
      user_id: t.user_id,
      scopes: t.scopes,
      client_type: t.client_type,
      client_id: t.client_id,
      expires_at: t.expires_at,
      refresh_token_hash: t.refresh_token_hash,
      created_at: t.created_at ?? null,
    })),
    clients: clientRows.map((c) => ({ id: c.id, name: c.name })),
    users: userRows.map((u) => ({ id: u.id, email: u.email ?? null, name: u.name ?? null })),
    labels: asLabels(await options.get(LABELS_OPTIONS_KEY)),
  };
}

/** Delete refresh rows plus their access rows. Returns refresh rows removed. */
async function revokeByHashes(db: Db, hashes: string[]): Promise<number> {
  if (hashes.length === 0) return 0;
  const removed = await db
    .deleteFrom("_emdash_oauth_tokens")
    .where("token_hash", "in", hashes)
    .where("token_type", "=", "refresh")
    .executeTakeFirst();
  await db
    .deleteFrom("_emdash_oauth_tokens")
    .where("refresh_token_hash", "in", hashes)
    .where("token_type", "=", "access")
    .executeTakeFirst();
  return Number(removed.numDeletedRows ?? 0);
}

/** Drop labels of revoked connections so the map does not keep orphans. */
async function removeLabels(
  options: OptionsRepository,
  labels: Record<string, string>,
  ids: string[],
): Promise<void> {
  let changed = false;
  for (const id of ids) {
    if (id in labels) {
      delete labels[id];
      changed = true;
    }
  }
  if (changed) await options.set(LABELS_OPTIONS_KEY, labels);
}

export const GET: APIRoute = async ({ locals, request }) => {
  const denied = adminError({ locals, request });
  if (denied) return denied;
  const db = await getDb();
  const store = await loadStore(db, new OptionsRepository(db));
  const connections = buildConnections(store.tokens, store.clients, store.users, new Date());
  const groups = groupByAccount(mergeLabels(connections, store.labels));
  return json({ success: true, data: { groups } }, 200);
};

export const PUT: APIRoute = async ({ locals, request }) => {
  const denied = adminError({ locals, request });
  if (denied) return denied;
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const input = validateRenameInput(parsedBody.value);
  if (!input.ok) return error("INVALID_REQUEST", input.error, 400);

  const db = await getDb();
  const options = new OptionsRepository(db);
  const store = await loadStore(db, options);
  // The connection must exist: refuse to create orphan labels.
  const exists = store.tokens.some(
    (t) => t.token_type === "refresh" && connectionId(t.token_hash) === input.value.id,
  );
  if (!exists) return error("NOT_FOUND", "Connection not found.", 404);

  const labels = { ...store.labels, [input.value.id]: input.value.label };
  await options.set(LABELS_OPTIONS_KEY, labels);
  const connections = buildConnections(store.tokens, store.clients, store.users, new Date());
  const updated = mergeLabels(connections, labels).find((c) => c.id === input.value.id);
  if (!updated) return error("NOT_FOUND", "Connection not found.", 404);
  return json({ success: true, data: { connection: updated } }, 200);
};

export const DELETE: APIRoute = async ({ locals, request }) => {
  const denied = adminError({ locals, request });
  if (denied) return denied;
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const input = validateRevokeInput(parsedBody.value);
  if (!input.ok) return error("INVALID_REQUEST", input.error, 400);

  const db = await getDb();
  const options = new OptionsRepository(db);
  const store = await loadStore(db, options);
  // Id + owner + app must agree with exactly one refresh row.
  const hash = findRefreshHash(store.tokens, input.value.id, input.value.userId, input.value.clientId);
  if (hash === null) return error("NOT_FOUND", "Connection not found.", 404);

  await revokeByHashes(db, [hash]);
  await removeLabels(options, store.labels, [input.value.id]);
  return json({ success: true, data: { revoked: input.value.id } }, 200);
};

export const POST: APIRoute = async ({ locals, request }) => {
  const denied = adminError({ locals, request });
  if (denied) return denied;
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const input = validateRevokeAllInput(parsedBody.value);
  if (!input.ok) return error("INVALID_REQUEST", input.error, 400);

  const db = await getDb();
  const options = new OptionsRepository(db);
  const store = await loadStore(db, options);
  const hashes = [
    ...new Set(input.value.clientIds.flatMap((cid) => refreshHashesForClient(store.tokens, cid))),
  ];
  if (hashes.length === 0) {
    return error("NOT_FOUND", "No connections found for this app.", 404);
  }
  const revoked = await revokeByHashes(db, hashes);
  const ids = hashes.map((h) => connectionId(h));
  await removeLabels(options, store.labels, ids);
  return json({ success: true, data: { revoked, ids } }, 200);
};
