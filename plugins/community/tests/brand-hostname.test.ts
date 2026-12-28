// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { siteConfig } from "../../../site.config";
import { faviconPathForHostname, manifestForHostname, shortenCommunityHrefs } from "../src/constants";

/** Fase 1B brand hostname: config/manifest behaviour plus
 *  absence locks for the dead brand leaks. Live HTTP acceptance
 *  (root/sign-in/manifest/favicon per host) proves the rendered
 *  surfaces; helpers are covered in hostname-routing/seo tests. */
const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

describe("brand hostname surfaces", () => {
  test("sender config: team@ mandatory/support, news@ broadcast, no noreply", () => {
    expect(siteConfig.mailFromEmail).toBe("team@sdq.nulis.in");
    expect(siteConfig.community.supportEmail).toBe("team@sdq.nulis.in");
    expect(siteConfig.community.broadcastEmail).toBe("news@sdq.nulis.in");
    expect(siteConfig.community.productionHostname).toBe("sdq.nulis.in");
    expect(siteConfig.community.stagingHostname).toBe("sdq-dev.nulis.in");
    expect(read("../../../site.config.ts")).not.toContain("noreply@");
  });
  test("community manifest is SDQ; website manifest stays website", () => {
    const community = JSON.parse(manifestForHostname("sdq-dev.nulis.in"));
    expect(community.name).toBe("Self Dev Quest");
    expect(community.start_url).toBe("/");
    expect(community.icons[0].src).toBe("/brand/sdq-icon-2026-12-28-512.png");
    const website = JSON.parse(manifestForHostname("dev.ilhamsafari.com"));
    expect(website.name).toBe("Ilham Safari");
    expect(website.icons[0].src).toBe("/brand/is-icon-2026-12-27-512.png");
    expect(faviconPathForHostname("sdq.nulis.in")).toContain("sdq-icon");
    expect(faviconPathForHostname("ilhamsafari.com")).toContain("is-icon");
  });
  test("dead brand leaks stay dead in the three surfaces", () => {
    const base = read("../../../src/layouts/Base.astro");
    // Manifest is per-surface (manifestHrefFor), never hard-coded.
    expect(base).not.toContain('rel="manifest" href="/manifest.webmanifest"');
    // Exactly one icon link emitted by Base itself.
    expect(base.split('rel="icon"').length).toBe(2);
    const layout = read("../../../src/layouts/CommunityLayout.astro");
    // Sidebar address is the hostname label, never domain+long path.
    expect(layout).not.toContain("{siteConfig.domain}{base}");
    expect(layout).not.toContain("{siteConfig.domain}{longBase}</p>");
    const card = read("../../../src/components/community/AuthCard.astro");
    // Back label is host-aware, never unconditionally the website.
    expect(card).not.toContain("label={`Back to ${siteConfig.domain}`}");
  });
});

describe("Fase 1C legal + short hrefs", () => {
  test("hrefs shorten at hostname boundary", () => {
    const html = '<a href="/community/sdq">a</a>'
      + '<a href="/community/sdq/classroom?x=1">b</a>'
      + '<a href="/sign-in?returnTo=%2Fcommunity%2Fsdq%2Fabout">c</a>';
    const out = shortenCommunityHrefs(html);
    expect(out).not.toContain("/community/sdq");
    expect(out).toContain('href="/"');
    expect(out).toContain('href="/classroom?x=1"');
    expect(out).toContain("returnTo=%2Fabout");
  });
  test("legal identity per hostname, team@ on community", () => {
    for (const f of ["../../../src/pages/privacy.astro",
      "../../../src/pages/terms.astro"]) {
      const src = read(f);
      expect(src).toContain("isCommunityHostname(Astro.url.hostname)");
      expect(src).toContain("siteConfig.community.supportEmail");
      expect(src).toContain("brand={brand}");
      expect(src).not.toContain("hello@ilhamsafari.com");
    }
    expect(read("../../../src/components/LegalPage.astro"))
      .toContain("brand ?? siteConfig.siteName");
    expect(read("../../../src/worker.ts"))
      .toContain("shortenCommunityHrefs");
  });
});

describe("Fase 2C-2 personal deployment brand", () => {
  test("personal staging env exists, SDQ staging route untouched", () => {
    const wrangler = read("../../../wrangler.jsonc");
    expect(wrangler).toContain('"personal-staging"');
    expect(wrangler).not.toContain("personal-dev.ilhamsafari.com");
    expect(wrangler).toContain("ilhamsafari-personal-staging");
    expect(wrangler).toContain("sdq-dev.nulis.in");
    expect(wrangler).toContain("dev.ilhamsafari.com");
    expect(wrangler).toContain('"personal-production"');
    expect(wrangler).toContain("ilhamsafari-personal-production");
  });
  test("website community door: staging->sdq-dev, production->sdq", () => {
    const config = read("../../../site.config.ts");
    expect(config).toContain("communityUrlForWebsiteHostname");
    expect(config).toContain("siteConfig.community.stagingHostname");
    expect(config).toContain("siteConfig.community.productionHostname");
    expect(read("../../../src/layouts/Base.astro")).toContain("communityDoorHref");
    expect(read("../../../src/components/HomeFunnel.astro"))
      .toContain("communityUrlForWebsiteHostname(Astro.url.hostname)");
    for (const f of ["../../../src/components/PostArticle.astro",
      "../../../src/pages/llms.txt.ts",
      "../../../src/pages/sitemap.xml.ts"]) {
      const src = read(f);
      expect(src).toContain("communityUrlForWebsiteHostname");
      expect(src).not.toContain("href={COMMUNITY_PATH}");
      expect(src).not.toContain("${url.origin}${COMMUNITY_PATH}/");
    }
    const workflow = read("../../../.github/workflows/deploy-staging.yml");
    expect(workflow).toContain("<title>ILHAMSAFARI</title>");
    expect(workflow).not.toContain("nol brand SDQ");
  });
  test("workflow verifier tidak silang staging/production", () => {
    const production = read("../../../.github/workflows/deploy-production.yml");
    expect(production).toContain('href="https://sdq.nulis.in/"');
    expect(production).not.toContain("sdq-dev.nulis.in");
    const staging = read("../../../.github/workflows/deploy-staging.yml");
    expect(staging).toContain('href="https://sdq-dev.nulis.in/"');
    expect(staging).not.toContain('href="https://sdq.nulis.in/"');
  });
  test("personal build loads email-inbox only", () => {
    const astro = read("../../../astro.config.mjs");
    expect(astro).toContain("isPersonalDeployment");
    expect(astro).toContain("? [emailInboxDescriptor]");
  });
});

describe("Pola B shell komunitas", () => {
  test("website chrome mati di host komunitas, shell komunitas satu pintu di Base", () => {
    const base = read("../../../src/layouts/Base.astro");
    expect(base).toContain("const showWebsiteChrome = chrome && !communityHost");
    expect(base).toContain("const showCommunityShell = chrome && communityHost");
    expect(base).toContain('class="community-shell-header"');
    expect(base).toContain('property="og:image:width"');
    expect(base).toContain('property="og:image:alt"');
    expect(read("../../../src/components/LegalPage.astro"))
      .toContain('favicon={community ? "community" : "website"}');
    const notFound = read("../../../src/pages/404.astro");
    expect(notFound).toContain('favicon={community ? "community" : "website"}');
    expect(notFound).toContain('href="/sign-in"');
  });
});

describe("label website tanpa Back to", () => {
  test("menu akun dan sign-in label domain saja", () => {
    const layout = read("../../../src/layouts/CommunityLayout.astro");
    expect(layout).toContain(">{siteConfig.domain}</a>");
    expect(layout).not.toContain("Back to {siteConfig.domain}");
    const card = read("../../../src/components/community/AuthCard.astro");
    expect(card).toContain("label={siteConfig.domain}");
    expect(card).not.toContain("Back to ${");
  });
});
