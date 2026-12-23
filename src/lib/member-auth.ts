/**
 * Member auth (Better Auth) — the community member door.
 *
 * Contract: sdq-emdash-internal-better-auth-member-contract.md §6–§7.
 * Better Auth is the community ("tambak") door for every member tier;
 * EmDash auth stays the internal-team door. The flag is live in every
 * environment (MEMBER_AUTH_ENABLED === "1"); where the flag is off the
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
 *   BETTER_AUTH_URL              canonical origin per environment
 *                                (staging / production hostnames are
 *                                declared in wrangler.jsonc)
 *   EMDASH_OAUTH_GOOGLE_CLIENT_ID/SECRET
 *                                the one Google OAuth client per
 *                                environment, both doors (Henry
 *                                2026-12-17); it registers both redirect
 *                                URIs: <BETTER_AUTH_URL>/api/auth/callback/google
 *                                and EmDash's own callback. One name per
 *                                function (environment manifest).
 *   TURNSTILE_SECRET_KEY         Turnstile server-verify secret
 *
 * Deliberately NOT enabled (contract §2.3, §6): email+password, email
 * OTP, admin plugin, organization plugin. Tier/level/ban stay owned by
 * the community domain; Better Auth only proves who someone is.
 */
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { captcha, magicLink } from "better-auth/plugins";
import { siteConfig } from "../../site.config";
import { renderEmailTemplate } from "./email-outbox";
import { absoluteBrandUrl } from "../../plugins/community/src/brand";
import { escapeHtml, fullDateTime } from "./format";
import { hashedSessionDatabase } from "./member-auth-session-hash";

// The shared template may grow optional preheader/footerReason fields
// (email contract 2026-12-22); pass them defensively so this file
// typechecks against either signature.
const renderTemplate = renderEmailTemplate as (
	opts: Parameters<typeof renderEmailTemplate>[0]
		& { preheader?: string; footerReason?: string; brandUrl?: string },
) => string;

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
	EMDASH_OAUTH_GOOGLE_CLIENT_ID?: unknown;
	EMDASH_OAUTH_GOOGLE_CLIENT_SECRET?: unknown;
	TURNSTILE_SECRET_KEY?: unknown;
	[key: string]: unknown;
}

export interface MagicLinkEmail {
	email: string;
	url: string;
	token: string;
}

export interface MemberAuthDeps {
	/** Test seam / transport override. Default: the Mailketing plugin's
	 *  one site door (sendSiteEmail — pipeline when locals carry it,
	 *  declared direct fallback on anonymous routes). */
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
 * Default magic-link transport: the Mailketing plugin's one site door
 * (sendSiteEmail in plugins/mailketing/src/index.ts). When the request
 * locals carry the EmDash email pipeline it sends through the exclusive
 * email:deliver hook with source "system" (EmDash skips before/after
 * hooks for system mail, so no plugin hook can see or rewrite the
 * token link); anonymous magic-link requests get partial locals with
 * no pipeline, and the door's declared direct fallback sends with the
 * same plugin settings. No caller reads Mailketing settings or imports
 * the mailer itself anymore (kontrak tulang cron/email §3.2).
 *
 * Failure is loud but leak-free: log + throw a category only. The email
 * address, magic-link URL, and token never reach logs or errors.
 */
export const MAGIC_LINK_TRANSPORT_NOT_CONFIGURED =
	"member-auth: magic-link email transport not configured";
export const MAGIC_LINK_SEND_FAILED =
	"member-auth: magic-link email send failed";

export async function sendMagicLinkViaMailketing(
	data: MagicLinkEmail,
	locals?: unknown,
): Promise<void> {
	const { sendSiteEmail, SiteEmailNotConfiguredError } = await import(
		"../../plugins/mailketing/src/door"
	);
	// Brand: Manage-edited DB community name/logo/accent win, config
	// is the default. A relative logo path is absolutized against
	// the sign-in origin — email clients cannot resolve it otherwise.
	const brandInfo = await import("../../plugins/community/src/email")
		.then((m) => m.communityBrand())
		.catch(() => ({ name: siteConfig.community.name, logo: "", accent: "" }));
	const brand = brandInfo.name?.trim() || siteConfig.community.name;
	// One brand door: shared absolutize against the sign-in origin;
	// empty/unsafe logo renders the monogram in the template.
	const brandLogo = absoluteBrandUrl(brandInfo.logo, data.url) || undefined;
	// Concrete expiry clock: the token was minted moments ago with a
	// 15-minute life, so "until about HH:MM WITA" is honest and more
	// useful than a bare duration. The URL itself (and its token)
	// appears exactly once in the HTML — inside the button href —
	// and once in the text fallback; never in logs or errors.
	const expiresAt = fullDateTime(
		new Date(Date.now() + MAGIC_LINK_EXPIRES_IN_SECONDS * 1000).toISOString(),
	);
	const reason = `You received this because a sign-in link for ${brand} was requested for this email address.`;
	const html = renderTemplate({
		brand,
		brandLogo,
		accentColor: brandInfo.accent?.trim() || undefined,
		heading: `Sign in to ${brand}`,
		preheader: `Your one-time sign-in link for ${brand}, valid 15 minutes.`,
		footerReason: reason,
		bodyHtml:
			`<p style="font-size:16px;line-height:1.6;margin:0 0 8px">Use the button below to sign in. The link works once and expires in 15 minutes${expiresAt ? ` (until about ${escapeHtml(expiresAt)})` : ""}.</p>`
			+ `<p style="font-size:16px;line-height:1.6;margin:0 0 8px">Klik tombol di bawah untuk masuk. Tautan ini hanya bisa dipakai sekali dan kedaluwarsa dalam 15 menit${expiresAt ? ` (sampai sekitar ${escapeHtml(expiresAt)})` : ""}.</p>`
			+ `<p style="font-size:14px;line-height:1.6;margin:0">If the link says it was already used, request a new one from the sign-in page — some email scanners open links automatically. You can also sign in with Google. <strong>If you did not request this, ignore this email</strong> — nobody can sign in without the link.</p>`,
		ctaLabel: "Sign in / Masuk",
		ctaUrl: data.url,
	});
	try {
		await sendSiteEmail(
			locals,
			{
				to: data.email,
				subject: `${brand} — your sign-in link / tautan masuk kamu`,
				html,
				text: [
					`Sign in to ${brand} with this link (valid 15 minutes${expiresAt ? `, until about ${expiresAt}` : ""}, one use only):`,
					"",
					data.url,
					"",
					"Masuk ke " + brand + " dengan tautan yang sama di atas (berlaku 15 menit, hanya sekali pakai).",
					"If the link says it was already used, request a new one from the sign-in page —",
					"some email scanners open links automatically. You can also sign in with Google.",
					"If you did not request this, ignore this email.",
				].join("\n"),
			},
			"system",
		);
	} catch (err) {
		if (err instanceof SiteEmailNotConfiguredError) {
			console.error("[member-auth] magic-link email failed category=transport-not-configured");
			throw new Error(MAGIC_LINK_TRANSPORT_NOT_CONFIGURED);
		}
		// Provider error detail can echo recipient data; log the
		// category only (contract §11.8) and fail the request loudly.
		console.error("[member-auth] magic-link email failed category=send-failed");
		throw new Error(MAGIC_LINK_SEND_FAILED);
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

	// One Google OAuth client per environment, both doors (Henry
	// 2026-12-17). A half-set pair is a config error.
	const googleClientId = envString(env, "EMDASH_OAUTH_GOOGLE_CLIENT_ID");
	const googleClientSecret = envString(env, "EMDASH_OAUTH_GOOGLE_CLIENT_SECRET");
	if (!!googleClientId !== !!googleClientSecret)
		throw new MemberAuthConfigError(
			"EMDASH_OAUTH_GOOGLE_CLIENT_ID and EMDASH_OAUTH_GOOGLE_CLIENT_SECRET must be set together",
		);
	if (!googleClientId)
		console.error("[member-auth] google sign-in: client not configured (magic link only)");

	const turnstileSecret = envString(env, "TURNSTILE_SECRET_KEY");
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
			// the MCP subdomain (staff/SSO plane).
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
			// Bind locals so the magic-link door can use the EmDash email
			// pipeline when this request carries it.
			sendMagicLink:
				deps.sendMagicLink ?? ((data) => sendMagicLinkViaMailketing(data, locals)),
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
