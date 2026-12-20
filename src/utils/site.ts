import type { SiteSettings } from "emdash";
import { siteConfig } from "../../site.config";

// Defaults come from site.config.ts; EmDash site settings (runtime
// DB) win whenever they carry a value.
const DEFAULT_SITE_TITLE = siteConfig.siteName;
const DEFAULT_TITLE_SEPARATOR = "—";

/**
 * Site identity from the admin's settings. Cleared values stay cleared: only a
 * missing or blank title falls back, because the header always needs a name.
 */
export function resolveSiteIdentity(settings: Partial<SiteSettings> | undefined) {
	return {
		siteTitle: settings?.title?.trim() || DEFAULT_SITE_TITLE,
		siteTagline: settings?.tagline?.trim() ?? siteConfig.tagline.en,
		siteLogo: settings?.logo?.url ? settings.logo : null,
		titleSeparator: settings?.seo?.titleSeparator?.trim() || DEFAULT_TITLE_SEPARATOR,
	};
}
