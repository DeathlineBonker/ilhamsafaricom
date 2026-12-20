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
