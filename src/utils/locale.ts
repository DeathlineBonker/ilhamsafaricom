// Locale URL helpers. Date formatting lives in src/lib/format.ts
// (one owner, mega D2).

/** URL prefix for a non-default locale ("" for English). */
export function localePrefix(locale: string | undefined): string {
	return locale === "id" ? "/id" : "";
}

/** Prefix a site-relative path with the locale ("/" becomes "/id" for id). */
export function localizePath(path: string, locale: string | undefined): string {
	const prefix = localePrefix(locale);
	if (!prefix) return path;
	return path === "/" ? prefix : `${prefix}${path}`;
}

/**
 * The bare slug of a content entry. `entry.id` is the slug for the default
 * locale but "locale/slug" for other locales (EmDash prefixes the route id
 * with the locale whenever i18n routing would prefix the URL), so build
 * URLs from `data.slug` — the raw slug — never from `entry.id`.
 */
export function entrySlug(entry: {
	id: string;
	data?: { slug?: string | null };
}): string {
	return entry.data?.slug ?? entry.id;
}

/** Manual language choice cookie (priority 1, never overridden). */
export const SITE_LANG_COOKIE = "site-lang";

const BOT_UA = /bot|crawler|spider|facebookexternalhit|twitterbot|linkedinbot|telegrambot|whatsapp|slackbot|discordbot|googlebot|bingbot|duckduckbot|yandex|baiduspider|applebot|preview/i;

/**
 * One owner for the website language decision (Henry 2026-12-27).
 * Priority: 0 bots never redirect, 1 stored manual choice,
 * 2 explicit inner URL never forced (root entry only),
 * 3 Accept-Language, 4 geo country fallback, 5 default en.
 * Returns the locale to redirect to, or null to serve as-is.
 */
export function decideLocale(o: {
	pathname: string;
	cookie?: string | null;
	acceptLanguage?: string | null;
	country?: string | null;
	userAgent?: string | null;
}): "en" | "id" | null {
	if (o.userAgent && BOT_UA.test(o.userAgent)) return null;
	const isRoot = o.pathname === "/" || o.pathname === "/id" || o.pathname === "/id/";
	if (!isRoot) return null;
	const current = o.pathname.startsWith("/id") ? "id" : "en";
	let wanted: "en" | "id" | null = null;
	if (o.cookie === "en" || o.cookie === "id") wanted = o.cookie;
	if (!wanted && o.acceptLanguage) {
		const langs = o.acceptLanguage.split(",")
			.map((part) => {
				const [tag, ...params] = part.trim().split(";");
				const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
				return { tag: tag.toLowerCase(), q: q ? parseFloat(q.slice(2)) || 0 : 1 };
			})
			.filter((l) => l.q > 0)
			.sort((a, b) => b.q - a.q);
		for (const { tag } of langs) {
			if (tag === "id" || tag.startsWith("id-")) { wanted = "id"; break; }
			if (tag === "en" || tag.startsWith("en-")) { wanted = "en"; break; }
		}
	}
	if (!wanted && o.country) wanted = o.country.toUpperCase() === "ID" ? "id" : "en";
	if (!wanted) wanted = "en";
	return wanted === current ? null : wanted;
}
