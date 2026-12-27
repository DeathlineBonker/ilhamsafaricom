// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { siteConfig } from "../../../site.config";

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
    const community = JSON.parse(
      read("../../../public/manifest-community.webmanifest"));
    expect(community.name).toBe("Self Dev Quest");
    expect(community.start_url).toBe("/");
    expect(community.icons[0].src).toBe("/brand/sdq-icon-2026-12-27-512.png");
    const website = JSON.parse(read("../../../public/manifest.webmanifest"));
    expect(website.name).toBe("Ilham Safari");
    expect(website.icons[0].src).toBe("/brand/is-icon-2026-12-27-512.png");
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
