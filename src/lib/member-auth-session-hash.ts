/**
 * Session-token hashing at rest for the Better Auth member door.
 *
 * Contract: sdq-refactor-tahap2-actorcontext-capability-contract.md §1.2
 * option B (Henry 2026-12-17: sliding 14d, token secured best practice,
 * no assumptions). Better Auth 1.7.30 has no native option to hash the
 * session token at rest (verified in the installed package: hashing
 * options exist for verification identifiers and OAuth tokens only),
 * and `databaseHooks` has create/update/delete hooks but no read hook,
 * so a hook cannot hash the lookup side.
 *
 * The seam used here is the documented adapter-factory slot:
 * `BetterAuthOptions.database` accepts a `DBAdapterInstance`
 * (@better-auth/core/dist/types/init-options.d.mts; resolved in
 * better-auth/dist/db/adapter-base.mjs: `typeof options.database ===
 * "function"`). The inner adapter is the exact Kysely/D1 adapter Better
 * Auth would have built itself for the raw D1 binding
 * (better-auth/dist/db/adapter-kysely.mjs calls createKyselyAdapter +
 * kyselyAdapter from @better-auth/kysely-adapter, pinned 1.7.30 as a
 * direct dependency so this import never relies on hoisting). This
 * wrapper only rewrites the `session.token` field on its way through:
 *
 *   write  (create / update data):  token -> sha256(token) hex
 *   lookup (where token = / in / != / not_in): same transform
 *   result rows: token restored to the original when this request has
 *     seen it, so Better Auth keeps signing the cookie with the
 *     original token and its internal comparisons keep working
 *     (sliding refresh re-sets the cookie from the updated row's token:
 *     api/routes/session.mjs setSessionCookie(updatedSession)).
 *
 * Stored form is bare SHA-256 hex (64 chars). Better Auth session
 * tokens are generateId(32) over [a-zA-Z0-9]
 * (@better-auth/core/dist/utils/id.mjs), so a 64-char hex value in a
 * token where-clause can only be the stored form — that is how
 * revoke-by-listed-token works: list-sessions returns the stored hash
 * (the original is unrecoverable, by design), and passing it back to
 * revoke-session / deleteSession matches the row unchanged. This does
 * not make the hash a credential: the cookie is HMAC-signed with
 * BETTER_AUTH_SECRET, so a database leak alone still cannot forge a
 * cookie, and the bearer plugin stays disabled.
 *
 * Per-request state: `seen` maps stored hash -> original token for
 * tokens this adapter instance has hashed. It is what lets
 * revoke-other-sessions work: the session middleware resolves the
 * current session first (findOne by original token), so when
 * listSessions then returns all rows, the current row's token is
 * restored and Better Auth's `token !== current` filter excludes it;
 * the other rows keep their hash and deleteSession(hash) matches via
 * the stored-form pass-through above.
 *
 * Known trade-off: Better Auth's runtime schema check is registered
 * against the inner adapter instance, so wrapping skips it (debug log
 * "Schema validation is not available for adapter ..."). Our schema is
 * the hand-written idempotent migration 0001, asserted by tests.
 * Migration generation via the Better Auth CLI is likewise unavailable
 * for adapter instances (context/init.mjs) and is not used.
 */
import type { BetterAuthOptions } from "better-auth";
import type {
	DBAdapter,
	DBAdapterInstance,
	DBTransactionAdapter,
	Where,
} from "better-auth/adapters";

const STORED_TOKEN_RE = /^[0-9a-f]{64}$/;

export async function hashSessionToken(token: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(token),
	);
	return [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

type AnyAdapter = DBAdapter | DBTransactionAdapter;
type Row = Record<string, unknown>;

/**
 * Build the `database` option for memberAuthOptions: an adapter factory
 * wrapping the D1 binding so ba_session.token only ever holds SHA-256.
 * The inner Kysely adapter is built lazily on first use because
 * createKyselyAdapter is async (dynamic dialect import) while Better
 * Auth calls the factory synchronously; every adapter method is async,
 * so the wait is invisible to callers.
 */
export function hashedSessionDatabase(db: unknown): DBAdapterInstance {
	return (options: BetterAuthOptions): DBAdapter => {
		const seen = new Map<string, string>();
		let innerPromise: Promise<DBAdapter> | null = null;
		const inner = (): Promise<DBAdapter> =>
			(innerPromise ??= (async () => {
				const { createKyselyAdapter, kyselyAdapter } = await import(
					"@better-auth/kysely-adapter"
				);
				const { kysely, databaseType, transaction } =
					await createKyselyAdapter({
						...options,
						database: db,
					} as BetterAuthOptions);
				if (!kysely)
					throw new Error(
						"member-auth: failed to initialize database adapter",
					);
				return kyselyAdapter(kysely, {
					type: databaseType || "sqlite",
					transaction,
				})(options);
			})());

		/** Hash a raw token for storage/lookup and remember the pairing. */
		const hashAndRemember = async (token: string): Promise<string> => {
			const hashed = await hashSessionToken(token);
			seen.set(hashed, token);
			return hashed;
		};

		/** Where-clause value: raw token -> hash; stored form passes through. */
		const lookupValue = async (value: unknown): Promise<unknown> => {
			if (typeof value !== "string") return value;
			if (STORED_TOKEN_RE.test(value)) return value;
			return hashAndRemember(value);
		};

		const transformWhere = async (
			model: string,
			where: Where[] | undefined,
		): Promise<Where[] | undefined> => {
			if (model !== "session" || !where) return where;
			const out: Where[] = [];
			for (const clause of where) {
				if (clause.field !== "token") {
					out.push(clause);
					continue;
				}
				const operator = clause.operator ?? "eq";
				if (
					operator !== "eq" &&
					operator !== "ne" &&
					operator !== "in" &&
					operator !== "not_in"
				)
					// Pattern/range matching on a hashed token cannot be
					// honoured; fail loud instead of silently matching
					// nothing (no Better Auth 1.7.30 path does this).
					throw new Error(
						`member-auth: unsupported session token operator "${operator}"`,
					);
				out.push({
					...clause,
					value: (Array.isArray(clause.value)
						? await Promise.all(clause.value.map(lookupValue))
						: await lookupValue(clause.value)) as Where["value"],
				});
			}
			return out;
		};

		/** Write data: a token being stored is always hashed, no pass-through. */
		const transformData = async <T extends Row>(
			model: string,
			data: T,
		): Promise<T> => {
			if (model !== "session" || typeof data?.token !== "string")
				return data;
			return { ...data, token: await hashAndRemember(data.token) };
		};

		/** Result row: restore the original token when this request saw it. */
		const restore = <T>(model: string, row: T): T => {
			if (model !== "session" || !row || typeof row !== "object")
				return row;
			const token = (row as Row).token;
			if (typeof token !== "string") return row;
			const original = seen.get(token);
			return original ? { ...(row as Row), token: original } as T : row;
		};

		const wrap = (getInner: () => Promise<AnyAdapter>): DBAdapter => ({
			// Matches the inner Kysely adapter's adapterId.
			id: "kysely",
			create: async (data) =>
				restore(
					data.model,
					await (await getInner()).create({
						...data,
						data: await transformData(data.model, data.data as Row),
					}),
				),
			findOne: async (data) =>
				restore(
					data.model,
					await (await getInner()).findOne({
						...data,
						where: (await transformWhere(data.model, data.where))!,
					}),
				),
			findMany: async (data) =>
				(
					await (await getInner()).findMany({
						...data,
						where: await transformWhere(data.model, data.where),
					})
				).map((row) => restore(data.model, row)) as never[],
			count: async (data) =>
				(await getInner()).count({
					...data,
					where: await transformWhere(data.model, data.where),
				}),
			update: async (data) =>
				restore(
					data.model,
					await (await getInner()).update({
						...data,
						where: (await transformWhere(data.model, data.where))!,
						update: await transformData(data.model, data.update),
					}),
				),
			updateMany: async (data) =>
				(await getInner()).updateMany({
					...data,
					where: (await transformWhere(data.model, data.where))!,
					update: await transformData(data.model, data.update),
				}),
			delete: async (data) =>
				(await getInner()).delete({
					...data,
					where: (await transformWhere(data.model, data.where))!,
				}),
			deleteMany: async (data) =>
				(await getInner()).deleteMany({
					...data,
					where: (await transformWhere(data.model, data.where))!,
				}),
			consumeOne: async (data) =>
				restore(
					data.model,
					await (await getInner()).consumeOne({
						...data,
						where: (await transformWhere(data.model, data.where))!,
					}),
				),
			incrementOne: async (data) =>
				restore(
					data.model,
					await (await getInner()).incrementOne({
						...data,
						where: (await transformWhere(data.model, data.where))!,
						...(data.set
							? { set: await transformData(data.model, data.set as Row) }
							: {}),
					}),
				),
			transaction: async (callback) =>
				(await inner()).transaction((trx) =>
					callback(wrap(async () => trx)),
				),
		});

		return wrap(inner);
	};
}
