// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
// @ts-ignore bun:sqlite types are not in this project tsconfig
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
	SESSION_EXPIRES_IN_SECONDS,
	SESSION_UPDATE_AGE_SECONDS,
	createMemberAuth,
	handleMemberAuthRequest,
	memberAuthOptions,
	type MagicLinkEmail,
	type MemberAuthEnv,
} from "../../../src/lib/member-auth";

/**
 * Session-token hash spike (contract Tahap 2 §1.2 option B, Henry
 * 2026-12-17): ba_session.token must hold SHA-256(cookie token), never
 * the token itself, while every session path keeps working — create,
 * get-session, sliding refresh (14d, cookie re-set with the ORIGINAL
 * token), list-sessions, revoke one (by listed hash), revoke others
 * (current survives), revoke all, sign-out. Flag stays dark; this
 * proves the local seam only, staging flag-on proof is still owed
 * before Tahap 5 cutover.
 *
 * Same D1-shaped shim over bun:sqlite as member-auth-spike.test.ts.
 */

const ROOT = new URL("../../../", import.meta.url).pathname;
const MIGRATION = readFileSync(`${ROOT}migrations/0001_member_auth_ba_tables.sql`, "utf8");
const TEST_SECRET = "kX9$mQ2!vR8#nL5&pW7@zT4^hJ6*sD3fG1";
const ORIGIN = "https://dev.ilhamsafari.com";

function fakeD1() {
	const sqlite = new Database(":memory:");
	sqlite.exec(MIGRATION);
	const stmt = (sql: string, params: unknown[] = []): any => ({
		bind: (...values: unknown[]) => stmt(sql, values),
		all: async () => ({
			results: sqlite.query(sql).all(...(params as any[])),
			meta: { changes: 0, last_row_id: 0 },
		}),
		first: async () => sqlite.query(sql).get(...(params as any[])) ?? null,
		run: async () => {
			const r = sqlite.query(sql).run(...(params as any[]));
			return { results: [], meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } };
		},
	});
	const DB = {
		prepare: (sql: string) => stmt(sql),
		batch: async (stmts: any[]) => {
			const out = [];
			for (const s of stmts) {
				try {
					out.push(await s.all());
				} catch {
					out.push(await s.run());
				}
			}
			return out;
		},
		exec: async (sql: string) => {
			sqlite.exec(sql);
			return { count: 0, duration: 0 };
		},
	};
	return { sqlite, DB };
}

function testEnv(DB: unknown, overrides: Record<string, unknown> = {}): MemberAuthEnv {
	return {
		DB,
		MEMBER_AUTH_ENABLED: "1",
		BETTER_AUTH_SECRET: TEST_SECRET,
		BETTER_AUTH_URL: ORIGIN,
		EMDASH_OAUTH_GOOGLE_CLIENT_ID: "dummy-google-client-id",
		EMDASH_OAUTH_GOOGLE_CLIENT_SECRET: "dummy-google-client-secret",
		TURNSTILE_SECRET_KEY: "dummy-turnstile-secret",
		...overrides,
	};
}

function captureMailer() {
	const sent: MagicLinkEmail[] = [];
	return { sent, sendMagicLink: async (data: MagicLinkEmail) => void sent.push(data) };
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Full magic-link login through the real handler; returns cookie + raw token. */
async function login(env: MemberAuthEnv, mailer: ReturnType<typeof captureMailer>, email: string) {
	const auth = createMemberAuth(env, mailer);
	await (auth.api as any).signInMagicLink({
		body: { email, callbackURL: "/" },
		headers: new Headers({ "cf-connecting-ip": "203.0.113.7" }),
	});
	const { url } = mailer.sent[mailer.sent.length - 1];
	const verify = await handleMemberAuthRequest(
		new Request(url, { headers: { "cf-connecting-ip": "203.0.113.7" } }),
		env,
		null,
		mailer,
	);
	expect(verify.status).toBe(302);
	const cookie = (verify.headers.get("set-cookie") ?? "").split(";")[0];
	expect(cookie).toContain("better-auth.session_token=");
	// Signed cookie value is `<token>.<signature>`; token is 32 alnum chars.
	const token = decodeURIComponent(cookie.split("=").slice(1).join("=")).split(".")[0];
	expect(token).toMatch(/^[a-zA-Z0-9]{32}$/);
	return { cookie, token };
}

function req(path: string, cookie: string, method = "GET", body?: unknown) {
	return new Request(`${ORIGIN}/api/auth${path}`, {
		method,
		headers: {
			cookie,
			origin: ORIGIN,
			...(body !== undefined ? { "content-type": "application/json" } : {}),
		},
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	});
}

describe("session token hashed at rest (§1.2 B)", () => {
	test("sliding config unchanged: 14d expiresIn, 1d updateAge, cookie cache off; database is the wrapper factory", () => {
		const { DB } = fakeD1();
		const options = memberAuthOptions(testEnv(DB)) as any;
		expect(options.session.expiresIn).toBe(SESSION_EXPIRES_IN_SECONDS);
		expect(options.session.expiresIn).toBe(14 * 24 * 60 * 60);
		expect(options.session.updateAge).toBe(SESSION_UPDATE_AGE_SECONDS);
		expect(options.session.updateAge).toBe(24 * 60 * 60);
		expect(options.session.cookieCache).toEqual({ enabled: true, maxAge: 30 });
		expect(typeof options.database).toBe("function");
	});

	test("stored token is sha256(cookie token), never the token; get-session works and returns original token", async () => {
		const { sqlite, DB } = fakeD1();
		const mailer = captureMailer();
		const env = testEnv(DB);
		const { cookie, token } = await login(env, mailer, "member@example.com");

		const session = sqlite.query("SELECT token, createdAt, expiresAt FROM ba_session").get() as any;
		expect(session.token).not.toBe(token);
		expect(session.token).toBe(sha256(token));
		expect(session.token).toMatch(/^[0-9a-f]{64}$/);
		const lifetimeMs = Date.parse(session.expiresAt) - Date.parse(session.createdAt);
		expect(Math.abs(lifetimeMs - SESSION_EXPIRES_IN_SECONDS * 1000)).toBeLessThan(5000);

		const res = await handleMemberAuthRequest(req("/get-session", cookie), env, null, mailer);
		expect(res.status).toBe(200);
		const body = (await res.json()) as any;
		expect(body.user.email).toBe("member@example.com");
		expect(body.session.token).toBe(token);

		// Database leak alone is not a credential: the stored hash in an
		// unsigned/forged cookie does not authenticate.
		const forged = await handleMemberAuthRequest(
			req("/get-session", `better-auth.session_token=${session.token}.invalidsignature`),
			env,
			null,
			mailer,
		);
		expect(await forged.text()).toBe("null");
	});

	test("sliding refresh extends expiry to +14d and re-sets cookie with ORIGINAL token, stored hash unchanged", async () => {
		const { sqlite, DB } = fakeD1();
		const mailer = captureMailer();
		const env = testEnv(DB);
		const { cookie, token } = await login(env, mailer, "member@example.com");

		// Age the session past updateAge: expiry now+12d means it was
		// issued/refreshed 2 days ago, so the next get-session refreshes.
		const aged = new Date(Date.now() + 12 * 24 * 60 * 60 * 1000).toISOString();
		sqlite.query("UPDATE ba_session SET expiresAt = ?").run(aged);

		const res = await handleMemberAuthRequest(req("/get-session", cookie), env, null, mailer);
		expect(res.status).toBe(200);
		const body = (await res.json()) as any;
		expect(body.session.token).toBe(token);

		const session = sqlite.query("SELECT token, expiresAt FROM ba_session").get() as any;
		expect(session.token).toBe(sha256(token));
		const remainingMs = Date.parse(session.expiresAt) - Date.now();
		expect(remainingMs).toBeGreaterThan(13.9 * 24 * 60 * 60 * 1000);
		expect(remainingMs).toBeLessThanOrEqual(SESSION_EXPIRES_IN_SECONDS * 1000 + 5000);

		// Refresh re-sets the session cookie; it must carry the original
		// token, not the stored hash (else cookie == stored value).
		const setCookie = res.headers.get("set-cookie") ?? "";
		expect(setCookie).toContain("better-auth.session_token=");
		const refreshedToken = decodeURIComponent(
			setCookie.split(";")[0].split("=").slice(1).join("="),
		).split(".")[0];
		expect(refreshedToken).toBe(token);
	});

	test("list-sessions exposes hash for other sessions; revoke one by listed hash; revoke-others keeps current; revoke-all kills", async () => {
		const { sqlite, DB } = fakeD1();
		const mailer = captureMailer();
		const env = testEnv(DB);
		const first = await login(env, mailer, "member@example.com");
		const second = await login(env, mailer, "member@example.com");
		expect((sqlite.query("SELECT count(*) AS c FROM ba_session").get() as any).c).toBe(2);

		const list = await handleMemberAuthRequest(req("/list-sessions", first.cookie), env, null, mailer);
		expect(list.status).toBe(200);
		const sessions = (await list.json()) as any[];
		expect(sessions.length).toBe(2);
		const listedTokens = sessions.map((s) => s.token);
		// Current session restored to its original; the other session is
		// only ever its stored hash — original never leaves the server.
		expect(listedTokens).toContain(first.token);
		expect(listedTokens).toContain(sha256(second.token));
		expect(listedTokens).not.toContain(second.token);

		// Revoke the other session using exactly what list-sessions gave.
		const revoke = await handleMemberAuthRequest(
			req("/revoke-session", first.cookie, "POST", { token: sha256(second.token) }),
			env,
			null,
			mailer,
		);
		expect(revoke.status).toBe(200);
		expect((sqlite.query("SELECT count(*) AS c FROM ba_session").get() as any).c).toBe(1);
		const secondAfter = await handleMemberAuthRequest(req("/get-session", second.cookie), env, null, mailer);
		expect(await secondAfter.text()).toBe("null");
		const firstAfter = await handleMemberAuthRequest(req("/get-session", first.cookie), env, null, mailer);
		expect((await firstAfter.json() as any).user.email).toBe("member@example.com");

		// Revoke-others must kill the new session but NOT the current one.
		const third = await login(env, mailer, "member@example.com");
		expect((sqlite.query("SELECT count(*) AS c FROM ba_session").get() as any).c).toBe(2);
		const revokeOthers = await handleMemberAuthRequest(
			req("/revoke-other-sessions", first.cookie, "POST", {}),
			env,
			null,
			mailer,
		);
		expect(revokeOthers.status).toBe(200);
		const remaining = sqlite.query("SELECT token FROM ba_session").all() as any[];
		expect(remaining.map((r) => r.token)).toEqual([sha256(first.token)]);
		const thirdAfter = await handleMemberAuthRequest(req("/get-session", third.cookie), env, null, mailer);
		expect(await thirdAfter.text()).toBe("null");

		// Revoke all (deleteUserSessions by userId) leaves nothing.
		const revokeAll = await handleMemberAuthRequest(
			req("/revoke-sessions", first.cookie, "POST", {}),
			env,
			null,
			mailer,
		);
		expect(revokeAll.status).toBe(200);
		expect((sqlite.query("SELECT count(*) AS c FROM ba_session").get() as any).c).toBe(0);
	});

	test("sign-out deletes the hashed row and the cookie is dead immediately", async () => {
		const { sqlite, DB } = fakeD1();
		const mailer = captureMailer();
		const env = testEnv(DB);
		const { cookie, token } = await login(env, mailer, "member@example.com");
		expect(
			(sqlite.query("SELECT token FROM ba_session").get() as any).token,
		).toBe(sha256(token));

		const signOut = await handleMemberAuthRequest(req("/sign-out", cookie, "POST", {}), env, null, mailer);
		expect(signOut.status).toBe(200);
		expect((sqlite.query("SELECT count(*) AS c FROM ba_session").get() as any).c).toBe(0);
		const after = await handleMemberAuthRequest(req("/get-session", cookie), env, null, mailer);
		expect(await after.text()).toBe("null");
	});

	test("flag stays dark: 404 unless MEMBER_AUTH_ENABLED is exactly \"1\"", async () => {
		const { DB } = fakeD1();
		for (const flag of [undefined, "", "0"]) {
			const res = await handleMemberAuthRequest(
				new Request(`${ORIGIN}/api/auth/get-session`),
				testEnv(DB, { MEMBER_AUTH_ENABLED: flag }),
			);
			expect(res.status).toBe(404);
		}
	});
});
