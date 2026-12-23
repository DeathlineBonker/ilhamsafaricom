// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
// @ts-ignore bun:sqlite types are not in this project tsconfig
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import {
	CAPTCHA_ENDPOINTS,
	MAGIC_LINK_EXPIRES_IN_SECONDS,
	MAGIC_LINK_SEND_FAILED,
	MAGIC_LINK_TRANSPORT_NOT_CONFIGURED,
	MEMBER_AUTH_TABLES,
	MemberAuthConfigError,
	SESSION_EXPIRES_IN_SECONDS,
	SESSION_UPDATE_AGE_SECONDS,
	createMemberAuth,
	handleMemberAuthRequest,
	memberAuthEnabled,
	memberAuthOptions,
	sendMagicLinkViaMailketing,
	waitUntilFromLocals,
	type MagicLinkEmail,
	type MemberAuthEnv,
} from "../../../src/lib/member-auth";

/**
 * B1 dark spike (contract sdq-emdash-internal-better-auth-member-contract
 * §6–§7, §9 B1): Better Auth member door, feature flag OFF by default.
 *
 * Proven here against a D1-shaped shim over bun:sqlite (prepare/bind/
 * all/first/run/batch/exec — the exact surface Better Auth's D1 dialect
 * detects): config contract, dark 404, captcha gate on magic-link
 * request, hashed single-use magic token, user+session creation, 14-day
 * session, Google authorization URL (select_account + canonical
 * redirect), open-redirect rejection, database rate limiting keyed by
 * cf-connecting-ip, immediate revoke on sign-out.
 *
 * NOT proven here (needs staging with flag on + migration applied +
 * secrets set; do not claim): live Google login, live Mailketing send
 * from this route, account linking Google<->magic-link in both orders,
 * real D1 behaviour, Turnstile siteverify success path.
 *
 * SPIKE FINDING (security, contract §6) — RESOLVED by the hash wrapper
 * (contract Tahap 2 §1.2 B, Henry 2026-12-17): ba_session."token" now
 * stores SHA-256(token), the cookie keeps `<token>.<signature>`.
 * Full path proof (refresh/revoke/list/sign-out) lives in
 * member-auth-hash.test.ts; the assertion below locks the basics here.
 */

const ROOT = new URL("../../../", import.meta.url).pathname;
const MIGRATION = readFileSync(`${ROOT}migrations/0001_member_auth_ba_tables.sql`, "utf8");
// Dummy high-entropy-shaped secret for tests only; real value is a Worker secret.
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
	// No open/close keys: Better Auth detects D1 by prepare+batch+exec.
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

describe("B1 member-auth config contract", () => {
	test("exact pin: better-auth 1.7.30, no caret", () => {
		const pkg = JSON.parse(readFileSync(`${ROOT}package.json`, "utf8"));
		expect(pkg.dependencies["better-auth"]).toBe("1.7.30");
	});

	test("options match contract §6 exactly", () => {
		const { DB } = fakeD1();
		const waitUntil = () => {};
		const options = memberAuthOptions(testEnv(DB), {
			sendMagicLink: async () => {},
			waitUntil,
		}) as any;
		expect(options.baseURL).toBe(ORIGIN);
		expect(options.basePath).toBe("/api/auth");
		expect(options.trustedOrigins).toEqual([ORIGIN]);
		expect(options.emailAndPassword).toEqual({ enabled: false });
		expect(options.socialProviders.google.prompt).toBe("select_account");
		expect(options.user.modelName).toBe("ba_user");
		expect(options.session.modelName).toBe("ba_session");
		expect(options.session.expiresIn).toBe(SESSION_EXPIRES_IN_SECONDS);
		expect(options.session.expiresIn).toBe(14 * 24 * 60 * 60);
		expect(options.session.updateAge).toBe(SESSION_UPDATE_AGE_SECONDS);
		expect(options.session.cookieCache).toEqual({ enabled: true, maxAge: 30 });
		expect(options.account.modelName).toBe("ba_account");
		expect(options.account.encryptOAuthTokens).toBe(true);
		expect(options.verification.modelName).toBe("ba_verification");
		expect(options.rateLimit).toEqual({
			enabled: true,
			storage: "database",
			modelName: "ba_rate_limit",
		});
		expect(options.advanced.ipAddress.ipAddressHeaders).toEqual(["cf-connecting-ip"]);
		expect(options.advanced.cookiePrefix).toBe("better-auth");
		expect(options.advanced.crossSubDomainCookies).toEqual({ enabled: false });
		expect(options.advanced.disableCSRFCheck).toBeUndefined();
		expect(options.advanced.disableOriginCheck).toBeUndefined();
		expect(options.advanced.backgroundTasks.handler).toBe(waitUntil);
		// Only magic-link + captcha: no password/OTP/admin/organization.
		expect(options.plugins.map((p: any) => p.id)).toEqual(["magic-link", "captcha"]);
		const magic = options.plugins[0].options;
		expect(magic.disableSignUp).toBe(false);
		expect(magic.expiresIn).toBe(MAGIC_LINK_EXPIRES_IN_SECONDS);
		expect(magic.expiresIn).toBe(900);
		expect(magic.storeToken).toBe("hashed");
		expect(magic.rateLimit).toEqual({ window: 60, max: 5 });
		const captchaPlugin = options.plugins[1].options;
		expect(captchaPlugin.provider).toBe("cloudflare-turnstile");
		expect(captchaPlugin.endpoints).toEqual([...CAPTCHA_ENDPOINTS]);
		expect(captchaPlugin.endpoints).toEqual(["/sign-in/magic-link"]);
	});

	test("enabled-but-misconfigured fails closed with category only", () => {
		const { DB } = fakeD1();
		const cases: Array<[Record<string, unknown>, string]> = [
			[{ DB: undefined }, "DB"],
			[{ BETTER_AUTH_SECRET: "short" }, "BETTER_AUTH_SECRET"],
			[{ BETTER_AUTH_URL: "" }, "BETTER_AUTH_URL"],
			[{ BETTER_AUTH_URL: "http://dev.ilhamsafari.com" }, "https"],
			[{ EMDASH_OAUTH_GOOGLE_CLIENT_SECRET: "" }, "EMDASH_OAUTH_GOOGLE"],
			[{ TURNSTILE_SECRET_KEY: "" }, "TURNSTILE_SECRET_KEY"],
		];
		for (const [overrides, needle] of cases) {
			let message = "";
			try {
				memberAuthOptions(testEnv(DB, overrides));
			} catch (err) {
				expect(err).toBeInstanceOf(MemberAuthConfigError);
				message = (err as Error).message;
			}
			expect(message).toContain(needle);
			expect(message).not.toContain(TEST_SECRET);
			expect(message).not.toContain("dummy-turnstile-secret");
		}
	});

	test("google client absent = magic-link only, not a crash", () => {
		const { DB } = fakeD1();
		const options = memberAuthOptions(
			testEnv(DB, {
				EMDASH_OAUTH_GOOGLE_CLIENT_ID: "",
				EMDASH_OAUTH_GOOGLE_CLIENT_SECRET: "",
			}),
		) as any;
		expect(options.socialProviders).toBeUndefined();
		expect(options.plugins.map((p: any) => p.id)).toEqual(["magic-link", "captcha"]);
	});

	test("google uses the one EmDash OAuth client pair; half pair fails", () => {
		const { DB } = fakeD1();
		const options = memberAuthOptions(
			testEnv(DB, {
				EMDASH_OAUTH_GOOGLE_CLIENT_ID: "dummy-emdash-google-id",
				EMDASH_OAUTH_GOOGLE_CLIENT_SECRET: "dummy-emdash-google-secret",
			}),
		) as any;
		expect(options.socialProviders.google.clientId).toBe("dummy-emdash-google-id");
		expect(options.socialProviders.google.clientSecret).toBe("dummy-emdash-google-secret");
		expect(options.socialProviders.google.prompt).toBe("select_account");
		// Half-set pair = config error, never a mixed pair.
		expect(() =>
			memberAuthOptions(
				testEnv(DB, {
					EMDASH_OAUTH_GOOGLE_CLIENT_ID: "dummy-emdash-google-id",
					EMDASH_OAUTH_GOOGLE_CLIENT_SECRET: "",
				}),
			),
		).toThrow("EMDASH_OAUTH_GOOGLE");
	});

	test("waitUntilFromLocals reads cfContext and runtime shapes", async () => {
		const seen: string[] = [];
		const locals = { cfContext: { waitUntil: (p: Promise<unknown>) => void p.then(() => seen.push("cf")) } };
		waitUntilFromLocals(locals)?.(Promise.resolve());
		const legacy = { runtime: { ctx: { waitUntil: (p: Promise<unknown>) => void p.then(() => seen.push("legacy")) } } };
		waitUntilFromLocals(legacy)?.(Promise.resolve());
		expect(waitUntilFromLocals(null)).toBeUndefined();
		expect(waitUntilFromLocals({})).toBeUndefined();
		await new Promise((r) => setTimeout(r, 10));
		expect(seen.sort()).toEqual(["cf", "legacy"]);
	});
});

describe("B1 dark flag + route surface", () => {
	test("404 unless MEMBER_AUTH_ENABLED is exactly \"1\"", async () => {
		const { DB } = fakeD1();
		for (const flag of [undefined, "", "0", "true", "yes", " 1 "]) {
			// " 1 " trims to "1" in envString; keep it dark-or-on explicit:
			const env = testEnv(DB, { MEMBER_AUTH_ENABLED: flag });
			const res = await handleMemberAuthRequest(
				new Request(`${ORIGIN}/api/auth/get-session`),
				env,
			);
			if (flag === " 1 ") expect(res.status).toBe(200);
			else expect(res.status).toBe(404);
		}
		expect(memberAuthEnabled(null)).toBe(false);
		const res = await handleMemberAuthRequest(new Request(`${ORIGIN}/api/auth/get-session`), null);
		expect(res.status).toBe(404);
	});

	test("enabled but misconfigured = 500 category, no secret in body", async () => {
		const { DB } = fakeD1();
		const res = await handleMemberAuthRequest(
			new Request(`${ORIGIN}/api/auth/get-session`),
			testEnv(DB, { BETTER_AUTH_SECRET: "short" }),
		);
		expect(res.status).toBe(500);
		expect(await res.text()).not.toContain("short");
	});

	test("route file is a catch-all; member auth flag ON in every environment", () => {
		const route = readFileSync(`${ROOT}src/pages/api/auth/[...all].ts`, "utf8");
		expect(route).toContain("export const ALL");
		expect(route).toContain("prerender = false");
		expect(route).toContain("handleMemberAuthRequest");
		const wrangler = readFileSync(`${ROOT}wrangler.jsonc`, "utf8");
		// Better Auth door ON in both environments (env blocks own
		// vars; the top level is shared shape only). BETTER_AUTH_URL
		// must correspond to each environment's canonical route —
		// behaviour, not this copy's literal hostnames, so a fresh
		// copy passes unchanged.
		expect(wrangler.match(/"MEMBER_AUTH_ENABLED": "1"/g)?.length).toBe(2);
		expect(wrangler).not.toContain('"MEMBER_AUTH_ENABLED": "0"');
		const cfg = JSON.parse(
			wrangler.replace(/(?<!:)\/\/[^\n]*/g, "").replace(/,(\s*[}\]])/g, "$1"),
		);
		for (const envName of ["staging", "production"]) {
			const env = cfg.env[envName];
			const route = env.routes.find(
				(r: any) => r.custom_domain && !r.pattern.startsWith("www."),
			);
			expect(env.vars.BETTER_AUTH_URL).toBe(`https://${route.pattern}`);
		}
		// Secret names documented, values never in repo config.
		expect(wrangler).toContain("BETTER_AUTH_SECRET");
		expect(wrangler).not.toContain(TEST_SECRET);
	});
});

describe("B1 migration SQL", () => {
	test("idempotent, ba_* only, no collision with EmDash tables", () => {
		const sqlite = new Database(":memory:");
		sqlite.exec(MIGRATION);
		sqlite.exec(MIGRATION); // second run is a no-op
		const tables = sqlite
			.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
			.all()
			.map((r: any) => r.name);
		expect(tables).toEqual([
			"ba_account",
			"ba_rate_limit",
			"ba_session",
			"ba_user",
			"ba_verification",
		]);
		expect(Object.values(MEMBER_AUTH_TABLES).sort()).toEqual(tables);
		expect(MIGRATION).not.toMatch(/CREATE TABLE(?! IF NOT EXISTS)/);
	});
});

describe("B1 magic-link flow (D1-shaped shim)", () => {
	test("captcha gate: magic-link request without Turnstile response = 400, nothing sent", async () => {
		const { sqlite, DB } = fakeD1();
		const mailer = captureMailer();
		const res = await handleMemberAuthRequest(
			new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: ORIGIN,
					"cf-connecting-ip": "203.0.113.7",
				},
				body: JSON.stringify({ email: "member@example.com", callbackURL: "/" }),
			}),
			testEnv(DB),
			null,
			mailer,
		);
		expect(res.status).toBe(400);
		expect(mailer.sent.length).toBe(0);
		// Rate limit still recorded in ba_rate_limit, keyed by cf-connecting-ip.
		const rows = sqlite.query("SELECT key, count FROM ba_rate_limit").all() as any[];
		expect(rows.some((r) => r.key === "203.0.113.7|/sign-in/magic-link")).toBe(true);
	});

	test("hashed single-use token -> verified user + 14d session -> sign-out revokes immediately", async () => {
		const { sqlite, DB } = fakeD1();
		const mailer = captureMailer();
		const env = testEnv(DB);
		const auth = createMemberAuth(env, mailer);

		// Server API call (captcha/CSRF are handler concerns, proven above);
		// this drives the same plugin + adapter the route uses.
		// Factory returns the generic BetterAuthOptions instance type, so
		// plugin endpoints are not in auth.api's static type (runtime is
		// what this spike proves; B2+ should type the factory return).
		await (auth.api as any).signInMagicLink({
			body: { email: "Member@Example.com", callbackURL: "/" },
			headers: new Headers({ "cf-connecting-ip": "203.0.113.7" }),
		});
		expect(mailer.sent.length).toBe(1);
		const { url, token } = mailer.sent[0];
		expect(url.startsWith(`${ORIGIN}/api/auth/magic-link/verify?`)).toBe(true);

		// storeToken "hashed": raw token nowhere in ba_verification.
		const verification = sqlite.query("SELECT * FROM ba_verification").all() as any[];
		expect(verification.length).toBe(1);
		expect(JSON.stringify(verification)).not.toContain(token);
		const ttlMs = Date.parse(verification[0].expiresAt) - Date.now();
		expect(ttlMs).toBeGreaterThan(14 * 60 * 1000);
		expect(ttlMs).toBeLessThanOrEqual(15 * 60 * 1000 + 5000);

		const verify = await handleMemberAuthRequest(
			new Request(url, { headers: { "cf-connecting-ip": "203.0.113.7" } }),
			env,
			null,
			mailer,
		);
		expect(verify.status).toBe(302);
		expect(verify.headers.get("location")).toBe(`${ORIGIN}/`);
		const setCookie = verify.headers.get("set-cookie") ?? "";
		expect(setCookie).toContain("better-auth.session_token=");
		expect(setCookie.toLowerCase()).toContain("httponly");
		const cookie = setCookie.split(";")[0];

		const user = sqlite.query("SELECT email, emailVerified FROM ba_user").get() as any;
		expect(user.email).toBe("member@example.com");
		expect(user.emailVerified).toBe(1);

		const session = sqlite.query("SELECT token, createdAt, expiresAt, ipAddress FROM ba_session").get() as any;
		expect(session.ipAddress).toBe("203.0.113.7");
		const lifetimeMs = Date.parse(session.expiresAt) - Date.parse(session.createdAt);
		expect(Math.abs(lifetimeMs - SESSION_EXPIRES_IN_SECONDS * 1000)).toBeLessThan(5000);
		// Hashed at rest (§1.2 B): stored value is SHA-256 of the cookie
		// token, never the token itself — see member-auth-hash.test.ts.
		const cookieToken = decodeURIComponent(cookie.split("=").slice(1).join("=")).split(".")[0];
		expect(session.token).not.toBe(cookieToken);
		expect(session.token).toMatch(/^[0-9a-f]{64}$/);

		// Single use: second click lands with INVALID_TOKEN, no new session.
		const again = await handleMemberAuthRequest(new Request(url), env, null, mailer);
		expect(again.status).toBe(302);
		expect(again.headers.get("location")).toContain("error=INVALID_TOKEN");
		expect((sqlite.query("SELECT count(*) AS c FROM ba_session").get() as any).c).toBe(1);

		const getSession = await handleMemberAuthRequest(
			new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie } }),
			env,
			null,
			mailer,
		);
		expect(getSession.status).toBe(200);
		expect((await getSession.json() as any).user.email).toBe("member@example.com");

		const signOut = await handleMemberAuthRequest(
			new Request(`${ORIGIN}/api/auth/sign-out`, {
				method: "POST",
				headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
				body: "{}",
			}),
			env,
			null,
			mailer,
		);
		expect(signOut.status).toBe(200);
		expect((sqlite.query("SELECT count(*) AS c FROM ba_session").get() as any).c).toBe(0);
		// Cookie cache off: revoked session is dead on the next request.
		const after = await handleMemberAuthRequest(
			new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie } }),
			env,
			null,
			mailer,
		);
		expect(await after.text()).toBe("null");
	});

	test("magic-link rate limit: 5/60s per cf-connecting-ip, then 429", async () => {
		const { DB } = fakeD1();
		const mailer = captureMailer();
		const env = testEnv(DB);
		const statuses: number[] = [];
		for (let i = 0; i < 7; i++) {
			const res = await handleMemberAuthRequest(
				new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						origin: ORIGIN,
						"cf-connecting-ip": "203.0.113.99",
					},
					body: JSON.stringify({ email: "member@example.com", callbackURL: "/" }),
				}),
				env,
				null,
				mailer,
			);
			statuses.push(res.status);
			await res.text();
		}
		// Captcha 400s until the plugin limit (5) trips, then 429.
		expect(statuses.slice(0, 5)).toEqual([400, 400, 400, 400, 400]);
		expect(statuses[5]).toBe(429);
	});

	test("email transport failure is loud and leak-free", async () => {
		// Default transport outside Workers/EmDash runtime must throw a
		// category error containing neither address nor link/token.
		let message = "";
		try {
			await sendMagicLinkViaMailketing({
				email: "member@example.com",
				url: `${ORIGIN}/api/auth/magic-link/verify?token=rawtokenvalue`,
				token: "rawtokenvalue",
			});
		} catch (err) {
			message = (err as Error).message;
		}
		// Category is machine-readable and distinct per failure kind,
		// so the sign-in card can tell "email unavailable" from a
		// verification-check failure without leaking detail.
		expect([MAGIC_LINK_TRANSPORT_NOT_CONFIGURED,
			MAGIC_LINK_SEND_FAILED]).toContain(message);
		expect(MAGIC_LINK_TRANSPORT_NOT_CONFIGURED)
			.not.toBe(MAGIC_LINK_SEND_FAILED);
		expect(message).not.toContain("member@example.com");
		expect(message).not.toContain("rawtokenvalue");
	});
});

describe("B1 Google door (authorization URL only, no live login)", () => {
	test("select_account + canonical redirect_uri + PKCE", async () => {
		const { DB } = fakeD1();
		const res = await handleMemberAuthRequest(
			new Request(`${ORIGIN}/api/auth/sign-in/social`, {
				method: "POST",
				headers: { "content-type": "application/json", origin: ORIGIN },
				body: JSON.stringify({ provider: "google", callbackURL: "/" }),
			}),
			testEnv(DB),
			null,
			captureMailer(),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as any;
		const url = new URL(body.url);
		expect(url.origin).toBe("https://accounts.google.com");
		expect(url.searchParams.get("prompt")).toBe("select_account");
		expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/google`);
		expect(url.searchParams.get("code_challenge_method")).toBe("S256");
	});

	test("open-redirect callbackURL is rejected by our validation (not NODE_ENV-dependent)", async () => {
		// Better Auth 1.7.30 relaxes callbackURL validation under
		// NODE_ENV=dev/test (this test runner); member-auth validates
		// itself so staging/production behaviour cannot drift with env.
		for (const callbackURL of [
			"https://evil.example/phish",
			"//evil.example/phish",
			"https://dev.ilhamsafari.com.evil.example/",
			"/\\evil.example",
		]) {
			const { DB } = fakeD1();
			const res = await handleMemberAuthRequest(
				new Request(`${ORIGIN}/api/auth/sign-in/social`, {
					method: "POST",
					headers: { "content-type": "application/json", origin: ORIGIN },
					body: JSON.stringify({ provider: "google", callbackURL }),
				}),
				testEnv(DB),
				null,
				captureMailer(),
			);
			expect(res.status).toBe(403);
		}
		// Relative and canonical-absolute callbacks stay allowed.
		for (const callbackURL of ["/community", `${ORIGIN}/community`]) {
			const { DB } = fakeD1();
			const res = await handleMemberAuthRequest(
				new Request(`${ORIGIN}/api/auth/sign-in/social`, {
					method: "POST",
					headers: { "content-type": "application/json", origin: ORIGIN },
					body: JSON.stringify({ provider: "google", callbackURL }),
				}),
				testEnv(DB),
				null,
				captureMailer(),
			);
			expect(res.status).toBe(200);
		}
	});
});
