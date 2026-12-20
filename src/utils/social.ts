// Adapter: social profiles live in site.config.ts (one identity
// owner); this module keeps the SOCIAL_LINKS door existing
// components import.
import { siteConfig, type SiteSocialLink } from "../../site.config";

export type SocialLink = SiteSocialLink;

export const SOCIAL_LINKS: SocialLink[] = siteConfig.socialLinks;
