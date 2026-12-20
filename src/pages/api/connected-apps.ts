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
import { apiFail, apiOk, csrfGuard } from "../../lib/api";
import { clampLimit, pageMeta } from "../../lib/pagination";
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

const json = (data: unknown, status: number): Response => apiOk(data, status);
const error = (code: string, message: string, status: number): Response =>
  apiFail(message, status, { code });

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
  return csrfGuard(request);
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

// Pagination phase 3: no selectAll() over three tables. Every query
// names its columns, orders stably (created_at, token_hash), and is
// bounded: GET serves one page of connections (exact total beside
// it) and hydrates only that page's access rows/clients/users;
// mutations scan refresh rows in ordered chunks until exhausted —
// bounded per query, never silently capped, so revoke-all and the
// rename existence check stay exact at any table size.
const TOKEN_COLUMNS = [
  "token_hash", "token_type", "user_id", "scopes", "client_type",
  "client_id", "expires_at", "refresh_token_hash", "created_at",
] as const;
const SCAN_CHUNK = 500;

type TokenDbRow = {
  token_hash: string; token_type: string; user_id: string;
  scopes: string; client_type: string; client_id: string | null;
  expires_at: string; refresh_token_hash: string | null;
  created_at: string | null;
};
const toTokenRow = (t: TokenDbRow): TokenRow => ({
  token_hash: t.token_hash,
  token_type: t.token_type,
  user_id: t.user_id,
  scopes: t.scopes,
  client_type: t.client_type,
  client_id: t.client_id,
  expires_at: t.expires_at,
  refresh_token_hash: t.refresh_token_hash,
  created_at: t.created_at ?? null,
});

/** One bounded, stably ordered page of refresh rows. */
async function refreshPage(
  db: Db, limit: number, offset: number,
  filter?: (q: any) => any,
): Promise<TokenRow[]> {
  let q = db.selectFrom("_emdash_oauth_tokens")
    .select([...TOKEN_COLUMNS])
    .where("token_type", "=", "refresh");
  if (filter) q = filter(q);
  const rows = await q
    .orderBy("created_at", "desc")
    .orderBy("token_hash", "desc")
    .limit(limit)
    .offset(offset)
    .execute();
  return rows.map(toTokenRow);
}

/** All refresh rows matching a filter, chunk by chunk. */
async function scanRefresh(
  db: Db, filter?: (q: any) => any,
): Promise<TokenRow[]> {
  const out: TokenRow[] = [];
  for (let offset = 0; ; offset += SCAN_CHUNK) {
    const chunk = await refreshPage(db, SCAN_CHUNK, offset, filter);
    out.push(...chunk);
    if (chunk.length < SCAN_CHUNK) return out;
  }
}

/** Clients/users for exactly the rows being shown — never whole tables. */
async function hydrate(
  db: Db, refresh: TokenRow[],
): Promise<{ tokens: TokenRow[]; clients: ClientRow[]; users: UserRow[] }> {
  const hashes = refresh.map((t) => t.token_hash);
  const clientIds = [...new Set(
    refresh.map((t) => t.client_id).filter((v): v is string => !!v))];
  const userIds = [...new Set(refresh.map((t) => t.user_id))];
  // Access rows only feed "last renewed"; scan them in bounded
  // chunks too so a busy connection never loses its latest row
  // to a silent cap.
  const scanAccess = async (): Promise<TokenDbRow[]> => {
    const out: TokenDbRow[] = [];
    // Hash batches of 50 keep the IN list inside D1's variable
    // limit; offset chunks keep each query bounded.
    for (let h = 0; h < hashes.length; h += 50) {
      const batch = hashes.slice(h, h + 50);
      for (let offset = 0; ; offset += SCAN_CHUNK) {
        const chunk = await db.selectFrom("_emdash_oauth_tokens")
          .select([...TOKEN_COLUMNS])
          .where("token_type", "=", "access")
          .where("refresh_token_hash", "in", batch)
          .orderBy("created_at", "desc").orderBy("token_hash", "desc")
          .limit(SCAN_CHUNK).offset(offset).execute();
        out.push(...chunk);
        if (chunk.length < SCAN_CHUNK) break;
      }
    }
    return out;
  };
  const [access, clients, users] = await Promise.all([
    scanAccess(),
    clientIds.length
      ? db.selectFrom("_emdash_oauth_clients").select(["id", "name"])
          .where("id", "in", clientIds).orderBy("id", "asc")
          .limit(clientIds.length).execute()
      : Promise.resolve([] as ClientRow[]),
    userIds.length
      ? db.selectFrom("users").select(["id", "email", "name"])
          .where("id", "in", userIds).orderBy("id", "asc")
          .limit(userIds.length).execute()
      : Promise.resolve([] as { id: string; email: string | null; name: string | null }[]),
  ]);
  return {
    tokens: [...refresh, ...access.map(toTokenRow)],
    clients: clients.map((c) => ({ id: c.id, name: c.name })),
    users: users.map((u) => ({ id: u.id, email: u.email ?? null, name: u.name ?? null })),
  };
}

/** Delete refresh rows plus their access rows. Returns refresh rows
 *  removed. Chunked so a large revoke-all stays inside D1's bound
 *  variable limit instead of failing on one giant IN list. */
async function revokeByHashes(db: Db, hashes: string[]): Promise<number> {
  let removed = 0;
  for (let i = 0; i < hashes.length; i += 50) {
    const chunk = hashes.slice(i, i + 50);
    const res = await db
      .deleteFrom("_emdash_oauth_tokens")
      .where("token_hash", "in", chunk)
      .where("token_type", "=", "refresh")
      .executeTakeFirst();
    removed += Number(res.numDeletedRows ?? 0);
    await db
      .deleteFrom("_emdash_oauth_tokens")
      .where("refresh_token_hash", "in", chunk)
      .where("token_type", "=", "access")
      .executeTakeFirst();
  }
  return removed;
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
  const options = new OptionsRepository(db);
  const params = new URL(request.url).searchParams;
  const perPage = clampLimit(params.get("page_size"), { default: 50, max: 50 });
  const countRow = await db.selectFrom("_emdash_oauth_tokens")
    .select((eb) => eb.fn.countAll<number>().as("n"))
    .where("token_type", "=", "refresh")
    .executeTakeFirst();
  const meta = pageMeta(Number(countRow?.n ?? 0), params.get("page") ?? 1, perPage);
  const refresh = await refreshPage(db, meta.perPage, meta.offset);
  const [store, labels] = await Promise.all([
    hydrate(db, refresh),
    options.get(LABELS_OPTIONS_KEY).then(asLabels),
  ]);
  const connections = buildConnections(store.tokens, store.clients, store.users, new Date());
  const groups = groupByAccount(mergeLabels(connections, labels));
  // groups shape unchanged; page meta beside it is additive, so the
  // admin page keeps working and can now say "page N of M · T".
  return json({
    groups,
    total: meta.total, page: meta.page, pages: meta.pages,
    per_page: meta.perPage, has_next: meta.hasNext,
  }, 200);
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
  // The connection must exist: refuse to create orphan labels.
  // Chunked scan (bounded per query) so the check stays exact
  // however many connections exist.
  const matches = (await scanRefresh(db))
    .filter((t) => connectionId(t.token_hash) === input.value.id);
  if (!matches.length) return error("NOT_FOUND", "Connection not found.", 404);

  const saved = asLabels(await options.get(LABELS_OPTIONS_KEY));
  const labels = { ...saved, [input.value.id]: input.value.label };
  await options.set(LABELS_OPTIONS_KEY, labels);
  const store = await hydrate(db, matches);
  const connections = buildConnections(store.tokens, store.clients, store.users, new Date());
  const updated = mergeLabels(connections, labels).find((c) => c.id === input.value.id);
  if (!updated) return error("NOT_FOUND", "Connection not found.", 404);
  return json({ connection: updated }, 200);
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
  // Targeted scan: only this owner's refresh rows can match.
  const candidates = await scanRefresh(db,
    (q) => q.where("user_id", "=", input.value.userId));
  // Id + owner + app must agree with exactly one refresh row.
  const hash = findRefreshHash(candidates, input.value.id, input.value.userId, input.value.clientId);
  if (hash === null) return error("NOT_FOUND", "Connection not found.", 404);

  await revokeByHashes(db, [hash]);
  await removeLabels(options, asLabels(await options.get(LABELS_OPTIONS_KEY)), [input.value.id]);
  return json({ revoked: input.value.id }, 200);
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
  // Targeted scan per client id (null = EmDash CLI rows); chunked,
  // so revoke-all removes every match, not the first page of them.
  const perClient = await Promise.all(input.value.clientIds.map((cid) =>
    scanRefresh(db, (q) => cid === null
      ? q.where("client_id", "is", null)
      : q.where("client_id", "=", cid))));
  const tokens = perClient.flat();
  const hashes = [
    ...new Set(input.value.clientIds.flatMap((cid) => refreshHashesForClient(tokens, cid))),
  ];
  if (hashes.length === 0) {
    return error("NOT_FOUND", "No connections found for this app.", 404);
  }
  const revoked = await revokeByHashes(db, hashes);
  const ids = hashes.map((h) => connectionId(h));
  await removeLabels(options, asLabels(await options.get(LABELS_OPTIONS_KEY)), ids);
  return json({ revoked, ids }, 200);
};
