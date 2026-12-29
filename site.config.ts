// THE one identity config for a copy of this system (portable phase B).
// A client copy changes identity HERE only. Runtime data still wins
// where it exists: EmDash site settings (title/tagline/logo) and the
// community name/description edited in Manage override these values;
// this file is the default/seed those surfaces fall back to.
// The community slug is a system identity (URLs, cookies, tokens,
// database ids): changing it is a migration, not a rename.
export interface SiteSocialLink {
  platform: string;
  label: string;
  url: string;
  icon: string;
}

// Fase 2C-2: deployment pribadi staging (EmDash saja) vs
// deployment komunitas. Satu pintu identitas per deployment;
// brand rumah sebelah tidak bocor ke deployment pribadi.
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
  // Sender identity (Henry 2026-12-27): NO noreply — every email
  // must be replyable. Transactional mail and the Google consent
  // support email share team@ on the community production
  // hostname (same address staging + production); recap and
  // broadcast use news@ so their reputation never drags magic links. Mailketing
  // has no reply-to, so replies land on the From address itself:
  // both must route to a monitored inbox. A from name/email saved
  // in Mailketing plugin settings overrides these defaults at send
  // time — keep the saved values aligned too.
  mailFromName: "Self Dev Quest",
  mailFromEmail: "team@sdq.nulis.in",
  community: {
    id: "sdq",
    slug: "sdq",
    name: "Self Dev Quest",
    description:
      "Self Dev Quest adalah komunitas untuk belajar membangun sistem digital menggunakan AI, sistem yang bekerja untukmu, bukan sekadar tools yang kamu coba lalu tinggalkan. Website, automation, internal tools, MVP, AI workspace, atau bentuk lain yang pekerjaanmu butuhkan. Kamu yang menentukan project-nya, kami bantu kamu menyelesaikannya.",
    // Pola baku client (Henry 2026-12-27): production
    // <nama>.nulis.in, staging <nama>-dev.nulis.in, dua deployment
    // sendiri per client. Fase 1 membuktikan staging; production
    // hostname menyusul fase berikutnya.
    stagingHostname: "sdq-dev.nulis.in",
    productionHostname: "sdq.nulis.in",
    // Brand hostname (Fase 1B): community surfaces title/og/manifest
    // carry the community brand, never the website brand.
    titleSuffix: "Self Dev Quest",
    supportEmail: "team@sdq.nulis.in",
    broadcastEmail: "news@sdq.nulis.in",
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
  // MCP platform origin for the SSO bridge; empty string disables
  // SSO cleanly (the /sso route answers 404).
  // Web app manifest per surface, served by the worker (static
  // public files run before the worker and cannot vary by host).
  manifest: {
    backgroundColor: "#FBF9F5",
    themeColor: "#3F5244",
    websiteIcon: "/brand/is-icon-2026-12-27-512.png",
    websiteFavicon: "/brand/is-icon-2026-12-27-favicon-32.png",
    communityIcon: "/brand/sdq-icon-2026-12-28-512.png",
    communityFavicon: "/brand/sdq-icon-2026-12-28-favicon-32.png",
  },
  mcpUrl: "https://mcp.ilhamsafari.com",
};

// Pola community card/section homepage website (Henry 2026-12-28):
// website staging -> komunitas staging, website production ->
// komunitas production. Satu pintu; null = bukan hostname website.
export function communityUrlForWebsiteHostname(hostname: string): string | null {
  if (hostname === personalDeployment.stagingHostname)
    return `https://${siteConfig.community.stagingHostname}/`;
  if (hostname === personalDeployment.productionHostname
    || hostname === `www.${personalDeployment.productionHostname}`)
    return `https://${siteConfig.community.productionHostname}/`;
  return null;
}
