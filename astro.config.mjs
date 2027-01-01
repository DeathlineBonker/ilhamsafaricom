import cloudflare from "@astrojs/cloudflare";
import { cacheCloudflare } from "@astrojs/cloudflare/cache";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { d1, r2 } from "@emdash-cms/cloudflare";
import icon from "astro-iconset";
import { defineConfig, fontProviders } from "astro/config";
import emdash from "emdash/astro";
import { google } from "emdash/auth/providers/google";
import { Features } from "lightningcss";
import { mailketingDescriptor } from "./plugins/mailketing/src/index.ts";
import { emailInboxDescriptor } from "./plugins/email-inbox/src/index.ts";
import { analyticsDescriptor } from "./plugins/analytics/src/index.ts";

// Canonical public origin per deploy environment (workflows set SITE_ENV at
// build time). EmDash siteUrl pins OAuth/login redirects, CSRF origin and
// passkey origin to one hostname; without it the request hostname decides,
// and the host-only session cookie breaks across apex/www/workers.dev.
// Single owner: wrangler.jsonc env.<env>.vars.BETTER_AUTH_URL — the same
// declared value the deploy workflows read, rewritten per copy by
// scripts/setup-copy.mjs. An unknown SITE_ENV fails the build loudly;
// unset SITE_ENV is local dev only (no pinned origin).
import { readFileSync } from "node:fs";

function siteUrlForEnv() {
	const env = process.env.SITE_ENV;
	if (!env) return undefined;
	if (env !== "personal-staging" && env !== "personal-production")
		throw new Error(
			`Unknown SITE_ENV "${env}": expected "personal-staging" or "personal-production" (unset = local dev).`,
		);
	const raw = readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8");
	const cfg = JSON.parse(
		raw.replace(/(?<!:)\/\/[^\n]*/g, "").replace(/,(\s*[}\]])/g, "$1"),
	);
	const url = cfg.env?.[env]?.vars?.BETTER_AUTH_URL;
	if (!url)
		throw new Error(
			`wrangler.jsonc env.${env}.vars.BETTER_AUTH_URL is missing; run scripts/setup-copy.mjs or declare it.`,
		);
	return url;
}
const siteUrl = siteUrlForEnv();
// Fase 4: website pribadi = EmDash CMS + email-inbox +
// mailketing (contact form) + analytics. Plugin komunitas/
// payment/connected-apps hidup di repo nulis-in.

export default defineConfig({
	output: "server",
	// Prefetch tetap mati: tidak ada link yang boleh ikut
	// ter-prefetch tanpa keputusan eksplisit.
	prefetch: { prefetchAll: false, defaultStrategy: "hover" },
	// Bilingual site: English is the default (no URL prefix), Indonesian
	// lives under /id/. EmDash reads this Astro i18n config and resolves
	// content, menus, and search per locale (Astro.currentLocale).
	i18n: {
		defaultLocale: "en",
		locales: ["en", "id"],
		// Astro 7: routing is "manual" or { prefixDefaultLocale }.
		// prefixDefaultLocale: false = default locale (en) unprefixed,
		// other locales prefixed (/id/).
		routing: { prefixDefaultLocale: false },
	},
	adapter: cloudflare(),
	// Sesi sliding batas keras (keputusan Henry 2026-12-16): idle 14 hari
	// sliding ditegakkan driver D1 (aktivitas menggeser expiry), batas
	// keras 90 hari sejak login tidak bisa dilewati aktivitas apa pun.
	// Astro hanya menerbitkan ulang cookie/entry saat login, jadi ttl dan
	// cookie maxAge = batas keras 90 hari; tanpa maxAge cookie mati saat
	// browser ditutup. Tiga angka ini satu bahasa, ubah bersamaan.
	// Driver D1, bukan KV bawaan adapter: KV eventually consistent membuat
	// sesi yang baru ditulis callback login tidak terlihat request berikutnya
	// di colo lain -> bounce balik ke halaman auth (login loop 2026-12-16).
	// D1 strongly consistent. Ganti store = semua sesi lama invalid sekali.
	session: {
		driver: {
			entrypoint: new URL("./src/lib/d1-session-driver.ts", import.meta.url),
			// d1Binding, bukan binding: adapter Cloudflare menimpa opsi
			// `binding` dengan objek KV SESSION tiap request (untuk driver
			// KV bawaannya), yang membuat login segar gagal total.
			config: { d1Binding: "DB", idleTtl: 1209600, hardCapTtl: 7776000 },
		},
		ttl: 7776000, // 90 * 24 * 60 * 60, batas keras
		cookie: { maxAge: 7776000 },
	},
	// Edge cache (Workers Cache via Astro route caching):
	// anonymous visitor renders of the listed routes are served
	// without running the Worker/D1. Short TTLs bound staleness;
	// tags allow targeted purge. No Cache API middleware
	// (PR #134 404 lesson).
	cache: { provider: cacheCloudflare() },
	routeRules: {
		// Fase 6f: course detail anon = same pattern as tabs; auth-cookie
		// renders stay private/no-store (seo.cacheHeadersFor), gate reads
		// happen inside the anon render itself, never shared to members.
		// Marketing pages already pass EmDash cacheHints; bound them
		// explicitly instead of the provider 2h default.
		// "/" intentionally uncached: language entry redirect must reach the Worker per visitor.
		"/posts": { maxAge: 300, swr: 600, tags: ["posts", "all"] },
		"/posts/[slug]": { maxAge: 300, swr: 600, tags: ["posts", "all"] },
		"/[slug]": { maxAge: 300, swr: 600, tags: ["pages", "all"] },
		// "/id" intentionally uncached: language entry redirect.
		"/id/posts": { maxAge: 300, swr: 600, tags: ["posts", "all"] },
		"/id/posts/[slug]": { maxAge: 300, swr: 600, tags: ["posts", "all"] },
		"/id/[slug]": { maxAge: 300, swr: 600, tags: ["pages", "all"] },
	},
	image: {
		layout: "constrained",
		responsiveStyles: true,
	},
	vite: {
		// Tailwind v4 via Vite (plugin admin surfaces).
		plugins: [tailwindcss()],
		css: {
			// Keep light-dark() native so the footer theme switcher works in
			// production. For older browsers, Lightning CSS otherwise rewrites
			// it into variables that follow only prefers-color-scheme, which the
			// :root.light / :root.dark color-scheme rules in Base.astro can't
			// reach. Browsers without light-dark() get the light fallback in
			// tokens.css.
			lightningcss: { exclude: Features.LightDark },
		},
		ssr: {
			optimizeDeps: {
				// Pre-bundle so it isn't discovered mid-render, which would trigger
				// a Vite dep re-optimization and break in-flight worker imports
				// under the Cloudflare dev runner (workerd).
				include: ["astro-iconset/components"],
			},
		},
	},
	integrations: [
		react(),
		icon({
			// Only ship the Phosphor icons actually referenced in templates,
			// not the full @iconify-json/ph set (which adds megabytes to the
			// deployed worker bundle).
			include: {
				ph: [
					"arrow-right",
					"bell-simple",
					"buildings",
					"chart-bar",
					"chat-circle",
					"check",
					"check-circle",
					"clock",
					"cloud",
					"code",
					"currency-dollar",
					"envelope",
					"facebook-logo",
					"file-text",
					"gauge",
					"globe",
					"heart",
					"instagram-logo",
					"leaf",
					"lifebuoy",
					"lightning",
					"linkedin-logo",
					"list",
					"lock",
					"map-pin",
					"pause",
					"phone",
					"play",
					"pinterest-logo",
					"plug",
					"plus",
					"shield-check",
					"sparkle",
					"star",
					"sun",
					"telegram-logo",
					"thermometer-simple",
					"threads-logo",
					"tiktok-logo",
					"trend-up",
					"users-three",
					"x",
					"youtube-logo",
				],
			},
		}),
		emdash({
			...(siteUrl ? { siteUrl } : {}),
			database: d1({ binding: "DB", session: "auto", coalesce: true }),
			storage: r2({ binding: "MEDIA" }),
			plugins: [mailketingDescriptor, emailInboxDescriptor, analyticsDescriptor],
			authProviders: [google()],
			toolbar: "client",
		}),
	],
	fonts: [
		{
			provider: fontProviders.google(),
			name: "Inter",
			cssVariable: "--font-body",
			weights: [400, 500, 600, 700],
			fallbacks: ["sans-serif"],
		},
		{
			provider: fontProviders.google(),
			name: "Instrument Serif",
			cssVariable: "--font-display",
			weights: [400],
			styles: ["normal", "italic"],
			fallbacks: ["serif"],
		},
	],
	devToolbar: { enabled: false },
});
