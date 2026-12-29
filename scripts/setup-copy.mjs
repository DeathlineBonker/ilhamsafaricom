#!/usr/bin/env node
/**
 * setup-copy — the one setup door for a fresh copy of this system
 * (docs/environment-manifest.md §5). Run once per copy, in the copy's
 * own Cloudflare account:
 *
 *   npm run setup:copy -- --name <slug> --domain <apex-domain> \
 *     [--staging-domain <host>] [--dry-run]
 *   Staging komunitas default <nama>-dev.<domain>, pola baku
 *   client (production <nama>.<domain> / custom domain).
 *
 * What it does, per environment (staging + production):
 *   - creates (or reuses, by name) the D1 database, R2 bucket and the
 *     SESSION / MCP_SSO_KV / SEARCH_CACHE_KV / OAUTH_KV KV namespaces via the
 *     Wrangler CLI;
 *   - writes worker/database/bucket names, resource IDs, custom
 *     domain routes and BETTER_AUTH_URL into wrangler.jsonc, so the
 *     copy's codebase is its own source of truth (IDs are not
 *     secrets);
 *   - keeps ratelimit namespace IDs different between environments;
 *   - prints the remaining manual checklist (secrets, OAuth,
 *     Turnstile, first-admin wizard, email DNS).
 *
 * Idempotent: running it twice reuses existing resources by name and
 * rewrites the same config values — it never creates duplicates and
 * never touches another copy's resources (names are slug-scoped).
 * --dry-run prints the plan and checklist without creating anything
 * or writing files.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER = join(ROOT, "wrangler.jsonc");

function parseArgs(argv) {
	const args = { dryRun: false };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--dry-run") args.dryRun = true;
		else if (a === "--name") args.name = argv[++i];
		else if (a === "--domain") args.domain = argv[++i];
		else if (a === "--staging-domain") args.stagingDomain = argv[++i];
		else throw new Error(`unknown argument: ${a}`);
	}
	if (!args.name || !/^[a-z0-9][a-z0-9-]*$/.test(args.name))
		throw new Error("--name <slug> is required (lowercase letters, digits, dashes)");
	if (!args.domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(args.domain))
		throw new Error("--domain <apex-domain> is required, e.g. example.com");
	// Pola baku client: production <nama>.<domain>, staging
	// komunitas <nama>-dev.<domain> (website staging dev.<domain>
	// tetap route kedua selama transisi).
	args.stagingDomain ??= `${args.name}-dev.${args.domain}`;
	return args;
}

function wrangler(args, { json = false } = {}) {
	const out = execFileSync("npx", ["wrangler", ...args], {
		cwd: ROOT,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
	});
	return json ? JSON.parse(out.slice(out.indexOf("["))) : out;
}

/** Existing resources by name, so a rerun reuses instead of duplicating. */
function existing() {
	const d1 = new Map(
		wrangler(["d1", "list", "--json"], { json: true }).map((d) => [d.name, d.uuid]),
	);
	const kv = new Map(
		wrangler(["kv", "namespace", "list"], { json: true }).map((n) => [n.title, n.id]),
	);
	const r2 = new Set(
		[...wrangler(["r2", "bucket", "list"]).matchAll(/^name:\s+(\S+)$/gm)].map((m) => m[1]),
	);
	return { d1, kv, r2 };
}

function ensureResources(envName, slug, found, dryRun) {
	const worker = `${slug}-${envName}`;
	const dbName = worker;
	const bucket = `${worker}-media`;
	const kvTitles = {
		SESSION: `${worker}-session`,
		MCP_SSO_KV: `${worker}-mcp-sso`,
		SEARCH_CACHE_KV: `${worker}-search-cache`,
		OAUTH_KV: `${worker}-oauth`,
	};
	if (dryRun) {
		console.log(
			`[dry-run] ${envName}: D1 ${dbName}, R2 ${bucket}, KV ${Object.values(kvTitles).join(", ")} (create-or-reuse by name)`,
		);
		return { worker, dbName, dbId: "<created-by-setup>", bucket, kvIds: Object.fromEntries(Object.keys(kvTitles).map((k) => [k, "<created-by-setup>"])) };
	}
	if (!found.d1.has(dbName)) {
		console.log(`creating D1 ${dbName}`);
		wrangler(["d1", "create", dbName]);
		found.d1 = new Map(wrangler(["d1", "list", "--json"], { json: true }).map((d) => [d.name, d.uuid]));
	}
	if (!found.r2.has(bucket)) {
		console.log(`creating R2 bucket ${bucket} (R2 must be activated on the account first)`);
		wrangler(["r2", "bucket", "create", bucket]);
		found.r2.add(bucket);
	}
	const kvIds = {};
	for (const [binding, title] of Object.entries(kvTitles)) {
		if (!found.kv.has(title)) {
			console.log(`creating KV namespace ${title}`);
			wrangler(["kv", "namespace", "create", title]);
			found.kv = new Map(wrangler(["kv", "namespace", "list"], { json: true }).map((n) => [n.title, n.id]));
		}
		kvIds[binding] = found.kv.get(title);
	}
	return { worker, dbName, dbId: found.d1.get(dbName), bucket, kvIds };
}

/**
 * Rewrite wrangler.jsonc values in place, preserving comments.
 * The file shape is fixed by the parity test: top-level shared shape,
 * then env.staging, then env.production. Values are replaced in
 * document order; any unexpected count aborts before writing.
 */
function rewriteConfig(text, staging, personal, production, personalProduction, args) {
	const plan = [
		// worker names: top-level (local default) + staging + production
		[/^(\t+"name":\s*")[^"]+(")/gm, [staging.worker, staging.worker, personal.worker, production.worker, personalProduction.worker]],
		// routes: community staging, website staging, community
		// production (<nama>.<domain>), website apex, www alias
		[/("pattern":\s*")[^"]+(")/g, [args.stagingDomain, `dev.${args.domain}`, `${args.name}.${args.domain}`, args.domain, `www.${args.domain}`]],
		[/("BETTER_AUTH_URL":\s*")[^"]+(")/g, [`https://${args.stagingDomain}`, `https://dev.${args.domain}`, `https://${args.name}.${args.domain}`, `https://${args.domain}`]],
		[/("database_name":\s*")[^"]+(")/g, [staging.dbName, personal.dbName, production.dbName, personalProduction.dbName]],
		[/("database_id":\s*")[^"]+(")/g, [staging.dbId, personal.dbId, production.dbId, personalProduction.dbId]],
		[/("bucket_name":\s*")[^"]+(")/g, [staging.bucket, personal.bucket, production.bucket, personalProduction.bucket]],
		[
			/("binding":\s*"(?:SESSION|MCP_SSO_KV|SEARCH_CACHE_KV|OAUTH_KV)",\s*"id":\s*")[^"]+(")/g,
			[
				staging.kvIds.SESSION, staging.kvIds.MCP_SSO_KV, staging.kvIds.SEARCH_CACHE_KV, staging.kvIds.OAUTH_KV,
				personal.kvIds.SESSION, personal.kvIds.SEARCH_CACHE_KV,
				production.kvIds.SESSION, production.kvIds.MCP_SSO_KV, production.kvIds.SEARCH_CACHE_KV, production.kvIds.OAUTH_KV,
				personalProduction.kvIds.SESSION, personalProduction.kvIds.SEARCH_CACHE_KV,
			],
		],
	];
	let out = text;
	for (const [pattern, values] of plan) {
		const found = [...out.matchAll(pattern)].length;
		if (found !== values.length)
			throw new Error(
				`wrangler.jsonc shape changed: ${pattern} matched ${found}, expected ${values.length}. Aborting, nothing written.`,
			);
		let i = 0;
		out = out.replace(pattern, (_m, pre, post) => `${pre}${values[i++]}${post}`);
	}
	// Ratelimit counters must never be shared between environments:
	// if staging and production namespace IDs collide, shift
	// production's block until it is disjoint.
	const ids = [...out.matchAll(/"namespace_id":\s*"(\d+)"/g)].map((m) => m[1]);
	if (ids.length !== 36) throw new Error(`expected 36 ratelimit namespaces, found ${ids.length}. Aborting.`);
	const stagingIds = new Set(ids.slice(0, 8));
	if (ids.slice(8).some((id) => stagingIds.has(id))) {
		let shift = 100;
		while (ids.slice(8).some((id) => stagingIds.has(String(Number(id) + shift)))) shift += 100;
		let i = 0;
		out = out.replace(/("namespace_id":\s*")(\d+)(")/g, (_m, pre, id, post) =>
			`${pre}${i++ < 8 ? id : String(Number(id) + shift)}${post}`,
		);
	}
	return out;
}

function checklist(args) {
	return `
Remaining manual steps (once per copy — docs/environment-manifest.md §5):
1. Cloudflare: domain zone active on this account; R2 activated
   (subscription checkout, free tier is fine).
2. GitHub Environments "staging" and "production": fill every secret
   named in .env.example (values differ per environment). Template
   repos do not copy secrets — this step is always manual.
3. Google OAuth: ONE GCP project per community in the owner's own
   Google account (consent branding is per project — a shared
   project shows the wrong name at login). Branding app name =
   community name, support email team@${args.name}.${args.domain},
   authorized domain verified in Search Console, verify branding,
   publish before general members. Two Web clients (staging
   ${args.stagingDomain}, production ${args.name}.${args.domain}),
   redirect URIs per client:
   https://<hostname>/_emdash/api/auth/oauth/google/callback
   https://<hostname>/api/auth/callback/google
   Secret dialogs show once: store into the GitHub Environment in
   the same session, never chat/repo/logs.
4. Turnstile widget per hostname; allowed hostnames must include
   BOTH ${args.stagingDomain} and ${args.name}.${args.domain}
   (a missing hostname silently kills magic link). Keys go into
   the GitHub Environments; prove magic-link send+sign-in.
5. Email: replyable senders, never noreply — team@${args.name}.${args.domain}
   (transactional + consent support) and news@${args.name}.${args.domain}
   (recap + broadcast), same addresses staging+production, declared
   in site.config.ts. Mailketing sender domain verified
   (SPF/DKIM/DMARC records); Email Routing for the community
   subdomain routes team@/news@ to the owner's monitored inbox.
6. Run the Deploy Staging workflow. On a fresh database the
   bootstrap step (0002) defers with a loud warning until EmDash
   tables exist.
7. FIRST ADMIN, immediately after first deploy: open
   https://${args.stagingDomain}/_emdash/admin and complete the
   EmDash setup wizard (passkey is bound to the hostname) before
   announcing the address — whoever reaches the wizard first
   becomes admin. Then rerun the workflow so bootstrap applies.
8. First community owner: the first member who signs in claims
   ownership. Make sure that is the owner, before going public.
9. Production: same wizard + owner steps on
   https://${args.name}.${args.domain} after the manual Deploy
   Production run. The website apex https://${args.domain} stays
   on the same Worker; its /community/<slug>/* 301s to the
   community production hostname.`;
}

function main() {
	const args = parseArgs(process.argv.slice(2));
	const found = args.dryRun ? { d1: new Map(), kv: new Map(), r2: new Set() } : existing();
	const staging = ensureResources("staging", args.name, found, args.dryRun);
	// Fase 2C-2: deployment pribadi staging, EmDash saja.
	const personal = ensureResources("personal-staging", args.name.replace(/com$/, ""), found, args.dryRun);
	const production = ensureResources("production", args.name, found, args.dryRun);
	const personalProduction = ensureResources("personal-production", args.name.replace(/com$/, ""), found, args.dryRun);
	const next = rewriteConfig(readFileSync(WRANGLER, "utf8"), staging, personal, production, personalProduction, args);
	if (args.dryRun) {
		console.log("[dry-run] wrangler.jsonc would be rewritten with the names/IDs above; nothing written.");
	} else {
		writeFileSync(WRANGLER, next);
		console.log("wrangler.jsonc updated — commit it in this copy's repo.");
	}
	console.log(checklist(args));
}

main();
