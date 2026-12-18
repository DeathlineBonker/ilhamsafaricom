/**
 * Member auth (Better Auth) — the community member door.
 *
 * Contract: sdq-emdash-internal-better-auth-member-contract.md §6–§7.
 * Better Auth is the community ("tambak") door for every member tier;
 * EmDash auth stays the internal-team door. The flag is live on
 * staging (MEMBER_AUTH_ENABLED === "1"); where the flag is off the
 * /api/auth/* route still answers 404, so an environment without the
 * flag exposes no member door.
 *
 * Per-request construction: the D1 binding and secrets only exist on the
 * Workers env, so the instance is built per request from `env` (never
 * module scope). Env resolution for the route lives in
 * `resolveMemberAuthEnv()` below (dynamic `cloudflare:workers` import,
 * the same pattern as src/lib/d1-session-driver.ts — a top-level import
 * breaks Astro's prerender environment and local tests).
 *
 * Secrets come from env only, names only in repo:
 *   MEMBER_AUTH_ENABLED          "1" turns the route on; anything else = 404
 *   BETTER_AUTH_SECRET           >= 32 chars (Worker secret)
 *   BETTER_AUTH_URL              canonical origin per environment, e.g.
 *                                https://dev.ilhamsafari.com (staging) /
 *                                https://ilhamsafari.com (production)
 *   MEMBER_GOOGLE_CLIENT_ID      Optional dedicated Google OAuth client
 *   MEMBER_GOOGLE_CLIENT_SECRET  for THIS door. When unset, falls back to
 *                                EmDash's EMDASH_OAUTH_GOOGLE_* pair (same
 *                                Google Cloud client, Henry 2026-12-17) —
 *                                that client must then also register the
 *                                redirect URI
 *                                <BETTER_AUTH_URL>/api/auth/callback/google
 *                                alongside EmDash's own callback.
 *   TURNSTILE_SECRET_KEY         existing Turnstile secret (falls back to
 *                                EMDASH_TURNSTILE_SECRET_KEY, the name the
 *                                deploy workflows already provision)
 *
 * Deliberately NOT enabled (contract §2.3, §6): email+password, email
 * OTP, admin plugin, organization plugin. Tier/level/ban stay owned by
 * the community domain; Better Auth only proves who someone is.
 */
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { captcha, magicLink } from "better-auth/plugins";
import { hashedSessionDatabase } from "./member-auth-session-hash";

export const MEMBER_AUTH_FLAG = "MEMBER_AUTH_ENABLED";
export const SESSION_EXPIRES_IN_SECONDS = 60 * 60 * 24 * 14; // 14 days sliding
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24; // refresh at most daily
export const MAGIC_LINK_EXPIRES_IN_SECONDS = 60 * 15; // 900s (contract §6)
/** Captcha-gated endpoints (paths without the /api/auth base path). The
 *  list replaces Better Auth's email/password defaults, so the magic-link
 *  request path must be named explicitly (contract §6). Google sign-in
 *  POST is not listed: gating it is undocumented [spike], not assumed. */
export const CAPTCHA_ENDPOINTS = ["/sign-in/magic-link"] as const;
export const MEMBER_AUTH_TABLES = {
	user: "ba_user",
	session: "ba_session",
	account: "ba_account",
	verification: "ba_verification",
	rateLimit: "ba_rate_limit",
} as const;

export interface MemberAuthEnv {
	DB?: unknown;
	MEMBER_AUTH_ENABLED?: unknown;
	BETTER_AUTH_SECRET?: unknown;
	BETTER_AUTH_URL?: unknown;
	MEMBER_GOOGLE_CLIENT_ID?: unknown;
	MEMBER_GOOGLE_CLIENT_SECRET?: unknown;
	EMDASH_OAUTH_GOOGLE_CLIENT_ID?: unknown;
	EMDASH_OAUTH_GOOGLE_CLIENT_SECRET?: unknown;
	TURNSTILE_SECRET_KEY?: unknown;
	EMDASH_TURNSTILE_SECRET_KEY?: unknown;
	[key: string]: unknown;
}

export interface MagicLinkEmail {
	email: string;
	url: string;
	token: string;
}

export interface MemberAuthDeps {
	/** Test seam / transport override. Default: Mailketing via the same
	 *  seam the contact form already uses (see sendMagicLinkViaMailketing). */
	sendMagicLink?: (data: MagicLinkEmail) => Promise<void>;
	/** Workers waitUntil (locals.cfContext), wired to
	 *  advanced.backgroundTasks when the route can provide it. */
	waitUntil?: (promise: Promise<unknown>) => void;
}

/** Config problems are categories, never values: messages name the
 *  missing/invalid setting, never a secret, email, or token. */
export class MemberAuthConfigError extends Error {
	constructor(category: string) {
		super(`member-auth config: ${category}`);
		this.name = "MemberAuthConfigError";
	}
}

function envString(env: MemberAuthEnv, name: string): string {
	const value = env[name];
	return typeof value === "string" ? value.trim() : "";
}

export function memberAuthEnabled(env: MemberAuthEnv | null | undefined): boolean {
	return !!env && envString(env, MEMBER_AUTH_FLAG) === "1";
}

function canonicalBaseUrl(env: MemberAuthEnv): { baseURL: string; origin: string } {
	const raw = envString(env, "BETTER_AUTH_URL");
	if (!raw) throw new MemberAuthConfigError("BETTER_AUTH_URL is not set");
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new MemberAuthConfigError("BETTER_AUTH_URL is not a valid URL");
	}
	const isLocalhost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
	if (url.protocol !== "https:" && !isLocalhost)
		throw new MemberAuthConfigError("BETTER_AUTH_URL must be https (http only for localhost)");
	// Origin only: a path in BETTER_AUTH_URL would move the callback and
	// silently break the registered Google redirect URI.
	return { baseURL: url.origin, origin: url.origin };
}

/**
 * Default magic-link transport: Mailketing through the seam that already
 * exists in this repo — `getPluginSetting` from "emdash" (public export,
 * decrypts the plugin's secret settings) + `sendViaMailketing` from the
 * mailketing plugin, exactly as src/pages/api/contact.ts and the payment
 * plugin already send mail from site routes. No new transport invented.
 * What remains [spike]: a live send from this route on staging (needs the
 * flag on + migration applied; not claimed by B1 code alone).
 *
 * Failure is loud but leak-free: log + throw a category only. The email
 * address, magic-link URL, and token never reach logs or errors.
 */
export async function sendMagicLinkViaMailketing(data: MagicLinkEmail): Promise<void> {
	let apiToken: unknown;
	let fromEmail: unknown;
	let fromName: unknown;
	try {
		const [{ getPluginSetting }, { PLUGIN_ID, SETTINGS_KEYS }] = await Promise.all([
			import("emdash"),
			import("../../plugins/mailketing/src/constants"),
		]);
		[apiToken, fromEmail, fromName] = await Promise.all([
			getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.apiToken),
			getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromEmail),
			getPluginSetting(PLUGIN_ID, SETTINGS_KEYS.fromName),
		]);
	} catch {
		console.error("[member-auth] magic-link email: settings unavailable");
		throw new Error("member-auth: magic-link email transport unavailable");
	}
	if (
		typeof apiToken !== "string" || !apiToken.trim() ||
		typeof fromEmail !== "string" || !fromEmail.trim()
	) {
		console.error("[member-auth] magic-link email: transport not configured");
		throw new Error("member-auth: magic-link email transport not configured");
	}
	const { sendViaMailketing } = await import("../../plugins/mailketing/src/mailer");
	try {
		await sendViaMailketing(
			{
				to: data.email,
				subject: "Your Self Dev Quest sign-in link / Tautan masuk Self Dev Quest",
				text: [
					"Sign in to Self Dev Quest with this link (valid 15 minutes, one use only):",
					"",
					data.url,
					"",
					"If the link says it was already used, request a new one from the sign-in page —",
					"some email scanners open links automatically. You can also sign in with Google.",
					"If you did not request this, ignore this email.",
					"",
					"—",
					"",
					"Masuk ke Self Dev Quest dengan tautan ini (berlaku 15 menit, hanya sekali pakai):",
					"",
					data.url,
					"",
					"Kalau tautan disebut sudah terpakai, minta tautan baru dari halaman masuk —",
					"sebagian pemindai email membuka tautan otomatis. Kamu juga bisa masuk dengan Google.",
					"Kalau kamu tidak meminta ini, abaikan email ini.",
				].join("\n"),
			},
			{
				apiToken,
				defaultFromEmail: fromEmail,
				defaultFromName:
					typeof fromName === "string" && fromName.trim() ? fromName : "Ilham Safari",
			},
		);
	} catch {
		// Mailketing error detail can echo recipient/provider data; log the
		// category only (contract §11.8) and fail the request loudly.
		console.error("[member-auth] magic-link email: send failed");
		throw new Error("member-auth: magic-link email send failed");
	}
}

/**
 * The contracted Better Auth configuration (contract §6). Exported apart
 * from construction so tests and the migration generator inspect the exact
 * options the route runs. Throws MemberAuthConfigError (category only)
 * when required env is missing — enabled-but-misconfigured must fail
 * closed and loud, never fall back to a default secret or localhost.
 */
export function memberAuthOptions(
	env: MemberAuthEnv,
	deps: MemberAuthDeps = {},
): BetterAuthOptions {
	if (!env || typeof env !== "object")
		throw new MemberAuthConfigError("env is unavailable");
	if (!env.DB || typeof env.DB !== "object")
		throw new MemberAuthConfigError("DB (D1) binding is unavailable");
	const secret = envString(env, "BETTER_AUTH_SECRET");
	if (secret.length < 32)
		throw new MemberAuthConfigError("BETTER_AUTH_SECRET is missing or shorter than 32 characters");
	const { baseURL, origin } = canonicalBaseUrl(env);

	// Dedicated member client wins; otherwise fall back to the same
	// Google OAuth client EmDash already uses (Henry 2026-12-17: one
	// client per environment, both doors register their callback URI
	// on it). A half-set pair is a config error, never a silent mix of
	// one door's id with the other door's secret.
	const memberGoogleId = envString(env, "MEMBER_GOOGLE_CLIENT_ID");
	const memberGoogleSecret = envString(env, "MEMBER_GOOGLE_CLIENT_SECRET");
	if (!!memberGoogleId !== !!memberGoogleSecret)
		throw new MemberAuthConfigError(
			"MEMBER_GOOGLE_CLIENT_ID and MEMBER_GOOGLE_CLIENT_SECRET must be set together",
		);
	const emdashGoogleId = envString(env, "EMDASH_OAUTH_GOOGLE_CLIENT_ID");
	const emdashGoogleSecret = envString(env, "EMDASH_OAUTH_GOOGLE_CLIENT_SECRET");
	if (!memberGoogleId && !!emdashGoogleId !== !!emdashGoogleSecret)
		throw new MemberAuthConfigError(
			"EMDASH_OAUTH_GOOGLE_CLIENT_ID and EMDASH_OAUTH_GOOGLE_CLIENT_SECRET must be set together",
		);
	const googleClientId = memberGoogleId || emdashGoogleId;
	const googleClientSecret = memberGoogleSecret || emdashGoogleSecret;
	if (!googleClientId)
		console.error("[member-auth] google sign-in: client not configured (magic link only)");

	const turnstileSecret =
		envString(env, "TURNSTILE_SECRET_KEY") || envString(env, "EMDASH_TURNSTILE_SECRET_KEY");
	if (!turnstileSecret)
		throw new MemberAuthConfigError(
			"TURNSTILE_SECRET_KEY is not set (magic-link captcha is required, contract §11.7)",
		);

	return {
		baseURL,
		basePath: "/api/auth",
		secret,
		// D1 binding behind the session-token hashing wrapper (contract
		// Tahap 2 §1.2 B): ba_session.token stores SHA-256(token), the
		// cookie keeps the original signed token. The wrapper delegates
		// to the same Kysely/D1 adapter Better Auth builds for a raw D1
		// binding — see member-auth-session-hash.ts for the seam proof.
		database: hashedSessionDatabase(env.DB),
		// Canonical origin of this environment only. No wildcard, no
		// localhost outside local dev (canonicalBaseUrl enforces https).
		trustedOrigins: [origin],
		emailAndPassword: { enabled: false },
		...(googleClientId
			? {
					socialProviders: {
						google: {
							clientId: googleClientId,
							clientSecret: googleClientSecret,
							// Always show the account chooser: members may hold
							// several Google accounts, staff must pick the team one.
							prompt: "select_account" as const,
						},
					},
				}
			: {}),
		user: { modelName: MEMBER_AUTH_TABLES.user },
		session: {
			modelName: MEMBER_AUTH_TABLES.session,
			expiresIn: SESSION_EXPIRES_IN_SECONDS,
			updateAge: SESSION_UPDATE_AGE_SECONDS,
			// Cookie cache 30s (Kontrak B, Henry approved): saves the
			// session D1 read on every member page/API. Community ban
			// still bites immediately -- membership status is checked
			// from the snapshot on every surface; only session
			// recognition itself can lag <=30s after revoke.
			cookieCache: { enabled: true, maxAge: 30 },
		},
		account: {
			modelName: MEMBER_AUTH_TABLES.account,
			// OAuth tokens encrypted at rest with BETTER_AUTH_SECRET
			// instead of Better Auth's plaintext default.
			encryptOAuthTokens: true,
		},
		verification: {
			modelName: MEMBER_AUTH_TABLES.verification,
			// Verification identifiers (OAuth state etc.) hashed at rest,
			// same stance as magic-link storeToken below.
			storeIdentifier: "hashed",
		},
		rateLimit: {
			enabled: true,
			// Database storage (ba_rate_limit): memory is per-isolate and
			// KV does not meet the secondary-storage contract.
			storage: "database",
			modelName: MEMBER_AUTH_TABLES.rateLimit,
		},
		advanced: {
			// Behind Cloudflare every request would otherwise share one
			// rate-limit bucket per path.
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
			cookiePrefix: "better-auth",
			useSecureCookies: origin.startsWith("https:"),
			// Host-only cookie: the member session must not live on
			// mcp.ilhamsafari.com (staff/SSO plane).
			crossSubDomainCookies: { enabled: false },
			// disableCSRFCheck / disableOriginCheck stay unset (contract §11.2).
			...(deps.waitUntil
				? { backgroundTasks: { handler: deps.waitUntil } }
				: {}),
		},
		plugins: [
			magicLink({
				// Unknown email = new account: one Sign in door for new and
				// returning members. Membership still needs explicit JOIN.
				disableSignUp: false,
				expiresIn: MAGIC_LINK_EXPIRES_IN_SECONDS,
				storeToken: "hashed",
				rateLimit: { window: 60, max: 5 },
				sendMagicLink: deps.sendMagicLink ?? sendMagicLinkViaMailketing,
			}),
			captcha({
				provider: "cloudflare-turnstile",
				secretKey: turnstileSecret,
				endpoints: [...CAPTCHA_ENDPOINTS],
			}),
		],
	};
}

/** Build one Better Auth instance for one request (binding from env). */
export function createMemberAuth(env: MemberAuthEnv, deps: MemberAuthDeps = {}) {
	return betterAuth(memberAuthOptions(env, deps));
}

/** waitUntil from Astro locals, same shapes store.ts `defer` reads. */
export function waitUntilFromLocals(
	locals: unknown,
): ((promise: Promise<unknown>) => void) | undefined {
	const l = locals as {
		cfContext?: { waitUntil?: (p: Promise<unknown>) => void };
		runtime?: {
			ctx?: { waitUntil?: (p: Promise<unknown>) => void };
			waitUntil?: (p: Promise<unknown>) => void;
		};
	} | null | undefined;
	const ctx = l?.cfContext ?? l?.runtime?.ctx ?? l?.runtime;
	if (ctx && typeof ctx.waitUntil === "function")
		return (promise) => {
			try {
				ctx.waitUntil!(Promise.resolve(promise).catch(() => {}));
			} catch {
				/* context already closed: task is best-effort */
			}
		};
	return undefined;
}

/**
 * Our own callbackURL validation (contract §6: callbackURL is always a
 * validated relative path before it is forwarded). Better Auth also
 * validates against trustedOrigins, but 1.7.30 relaxes that check when
 * NODE_ENV is dev/test (verified in B1 spike) — the member door must not
 * depend on the Worker's NODE_ENV for open-redirect protection.
 * Allowed: a same-origin relative path, or an absolute URL on the
 * canonical origin. Everything else (other origins, protocol-relative
 * //host, backslash tricks) is rejected before Better Auth sees it.
 */
export function isAllowedCallbackUrl(value: unknown, canonicalOrigin: string): boolean {
	if (typeof value !== "string" || !value) return false;
	if (value.includes("\\")) return false;
	if (value.startsWith("/") && !value.startsWith("//")) return true;
	try {
		return new URL(value).origin === canonicalOrigin;
	} catch {
		return false;
	}
}

const CALLBACK_FIELDS = ["callbackURL", "newUserCallbackURL", "errorCallbackURL"] as const;

async function hasOnlyAllowedCallbacks(
	request: Request,
	canonicalOrigin: string,
): Promise<boolean> {
	const url = new URL(request.url);
	for (const field of CALLBACK_FIELDS) {
		const value = url.searchParams.get(field);
		if (value !== null && !isAllowedCallbackUrl(value, canonicalOrigin)) return false;
	}
	if (request.method === "POST" && request.headers.get("content-type")?.includes("application/json")) {
		const body = await request.clone().json().catch(() => null) as
			| Record<string, unknown>
			| null;
		if (body) {
			for (const field of CALLBACK_FIELDS) {
				if (field in body && body[field] != null &&
					!isAllowedCallbackUrl(body[field], canonicalOrigin)) return false;
			}
		}
	}
	return true;
}

/**
 * Route entry: flag off (MEMBER_AUTH_ENABLED !== "1") = 404, no hint
 * the door exists. Enabled-but-misconfigured = 500, category-only log.
 */
export async function handleMemberAuthRequest(
	request: Request,
	env: MemberAuthEnv | null | undefined,
	locals?: unknown,
	deps: MemberAuthDeps = {},
): Promise<Response> {
	if (!memberAuthEnabled(env))
		return new Response("Not found", { status: 404 });
	try {
		const { origin } = canonicalBaseUrl(env!);
		if (!(await hasOnlyAllowedCallbacks(request, origin)))
			return Response.json(
				{ message: "Invalid callbackURL", code: "INVALID_CALLBACK_URL" },
				{ status: 403 },
			);
		const auth = createMemberAuth(env!, {
			...deps,
			waitUntil: deps.waitUntil ?? waitUntilFromLocals(locals),
		});
		return await auth.handler(request);
	} catch (err) {
		if (err instanceof MemberAuthConfigError) {
			console.error(`[member-auth] ${err.message}`);
			return Response.json({ error: "Member auth is not configured." }, { status: 500 });
		}
		console.error(
			`[member-auth] handler failed: ${err instanceof Error ? err.name : "unknown"}`,
		);
		return Response.json({ error: "Member auth failed." }, { status: 500 });
	}
}

/**
 * Resolve the Workers env for the route. Primary: `cloudflare:workers`
 * (dynamic import, d1-session-driver pattern). Fallback:
 * `virtual:emdash/env`, the seam store.ts/ratelimit.ts already use.
 * Returns null when neither is available (local tooling) — the route
 * then answers 404 (flag unseen) instead of crashing.
 */
export async function resolveMemberAuthEnv(): Promise<MemberAuthEnv | null> {
	try {
		const { env } = await import("cloudflare:workers");
		if (env && typeof env === "object") return env as unknown as MemberAuthEnv;
	} catch {
		/* not running on Workers: try the EmDash virtual env */
	}
	try {
		const { env } = (await import("virtual:emdash/env")) as {
			env: Record<string, unknown>;
		};
		if (env && typeof env === "object") return env as MemberAuthEnv;
	} catch {
		/* neither seam available */
	}
	return null;
}
