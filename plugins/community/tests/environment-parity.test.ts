// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

/**
 * Environment parity guard (docs/environment-manifest.md): staging and
 * production are the same system. The only allowed differences are the
 * manifest §4 list — worker name, custom domain (production also
 * declares the www alias route, 301 to apex in src/worker.ts),
 * BETTER_AUTH_URL hostname, resource names/IDs, secret values,
 * production workers_dev:false. This test reads wrangler.jsonc +
 * both workflows
 * and goes red on any other difference, on a missing required secret
 * in a workflow, or on a workflow that skips empty secrets silently.
 */
const ROOT = new URL("../../../", import.meta.url).pathname;

function readJsonc(path: string): any {
	const raw = readFileSync(path, "utf8");
	// Strip // comments outside strings (wrangler.jsonc has no block
	// comments and no // inside string values except https:// URLs,
	// which the lookbehind for ':' protects).
	const stripped = raw.replace(/(?<!:)\/\/[^\n]*/g, "");
	return JSON.parse(stripped.replace(/,(\s*[}\]])/g, "$1"));
}

const wrangler = readJsonc(`${ROOT}wrangler.jsonc`);
const staging = wrangler.env.staging;
const production = wrangler.env.production;

const REQUIRED_SECRETS = [
	"CLOUDFLARE_API_TOKEN",
	"CLOUDFLARE_ACCOUNT_ID",
	"EMDASH_AUTH_SECRET",
	"EMDASH_ENCRYPTION_KEY",
	"EMDASH_PREVIEW_SECRET",
	"EMDASH_OAUTH_GOOGLE_CLIENT_ID",
	"EMDASH_OAUTH_GOOGLE_CLIENT_SECRET",
	"BETTER_AUTH_SECRET",
	"TURNSTILE_SITE_KEY",
	"TURNSTILE_SECRET_KEY",
	"COMMUNITY_HASH_SECRET",
];

/** Normalize an env block: replace manifest-allowed differences with a
 *  placeholder so the two blocks must then be deep-equal. */
function normalize(env: any): any {
	const clone = JSON.parse(JSON.stringify(env));
	delete clone.name;
	// Routes: the canonical hostname is a declared difference. The
	// production www alias is also declared (manifest §4) — drop it
	// here only after the route-shape test below has pinned it, so it
	// can neither appear nor vanish silently.
	clone.routes = (clone.routes ?? [])
		.filter((r: any) => !r.pattern.startsWith("www."))
		.map((r: any) => ({ ...r, pattern: "<hostname>" }));
	if (clone.vars?.BETTER_AUTH_URL) clone.vars.BETTER_AUTH_URL = "<url>";
	for (const db of clone.d1_databases ?? []) {
		db.database_name = "<db>";
		db.database_id = "<id>";
	}
	for (const b of clone.r2_buckets ?? []) b.bucket_name = "<bucket>";
	for (const kv of clone.kv_namespaces ?? []) kv.id = "<id>";
	return clone;
}

describe("environment parity (manifest)", () => {
	test("member auth ON in every environment", () => {
		expect(wrangler.vars.MEMBER_AUTH_ENABLED).toBe("1");
		expect(staging.vars.MEMBER_AUTH_ENABLED).toBe("1");
		expect(production.vars.MEMBER_AUTH_ENABLED).toBe("1");
	});

	test("BETTER_AUTH_URL hostname equals the custom domain route", () => {
		for (const env of [staging, production]) {
			const route = env.routes?.find((r: any) => r.custom_domain);
			expect(route).toBeTruthy();
			expect(env.vars.BETTER_AUTH_URL).toBe(`https://${route.pattern}`);
		}
	});

	test("route shape: production apex + www alias, staging one route", () => {
		const prod = production.routes.map((r: any) => r.pattern);
		expect(prod).toEqual(["ilhamsafari.com", "www.ilhamsafari.com"]);
		// Apex first: it is the canonical hostname (BETTER_AUTH_URL).
		expect(production.vars.BETTER_AUTH_URL).toBe(`https://${prod[0]}`);
		expect(staging.routes).toHaveLength(1);
		expect(staging.routes[0].pattern.startsWith("www.")).toBe(false);
	});

	test("env blocks identical outside manifest-allowed differences", () => {
		expect(normalize(production)).toEqual(normalize(staging));
	});

	test("top-level defaults match staging shape (no third system)", () => {
		expect(wrangler.vars.MEMBER_AUTH_ENABLED).toBe(
			staging.vars.MEMBER_AUTH_ENABLED,
		);
		expect(wrangler.triggers.crons).toEqual(staging.triggers.crons);
		expect(wrangler.triggers.crons).toEqual(production.triggers.crons);
	});

	for (const [name, file, envName] of [
		["staging", ".github/workflows/deploy-staging.yml", "staging"],
		["production", ".github/workflows/deploy-production.yml", "production"],
	] as const) {
		test(`${name} workflow: required secrets, ba migration, verify, no silent skip`, () => {
			// Parsed structure, not substring pins (mega P2): workflow
			// text IS the behaviour here, so assert its step/secret/
			// command structure. Reason kept in writing per contract.
			const wf = readFileSync(`${ROOT}${file}`, "utf8");
			const secretRefs = new Set(
				[...wf.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]));
			for (const secret of REQUIRED_SECRETS)
				expect(secretRefs.has(secret)).toBe(true);
			const steps = [...wf.matchAll(/^\s*- name:\s*(.+)$/gm)]
				.map((m) => m[1].trim());
			// Empty required secret must fail, never be skipped silently:
			// a validate step exists and no conditional-skip pattern.
			expect(steps.some((s) => /validate.*secret/i.test(s))).toBe(true);
			expect(/if \(process\.env\[k\]\)/.test(wf)).toBe(false);
			expect(/missing required secret/.test(wf)).toBe(true);
			// ba_* + bootstrap migrations applied to the target D1, and
			// the referenced files really exist in the repo.
			const migrationRefs = new Set(
				[...wf.matchAll(/(migrations\/[\w.]+\.sql)/g)].map((m) => m[1]));
			for (const mig of ["migrations/0001_member_auth_ba_tables.sql",
				"migrations/0002_bootstrap_system_data.sql"]) {
				expect(migrationRefs.has(mig)).toBe(true);
				expect(existsSync(`${ROOT}${mig}`)).toBe(true);
			}
			const envArgs = new Set(
				[...wf.matchAll(/--env\s+(\w+)/g)].map((m) => m[1]));
			expect(envArgs).toEqual(new Set([envName]));
			// Test suite gates the deploy; verify step runs after deploy.
			const runLines = [...wf.matchAll(/^\s*run:\s*(.+)$/gm)]
				.map((m) => m[1]);
			expect(runLines.some((r) => /^bun test\b/.test(r.trim()))).toBe(true);
			const verifyAt = steps.findIndex((s) => /verify/i.test(s));
			const deployAt = steps.findIndex((s) => /deploy/i.test(s));
			expect(verifyAt).toBeGreaterThan(deployAt);
		});
	}

	test("manifest declares every required secret", () => {
		const manifest = readFileSync(
			`${ROOT}docs/environment-manifest.md`,
			"utf8",
		);
		const declared = new Set(
			[...manifest.matchAll(/\b[A-Z][A-Z_]{5,}\b/g)].map((m) => m[0]));
		for (const secret of REQUIRED_SECRETS)
			expect(declared.has(secret)).toBe(true);
	});
});
