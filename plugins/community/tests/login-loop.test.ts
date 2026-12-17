// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import d1SessionDriver, {
	createD1SessionDriver,
	type D1SessionDb,
} from "../../../src/lib/d1-session-driver";

/**
 * Login loop 2026-12-16: Astro sessions lived in Workers KV (eventually
 * consistent), so the session written by the OAuth callback could be
 * invisible to the very next /_emdash/admin request in another colo and
 * EmDash bounced back to the login page. Sessions now live in D1
 * (strongly consistent), keyed by SHA-256(session ID), idle 14 days
 * sliding with a 90-day hard cap (Henry 2026-12-16). These tests lock
 * the driver behaviour and the config that wires it, plus the pinned
 * SESSION binding + staging logs. S0 (2026-12-17): the driver option
 * is `d1Binding`, never `binding` -- the Cloudflare adapter injects
 * the SESSION KV object into a `binding` option per request, which
 * broke every fresh login; the injection is simulated below.
 * 2026-12-17 (hello@, staging logs): B0 diagnostics refactored the
 * driver to this.getItemInner/this.setItemInner, but unstorage calls
 * driver methods UNBOUND (asyncCall(driver.setItem, ...)), so persist
 * threw "Cannot read properties of undefined (reading
 * 'setItemInner')" and the OAuth callback 404'd after last_login_at
 * updated, with no session row written. Driver methods are closures
 * now; the unbound call is simulated below.
 */

const DAY = 24 * 60 * 60 * 1000;

function fakeD1() {
	const rows = new Map<
		string,
		{ data: string; created_at: number; expires_at: number; hard_expires_at: number }
	>();
	const sqls: string[] = [];
	const db: D1SessionDb = {
		prepare(sql: string) {
			sqls.push(sql);
			return {
				bind(...values: unknown[]) {
					return {
						async first<T>() {
							const row = rows.get(values[0] as string);
							return (row ?? null) as T | null;
						},
						async run() {
							if (sql.startsWith("INSERT")) {
								const [id, data, created, expires, hard, at] = values as [
									string, string, number, number, number, number,
								];
								const old = rows.get(id);
								if (!old || old.hard_expires_at <= at) {
									rows.set(id, {
										data, created_at: created,
										expires_at: expires, hard_expires_at: hard,
									});
								} else {
									rows.set(id, {
										...old, data,
										expires_at: Math.min(expires, old.hard_expires_at),
									});
								}
							} else if (sql.startsWith("UPDATE")) {
								const row = rows.get(values[1] as string);
								if (row) row.expires_at = values[0] as number;
							} else if (sql.includes("LIMIT 100")) {
								let n = 0;
								for (const [id, row] of rows) {
									if (row.expires_at <= (values[0] as number) && n++ < 100) {
										rows.delete(id);
									}
								}
							} else if (sql.startsWith("DELETE")) {
								rows.delete(values[0] as string);
							}
							return {};
						},
					};
				},
				async run() {
					return {};
				},
			};
		},
	};
	return { db, rows, sqls };
}

function clock(start = 1_700_000_000_000) {
	let at = start;
	return { now: () => at, advance: (ms: number) => (at += ms), start };
}

describe("D1 session driver", () => {
	test("read-after-write sees the session immediately (the login-loop fix)", async () => {
		const { db } = fakeD1();
		const driver = createD1SessionDriver(async () => db);
		await driver.setItem("sess-1", '[{"user":1}]');
		expect(await driver.getItem("sess-1")).toBe('[{"user":1}]');
		expect(await driver.hasItem("sess-1")).toBe(true);
	});

	test("D1 stores only the SHA-256 hash of the session ID, never plaintext", async () => {
		const { db, rows } = fakeD1();
		const driver = createD1SessionDriver(async () => db);
		await driver.setItem("sess-secret-id", "a");
		const [storedId] = [...rows.keys()];
		expect(storedId).not.toBe("sess-secret-id");
		expect(storedId).toMatch(/^[0-9a-f]{64}$/);
		expect(await driver.getItem("sess-secret-id")).toBe("a");
		await driver.removeItem("sess-secret-id");
		expect(rows.size).toBe(0);
	});

	test("idle 14 days sliding: activity refreshes expiry, inactivity kills", async () => {
		const { db, rows } = fakeD1();
		const c = clock();
		const driver = createD1SessionDriver(async () => db, { now: c.now });
		await driver.setItem("sess-1", "a");
		const [row] = [...rows.values()];
		expect(row.expires_at).toBe(c.start + 14 * DAY);
		expect(row.hard_expires_at).toBe(c.start + 90 * DAY);
		// Activity at day 10 (less than half the window left) slides to day 24.
		c.advance(10 * DAY);
		expect(await driver.getItem("sess-1")).toBe("a");
		expect(row.expires_at).toBe(c.start + 24 * DAY);
		// No activity for the full idle window after that: dead and removed.
		c.advance(14 * DAY + 1);
		expect(await driver.getItem("sess-1")).toBeNull();
		expect(rows.size).toBe(0);
	});

	test("hard cap 90 days: constant activity never extends past it", async () => {
		const { db, rows } = fakeD1();
		const c = clock();
		const driver = createD1SessionDriver(async () => db, { now: c.now });
		await driver.setItem("sess-1", "a");
		const [row] = [...rows.values()];
		for (let day = 10; day <= 80; day += 10) {
			c.advance(10 * DAY);
			expect(await driver.getItem("sess-1")).toBe("a");
		}
		c.advance(9 * DAY); // day 89, still alive, refresh clamps to cap
		expect(await driver.getItem("sess-1")).toBe("a");
		expect(row.expires_at).toBe(c.start + 90 * DAY);
		c.advance(DAY + 1); // past the hard cap despite activity yesterday
		expect(await driver.getItem("sess-1")).toBeNull();
		expect(rows.size).toBe(0);
	});

	test("overwrite keeps creation and hard cap; one row", async () => {
		const { db, rows } = fakeD1();
		const c = clock();
		const driver = createD1SessionDriver(async () => db, { now: c.now });
		await driver.setItem("sess-1", "a");
		c.advance(5 * DAY);
		await driver.setItem("sess-1", "b");
		expect(rows.size).toBe(1);
		const [row] = [...rows.values()];
		expect(row.data).toBe("b");
		expect(row.created_at).toBe(c.start);
		expect(row.hard_expires_at).toBe(c.start + 90 * DAY);
	});

	test("cleanup is indexed, bounded, and only removes expired rows", async () => {
		const { db, rows, sqls } = fakeD1();
		const c = clock();
		const driver = createD1SessionDriver(async () => db, { now: c.now });
		await driver.setItem("sess-old", "x");
		c.advance(15 * DAY);
		await driver.setItem("sess-new", "y"); // write triggers cleanup
		expect(rows.size).toBe(1);
		expect(await driver.getItem("sess-new")).toBe("y");
		expect(sqls.some((s) => s.includes("CREATE INDEX IF NOT EXISTS"))).toBe(true);
		expect(sqls.some((s) => s.includes("LIMIT 100"))).toBe(true);
	});

	test("removeItem destroys the session (logout/regenerate)", async () => {
		const { db } = fakeD1();
		const driver = createD1SessionDriver(async () => db);
		await driver.setItem("sess-1", "a");
		await driver.removeItem("sess-1");
		expect(await driver.getItem("sess-1")).toBeNull();
	});

	test("clear() refuses mass deletion", async () => {
		const { db, rows } = fakeD1();
		const driver = createD1SessionDriver(async () => db);
		await driver.setItem("sess-1", "a");
		await expect(driver.clear()).rejects.toThrow(/not supported/);
		expect(rows.size).toBe(1);
	});

	test("missing binding fails loudly, never silently unauthenticated", async () => {
		const driver = createD1SessionDriver(async () => undefined as never);
		await expect(driver.getItem("sess-1")).rejects.toThrow(/d1Binding "DB"/);
	});

	test("unstorage calls driver methods unbound: no this, persist works", async () => {
		// Astro session storage wraps the driver in unstorage, which
		// invokes asyncCall(driver.setItem, key, value) -- the method
		// reference alone, receiver undefined. Simulate exactly that:
		// destructure every method and call it bare, as persist does
		// after session.regenerate() + set() in the OAuth callback.
		const { db, rows } = fakeD1();
		const driver = createD1SessionDriver(async () => db);
		const { getItem, setItem, hasItem, removeItem } = driver;
		await setItem("sess-1", '[{"user":1}]');
		expect(rows.size).toBe(1);
		expect(await getItem("sess-1")).toBe('[{"user":1}]');
		expect(await hasItem("sess-1")).toBe(true);
		await removeItem("sess-1");
		expect(await getItem("sess-1")).toBeNull();
		// And the source must never reintroduce a this-method call.
		const driverSource = readFileSync(
			new URL("../../../src/lib/d1-session-driver.ts", import.meta.url),
			"utf8",
		);
		expect(driverSource).not.toMatch(/this\.(getItem|setItem|hasItem|removeItem)/);
	});

	test("adapter injection: non-string binding (SESSION KV) ignored, d1Binding resolves D1", async () => {
		// 2026-12-17 root cause: the Cloudflare adapter does
		// Object.assign(sessionConfig.options, { binding: env.SESSION })
		// on every request, meant for its own KV driver. When our option
		// was also named `binding`, the factory resolved
		// env["[object KvNamespace]"] and every fresh login 404'd.
		// Simulate exactly that injected options shape through the
		// default-export factory Astro calls.
		const { db, rows } = fakeD1();
		const sessionKv = {
			get: async () => null,
			put: async () => undefined,
			[Symbol.toStringTag]: "KvNamespace",
		};
		const injected = {
			binding: sessionKv,
			d1Binding: "DB",
			idleTtl: 1209600,
			hardCapTtl: 7776000,
		};
		const driver = d1SessionDriver(
			injected as never,
			async () => ({ DB: db, SESSION: sessionKv }),
		);
		await driver.setItem("sess-1", '[{"user":1}]');
		expect(await driver.getItem("sess-1")).toBe('[{"user":1}]');
		expect(rows.size).toBe(1);
		// The injected KV object is dropped, never read or carried.
		expect(driver.options.d1Binding).toBe("DB");
		expect("binding" in driver.options).toBe(false);

		// A string `binding` is ignored too: the driver reads d1Binding
		// only, so nothing can redirect it at the SESSION KV namespace.
		const redirected = d1SessionDriver(
			{ binding: "SESSION", d1Binding: "DB" } as never,
			async () => ({ DB: db, SESSION: sessionKv }),
		);
		expect(await redirected.getItem("sess-1")).toBe('[{"user":1}]');
	});
});

describe("login-loop config guards", () => {
	const astro = readFileSync(new URL("../../../astro.config.mjs", import.meta.url), "utf8");
	const wrangler = readFileSync(new URL("../../../wrangler.jsonc", import.meta.url), "utf8");

	test("astro session uses the D1 driver, idle 14d sliding, hard cap 90d", () => {
		expect(astro).toContain("d1-session-driver.ts");
		expect(astro).toContain(
			'config: { d1Binding: "DB", idleTtl: 1209600, hardCapTtl: 7776000 }',
		);
		// Session-driver config only: a `binding` option there is what the
		// adapter overwrites with the SESSION KV object. The EmDash
		// database config below legitimately keeps its own binding: "DB".
		expect(astro).not.toContain('config: { binding: "DB"');
		expect(astro).toContain('database: d1({ binding: "DB"');
		// The driver must never read the adapter-injected option.
		const driverSource = readFileSync(
			new URL("../../../src/lib/d1-session-driver.ts", import.meta.url),
			"utf8",
		);
		expect(driverSource).not.toContain("options.binding");
		expect(driverSource).toContain("options.d1Binding");
		expect(astro.match(/ttl: 7776000/g)).toHaveLength(1);
		expect(astro.match(/cookie: \{ maxAge: 7776000 \}/g)).toHaveLength(1);
		// No cookie domain/name override: __Host- host-only guarantee stands.
		expect(astro).not.toMatch(/cookie: \{[^}]*domain/);
	});

	test("SESSION KV binding pinned in staging + production (no silent rebind)", () => {
		expect(wrangler).toContain('"binding": "SESSION", "id": "4c0571a58bb34bf594be6b3dd35f6de1"');
		expect(wrangler).toContain('"binding": "SESSION", "id": "663869ef2d97485197c8dfa473371b7c"');
	});

	test("observability/logs enabled on staging as well as production", () => {
		expect(wrangler.match(/"observability"/g)?.length).toBe(3);
	});

	test("B0 bounce diagnostics log categories only, never cookie/session values", () => {
		// Temporary (contract B0, removed in B5): middleware logs cookie
		// presence + user/role/disabled + status; driver logs get/set
		// outcome + duration. Neither may log a cookie value, session
		// ID/hash, or session data.
		const middleware = readFileSync(
			new URL("../../../src/middleware.ts", import.meta.url), "utf8");
		const driver = readFileSync(
			new URL("../../../src/lib/d1-session-driver.ts", import.meta.url), "utf8");
		expect(middleware).toContain("[b0-auth]");
		expect(middleware).toContain('b0Log("middleware-in"');
		expect(middleware).toContain('session_cookie: context.cookies.get("astro-session") ? "present" : "absent"');
		expect(driver).toContain('"driver-get"');
		expect(driver).toContain('"driver-set"');
		for (const source of [middleware, driver]) {
			for (const line of source.split("\n").filter((l) => l.includes("b0Log(") && !l.includes("function b0Log"))) {
				// Fingerprint prefixes (b0Fingerprint) are allowed: 8 hex
				// chars match presented-vs-outgoing, never usable raw.
				if (line.includes("b0Fingerprint")) continue;
				expect(line).not.toMatch(/\.value|cookieValue|headers\.get\("cookie"\)/i);
			}
		}
		expect(middleware).toContain("presented_fp");
		expect(middleware).toContain("outgoing_fp");
		expect(middleware).toContain("session_cookie_count");
		// Driver log fields are outcome/duration/length only.
		expect(driver).not.toMatch(/b0Log\([^)]*\b(key|id|data|value)\b\s*[,}]/);
	});
});
