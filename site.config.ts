// THE one identity config for the personal website (Fase 4 repo
// split: the community product lives in the nulis-in repo; this
// repo is ilhamsafari.com only). Runtime data still wins where it
// exists: EmDash site settings (title/tagline/logo) override
// these defaults. The community block below is only a door: name,
// description and hostnames for links from this website to the
// community on its own hostname. No community system lives here.
export interface SiteSocialLink {
  platform: string;
  label: string;
  url: string;
  icon: string;
}

export const personalDeployment = {
  stagingHostname: "dev.ilhamsafari.com",
  productionHostname: "ilhamsafari.com",
};

export const siteConfig = {
  siteName: "Ilham Safari",
  legalName: "PT. ILHAM POLYMATH ORCHESTRA",
  domain: "ilhamsafari.com",
  tagline: {
    en: "Websites and systems for human and AI collaboration.",
    id: "Website dan sistem untuk kolaborasi manusia dan AI",
  },
  contactEmail: "hello@ilhamsafari.com",
  // Sender identity: NO noreply — every email must be replyable.
  // The From address stays on the Mailketing-verified
  // sdq.nulis.in domain until ilhamsafari.com is verified as a
  // sending domain there; replies route to a monitored inbox. A
  // from name/email saved in Mailketing plugin settings overrides
  // these defaults at send time.
  mailFromName: "Ilham Safari",
  mailFromEmail: "team@sdq.nulis.in",
  community: {
    name: "Self Dev Quest",
    description:
      "A community for people building a normal, capable life: clear mind, honest work, steady growth.",
    stagingHostname: "sdq-dev.nulis.in",
    productionHostname: "sdq.nulis.in",
  },
  socialLinks: [
    {
      platform: "facebook",
      label: "Facebook",
      url: "https://www.facebook.com/ilhamsafaricom/",
      icon: "ph:facebook-logo",
    },
    {
      platform: "instagram",
      label: "Instagram",
      url: "https://www.instagram.com/sdq.is",
      icon: "ph:instagram-logo",
    },
    {
      platform: "threads",
      label: "Threads",
      url: "https://www.threads.net/@sdq.is",
      icon: "ph:threads-logo",
    },
    {
      platform: "linkedin",
      label: "LinkedIn",
      url: "https://www.linkedin.com/in/ilham-safari/",
      icon: "ph:linkedin-logo",
    },
    {
      platform: "pinterest",
      label: "Pinterest",
      url: "https://www.pinterest.com/ilhamsafaricom",
      icon: "ph:pinterest-logo",
    },
    {
      platform: "youtube",
      label: "YouTube",
      url: "https://www.youtube.com/@m.ilhamsafari",
      icon: "ph:youtube-logo",
    },
    {
      platform: "tiktok",
      label: "TikTok",
      url: "https://www.tiktok.com/@ilhamsafari.com",
      icon: "ph:tiktok-logo",
    },
    {
      platform: "telegram-channel",
      label: "Telegram Channel",
      url: "https://t.me/ilhamsafarichannel",
      icon: "ph:telegram-logo",
    },
  ] as SiteSocialLink[],
  manifest: {
    backgroundColor: "#FBF9F5",
    themeColor: "#3F5244",
    websiteIcon: "/brand/is-icon-2026-12-27-512.png",
    websiteFavicon: "/brand/is-icon-2026-12-27-favicon-32.png",
  },
};

// Community door from the website (Henry 2026-12-28): website
// staging -> community staging, website production -> community
// production. One door; null = not a website hostname.
export function communityUrlForWebsiteHostname(hostname: string): string | null {
  if (hostname === personalDeployment.stagingHostname)
    return `https://${siteConfig.community.stagingHostname}/`;
  if (hostname === personalDeployment.productionHostname
    || hostname === `www.${personalDeployment.productionHostname}`)
    return `https://${siteConfig.community.productionHostname}/`;
  return null;
}

/** Legacy door: the old website address of the community
 *  (/community/sdq...) 301s to the production community
 *  hostname, short path + query (referral ref) intact. Website
 *  staging host is never claimed. */
export function legacyCommunityRedirect(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host !== siteConfig.domain && host !== `www.${siteConfig.domain}`)
    return null;
  if (url.pathname !== "/community/sdq"
    && !url.pathname.startsWith("/community/sdq/")) return null;
  const short = url.pathname.slice("/community/sdq".length) || "/";
  return `https://${siteConfig.community.productionHostname}${short}${url.search}`;
}

/** Web app manifest, served by the worker (static public files
 *  run before the worker). */
export function manifestForHostname(): string {
  return JSON.stringify({
    name: siteConfig.siteName,
    short_name: siteConfig.siteName,
    start_url: "/",
    display: "standalone",
    background_color: siteConfig.manifest.backgroundColor,
    theme_color: siteConfig.manifest.themeColor,
    icons: [{
      src: siteConfig.manifest.websiteIcon,
      sizes: "512x512",
      type: "image/png",
    }],
  });
}
