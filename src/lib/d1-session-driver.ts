/**
 * Astro session driver backed by D1 instead of Workers KV.
 *
 * Why: KV is eventually consistent. The OAuth callback writes the session
 * in one colo and redirects to /_emdash/admin; that next request can land
 * in another colo and miss the just-written session for up to ~60s, so
 * EmDash middleware bounces back to the login page. It looks like login
 * succeeded then "stuck" on auth, intermittently, on every fresh login
 * (hello@ author, staging, 2026-12-16). D1 reads without a session
 * bookmark go to the primary and are strongly consistent, so
 * read-after-write always sees the session.
 *
 * EmDash docs (deployment/secrets, guides/authentication): sessions use
 * Astro's session store; on Cloudflare the adapter defaults to KV, and a
 * custom session driver can be configured in astro.config. This is that
 * driver. The cookie still carries only Astro's opaque session ID.
 *
 * Lifetime (Henry, 2026-12-16: sliding with a hard cap):
 * - Idle window 14 days, sliding: activity refreshes the row expiry to
 *   now + 14 days, but only once less than half the window remains, so
 *   an active member does not pay a D1 write on every request. A session
 *   unused past its (refreshed) expiry is dead.
 * - Hard cap 90 days from creation (login/regenerate): no amount of
 *   activity extends a session past it; the member signs in again.
 * Astro only reissues the cookie and entry expiry on set/regenerate, so
 * astro.config sets session.ttl and cookie maxAge to the hard cap and
 * this driver enforces the idle window. All three numbers live in
 * astro.config.mjs; change them together.
 *
 * The session ID is a bearer credential, so D1 stores only its SHA-256
 * hash, same as OAuth/guest/confirmation tokens elsewhere in the system.
 * A leaked backup or table read yields no usable cookie.
 *
 * Switching stores invalidates existing KV sessions once: everyone signs
 * in again after deploy. That is intentional and one-time.
 */

export interface D1SessionDb {
	prepare(sql: string): {
		bind(...values: unknown[]): {
			first<T = Record<string, unknown>>(): Promise<T | null>;
			run(): Promise<unknown>;
		};
		run(): Promise<unknown>;
	};
}

export interface D1SessionDriverOptions {
	/**
	 * D1 binding name in wrangler.jsonc. Default "DB".
	 *
	 * Deliberately NOT named `binding`: the Cloudflare adapter injects
	 * the SESSION KV namespace object into a `binding` option on every
	 * request (meant for its own KV session driver), which overwrote
	 * our "DB" string and made every fresh login fail resolving
	 * env["[object KvNamespace]"] (2026-12-17). This driver never reads
	 * a `binding` option, string or otherwise; `d1Binding` cannot
	 * collide with the adapter.
	 */
	d1Binding?: string;
	/** Idle window in seconds; activity slides expiry within the hard cap. */
	idleTtl?: number;
	/** Absolute cap in seconds from creation; activity never extends past it. */
	hardCapTtl?: number;
	/** Clock override for tests. */
	now?: () => number;
}

/** Resolve the D1 binding name; anything non-string falls back to "DB". */
function resolveD1Binding(options: D1SessionDriverOptions): string {
	return typeof options.d1Binding === "string" && options.d1Binding
		? options.d1Binding
		: "DB";
}

// B0 temporary auth-bounce diagnostics (contract B0, remove in B5).
// Outcome categories + duration + data length only. NEVER the session
// ID, its hash, or session data: the ID is a bearer credential.
// Duration matters: EmDash resolveSessionUser fails closed after a
// 3s timeout, so a hit slower than that still bounces as anonymous.
function b0Log(stage: string, fields: Record<string, unknown>): void {
	console.log(`[b0-auth] ${stage} ${JSON.stringify(fields)}`);
}

const TABLE = "astro_sessions";
const DEFAULT_IDLE_TTL_SECONDS = 1209600; // 14 days
const DEFAULT_HARD_CAP_TTL_SECONDS = 7776000; // 90 days

async function hashKey(key: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function createD1SessionDriver(
	getDb: () => Promise<D1SessionDb>,
	options: D1SessionDriverOptions = {},
) {
	const d1Binding = resolveD1Binding(options);
	// Normalized copy: drops anything the adapter injected (its SESSION
	// KV object under a `binding` key) so it is never read or carried.
	const driverOptions: D1SessionDriverOptions = {
		d1Binding,
		idleTtl: options.idleTtl,
		hardCapTtl: options.hardCapTtl,
		now: options.now,
	};
	const idleMs = (options.idleTtl ?? DEFAULT_IDLE_TTL_SECONDS) * 1000;
	const hardCapMs = (options.hardCapTtl ?? DEFAULT_HARD_CAP_TTL_SECONDS) * 1000;
	const now = options.now ?? Date.now;
	let tableReady: Promise<void> | undefined;

	async function db(): Promise<D1SessionDb> {
		const database = await getDb();
		if (!database) {
			throw new Error(
				`D1 session driver: d1Binding "${d1Binding}" is not available`,
			);
		}
		tableReady ??= (async () => {
			await database
				.prepare(
					`CREATE TABLE IF NOT EXISTS ${TABLE} (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, hard_expires_at INTEGER NOT NULL)`,
				)
				.run();
			// A table created by the pre-hash prototype lacks the cap columns;
			// its plaintext-id rows are unreachable by hashed lookup and are
			// removed by expiry cleanup. Adding columns is idempotent here.
			for (const column of ["created_at", "hard_expires_at"]) {
				await database
					.prepare(`ALTER TABLE ${TABLE} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`)
					.run()
					.catch(() => undefined);
			}
			await database
				.prepare(`CREATE INDEX IF NOT EXISTS ${TABLE}_expires_at ON ${TABLE} (expires_at)`)
				.run();
		})().catch((err) => {
			tableReady = undefined;
			throw err;
		});
		await tableReady;
		return database;
	}

	async function removeByHash(database: D1SessionDb, id: string): Promise<void> {
		await database.prepare(`DELETE FROM ${TABLE} WHERE id = ?`).bind(id).run();
	}

	// Closure functions, never `this`: unstorage (Astro session storage)
	// calls driver methods unbound -- asyncCall(driver.setItem, ...) --
	// so any this-method call inside a driver method is undefined at
	// runtime and every fresh login 404s in persist (2026-12-17,
	// hello@: "Cannot read properties of undefined (reading
	// 'setItemInner')"). Direct driver.setItem() calls in tests kept
	// the receiver bound and hid it; login-loop.test.ts now simulates
	// the unbound unstorage call.
	async function getItem(key: string): Promise<string | null> {
		const started = Date.now();
		try {
			return await getItemInner(key, started);
		} catch (err) {
			b0Log("driver-get", {
				result: "error", ms: Date.now() - started,
				error: err instanceof Error ? err.name : "unknown",
			});
			throw err;
		}
	}

	async function getItemInner(key: string, started: number): Promise<string | null> {
		const database = await db();
		const id = await hashKey(key);
		const row = await database
			.prepare(`SELECT data, expires_at, hard_expires_at FROM ${TABLE} WHERE id = ?`)
			.bind(id)
			.first<{ data: string; expires_at: number; hard_expires_at: number }>();
		if (!row) {
			b0Log("driver-get", { result: "miss", ms: Date.now() - started });
			return null;
		}
		const at = now();
		if (row.expires_at <= at || row.hard_expires_at <= at) {
			b0Log("driver-get", {
				result: row.hard_expires_at <= at ? "expired-hard" : "expired-idle",
				ms: Date.now() - started,
			});
			await removeByHash(database, id).catch(() => undefined);
			return null;
		}
		// Sliding refresh, throttled to when less than half the idle
		// window remains; never past the hard cap.
		if (row.expires_at - at < idleMs / 2) {
			const refreshed = Math.min(at + idleMs, row.hard_expires_at);
			if (refreshed > row.expires_at) {
				await database
					.prepare(`UPDATE ${TABLE} SET expires_at = ? WHERE id = ?`)
					.bind(refreshed, id)
					.run()
					.catch(() => undefined);
			}
		}
		b0Log("driver-get", {
			result: "hit", ms: Date.now() - started, data_len: row.data.length,
		});
		return row.data;
	}

	async function setItem(key: string, value: string): Promise<void> {
		const started = Date.now();
		try {
			await setItemInner(key, value);
			b0Log("driver-set", { result: "ok", ms: Date.now() - started, data_len: value.length });
		} catch (err) {
			b0Log("driver-set", {
				result: "error", ms: Date.now() - started,
				error: err instanceof Error ? err.name : "unknown",
			});
			throw err;
		}
	}

	async function setItemInner(key: string, value: string): Promise<void> {
		const database = await db();
		const id = await hashKey(key);
		const at = now();
		const hardExpires = at + hardCapMs;
		const expires = Math.min(at + idleMs, hardExpires);
		// Overwrite keeps the original creation/hard cap (a write is not
		// a new login); only an already hard-expired row starts a new
		// window, which in practice means a fresh regenerate/login ID.
		await database
			.prepare(
				`INSERT INTO ${TABLE} (id, data, created_at, expires_at, hard_expires_at) VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT(id) DO UPDATE SET
					data = excluded.data,
					created_at = CASE WHEN ${TABLE}.hard_expires_at <= ? THEN excluded.created_at ELSE ${TABLE}.created_at END,
					hard_expires_at = CASE WHEN ${TABLE}.hard_expires_at <= ? THEN excluded.hard_expires_at ELSE ${TABLE}.hard_expires_at END,
					expires_at = CASE WHEN ${TABLE}.hard_expires_at <= ? THEN excluded.expires_at ELSE MIN(excluded.expires_at, ${TABLE}.hard_expires_at) END`,
			)
			.bind(id, value, at, expires, hardExpires, at, at, at)
			.run();
		// Bounded, indexed cleanup on writes only, so expired rows never
		// accumulate the way the old KV namespace did (148 keys, no
		// expiration) and login never scans the table.
		await database
			.prepare(
				`DELETE FROM ${TABLE} WHERE id IN (SELECT id FROM ${TABLE} WHERE expires_at <= ? LIMIT 100)`,
			)
			.bind(at)
			.run()
			.catch(() => undefined);
	}
	return {
		name: "d1-session",
		options: driverOptions,
		async hasItem(key: string): Promise<boolean> {
			return (await getItem(key)) != null;
		},
		getItem,
		setItem,
		async removeItem(key: string): Promise<void> {
			const database = await db();
			await removeByHash(database, await hashKey(key));
		},
		async getKeys(): Promise<string[]> {
			// Astro overrides this as unused; hashed IDs are not enumerable
			// credentials and are never listed.
			return [];
		},
		async clear(): Promise<void> {
			// Mass-deleting every member session must never happen through a
			// generic storage call. Logout/regenerate use removeItem.
			throw new Error("D1 session driver: clear() is not supported");
		},
	};
}

/**
 * Astro session driver factory (session.driver.entrypoint default export).
 * The D1 binding is resolved lazily per operation: a top-level
 * `cloudflare:workers` import breaks Astro's prerender environment.
 * `getEnv` is a test seam (like the `now` clock override); Astro calls
 * this with options only. Any `binding` key the Cloudflare adapter
 * injected into options (the SESSION KV object) is ignored entirely.
 */
export default function d1SessionDriver(
	options: D1SessionDriverOptions = {},
	getEnv: () => Promise<Record<string, unknown>> = async () => {
		const { env } = await import("cloudflare:workers");
		return env as unknown as Record<string, unknown>;
	},
) {
	const d1Binding = resolveD1Binding(options);
	return createD1SessionDriver(async () => {
		const env = await getEnv();
		return env[d1Binding] as D1SessionDb;
	}, options);
}
