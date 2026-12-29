// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { siteConfig } from "../../../site.config";
import { faviconPathForHostname, manifestForHostname, shortenCommunityHrefs } from "../src/constants";

/** Fase 1B brand hostname: config/manifest behaviour plus
 *  absence locks for the dead brand leaks. Live HTTP acceptance
 *  (root/sign-in/manifest/favicon per host) proves the rendered
 *  surfaces; helpers are covered in hostname-routing/seo tests.
 *  Fase 3E guard conversion: parsed config / exact behaviour /
 *  counts, not exact source strings. */
const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");
const count = (text: string, needle: string) =>
  text.split(needle).length - 1;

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
    expect(faviconPathForHostname("sdq.nulis.in"))
      .toBe("/brand/sdq-icon-2026-12-28-favicon-32.png");
    expect(faviconPathForHostname("ilhamsafari.com"))
      .toBe("/brand/is-icon-2026-12-27-favicon-32.png");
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
    const hrefs = [...out.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(
      ["/", "/classroom?x=1", "/sign-in?returnTo=%2Fabout"]);
  });
  test("legal identity per hostname, team@ on community", () => {
    for (const f of ["../../../src/pages/privacy.astro",
      "../../../src/pages/terms.astro"]) {
      const src = read(f);
      expect(count(src, "isCommunityHostname(Astro.url.hostname)"))
        .toBeGreaterThanOrEqual(1);
      expect(count(src, "siteConfig.community.supportEmail"))
        .toBeGreaterThanOrEqual(1);
      expect(count(src, "brand={brand}")).toBe(1);
      expect(src).not.toContain("hello@ilhamsafari.com");
    }
    expect(count(read("../../../src/components/LegalPage.astro"),
      "brand ?? siteConfig.siteName")).toBeGreaterThanOrEqual(1);
    expect(count(read("../../../src/worker.ts"),
      "shortenCommunityHrefs")).toBeGreaterThanOrEqual(1);
  });
});

describe("Fase 2C-2 personal deployment brand", () => {
  test("personal staging env exists, SDQ staging route untouched", () => {
    const raw = read("../../../wrangler.jsonc");
    const cfg = JSON.parse(raw
      .replace(/(?<!:)\/\/[^\n]*/g, "")
      .replace(/,(\s*[}\]])/g, "$1"));
    expect(Object.keys(cfg.env).sort()).toEqual([
      "personal-production", "personal-staging",
      "production", "staging",
    ]);
    expect(cfg.env["personal-staging"].name)
      .toBe("ilhamsafari-personal-staging");
    expect(cfg.env["personal-production"].name)
      .toBe("ilhamsafari-personal-production");
    const routes = (env: string) => cfg.env[env].routes
      .map((r: any) => r.pattern);
    expect(routes("staging")).toContain("sdq-dev.nulis.in");
    expect(routes("personal-staging")).toContain("dev.ilhamsafari.com");
    expect(raw).not.toContain("personal-dev.ilhamsafari.com");
  });
  test("website community door: staging->sdq-dev, production->sdq", () => {
    const config = read("../../../site.config.ts");
    expect(count(config, "communityUrlForWebsiteHostname"))
      .toBeGreaterThanOrEqual(1);
    expect(count(config, "siteConfig.community.stagingHostname"))
      .toBeGreaterThanOrEqual(1);
    expect(count(config, "siteConfig.community.productionHostname"))
      .toBeGreaterThanOrEqual(1);
    expect(count(read("../../../src/layouts/Base.astro"),
      "communityDoorHref")).toBeGreaterThanOrEqual(1);
    expect(count(read("../../../src/components/HomeFunnel.astro"),
      "communityUrlForWebsiteHostname(Astro.url.hostname)")).toBe(1);
    for (const f of ["../../../src/components/PostArticle.astro",
      "../../../src/pages/llms.txt.ts",
      "../../../src/pages/sitemap.xml.ts"]) {
      const src = read(f);
      expect(count(src, "communityUrlForWebsiteHostname"))
        .toBeGreaterThanOrEqual(1);
      expect(src).not.toContain("href={COMMUNITY_PATH}");
      expect(src).not.toContain("${url.origin}${COMMUNITY_PATH}/");
    }
    const workflow = read("../../../.github/workflows/deploy-staging.yml");
    expect(count(workflow, "<title>ILHAMSAFARI</title>"))
      .toBeGreaterThanOrEqual(1);
    expect(workflow).not.toContain("nol brand SDQ");
  });
  test("workflow verifier tidak silang staging/production", () => {
    const production = read("../../../.github/workflows/deploy-production.yml");
    expect(count(production, 'href="https://sdq.nulis.in/"'))
      .toBeGreaterThanOrEqual(1);
    expect(production).not.toContain("sdq-dev.nulis.in");
    const staging = read("../../../.github/workflows/deploy-staging.yml");
    expect(count(staging, 'href="https://sdq-dev.nulis.in/"'))
      .toBeGreaterThanOrEqual(1);
    expect(staging).not.toContain('href="https://sdq.nulis.in/"');
  });
  test("personal build loads email-inbox only", () => {
    const astro = read("../../../astro.config.mjs");
    expect(count(astro, "isPersonalDeployment")).toBeGreaterThanOrEqual(2);
    expect(count(astro, "? [emailInboxDescriptor]")).toBe(1);
  });
});

describe("Pola B shell komunitas", () => {
  test("website chrome mati di host komunitas, shell komunitas satu pintu di Base", () => {
    const base = read("../../../src/layouts/Base.astro");
    expect(count(base, "const showWebsiteChrome = chrome && !communityHost"))
      .toBe(1);
    expect(count(base, "const showCommunityShell = chrome && communityHost"))
      .toBe(1);
    const classes = [...base.matchAll(/class="([^"]*)"/g)]
      .flatMap((m) => m[1].split(/\s+/));
    expect(classes).toContain("community-shell-header");
    const ogProps = [...base.matchAll(/property="(og:[^"]*)"/g)]
      .map((m) => m[1]);
    expect(ogProps).toContain("og:image:width");
    expect(ogProps).toContain("og:image:alt");
    expect(count(read("../../../src/components/LegalPage.astro"),
      'favicon={community ? "community" : "website"}')).toBe(1);
    const notFound = read("../../../src/pages/404.astro");
    expect(count(notFound,
      'favicon={community ? "community" : "website"}')).toBe(1);
    const hrefs = [...notFound.matchAll(/href="([^"]*)"/g)]
      .map((m) => m[1]);
    expect(hrefs).toContain("/sign-in");
  });
});

describe("label website tanpa Back to", () => {
  test("menu akun dan sign-in label domain saja", () => {
    const layout = read("../../../src/layouts/CommunityLayout.astro");
    expect(count(layout, ">{siteConfig.domain}</a>"))
      .toBeGreaterThanOrEqual(1);
    expect(layout).not.toContain("Back to {siteConfig.domain}");
    const card = read("../../../src/components/community/AuthCard.astro");
    expect(count(card, "label={siteConfig.domain}")).toBe(1);
    expect(card).not.toContain("Back to ${");
  });
});
