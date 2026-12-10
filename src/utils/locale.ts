import { getI18nConfig } from "emdash";

/**
 * The default locale from the site's Astro `i18n` config, if it names a
 * language this runtime can format. Callers fall back to English when it's
 * undefined.
 */
export function getSiteLocale(): string | undefined {
	const locale = getI18nConfig()?.defaultLocale;
	if (!locale) return undefined;
	try {
		return Intl.DateTimeFormat.supportedLocalesOf(locale)[0];
	} catch {
		// Malformed tags such as "pt_BR" throw instead of matching nothing.
		return undefined;
	}
}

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

/** BCP 47 tag for Intl formatting ("id" -> "id-ID", anything else -> "en-US"). */
export function localeTag(locale: string | undefined): string {
	return locale === "id" ? "id-ID" : "en-US";
}

const DATE_FORMATS_KEY = Symbol.for("emdash:template-blog:date-formats");
const g = globalThis as Record<symbol, unknown>;
// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern
const dateFormats = (g[DATE_FORMATS_KEY] ??= new Map()) as Map<string, Intl.DateTimeFormat>;

/**
 * Formats a date in the given locale (or the site's default locale when
 * omitted, or US English without one).
 */
export function formatDate(
	date: Date,
	month: "long" | "short",
	locale?: string,
): string {
	if (Number.isNaN(date.getTime())) return "Invalid Date";
	const tag = locale ? localeTag(locale) : (getSiteLocale() ?? "en-US");
	const key = `${tag}:${month}`;
	let format = dateFormats.get(key);
	if (!format) {
		format = new Intl.DateTimeFormat(tag, { year: "numeric", month, day: "numeric" });
		dateFormats.set(key, format);
	}
	return format.format(date);
}
