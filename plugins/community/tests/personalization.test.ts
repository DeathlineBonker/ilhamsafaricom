// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { accentContrastOk, addToCalendarLinks, parseCommunityLinks, renderWelcomeMessage, updateInputSchema } from "../src/rules";
import { communityJsonLd } from "../src/seo";
import { BUSINESS_SETTING_FIELDS, businessSettingChanges } from "../src/admin-team";
import { renderEmailTemplate } from "../../../src/lib/email-outbox";
import {
  DEFAULT_BRAND_COLOR, brandColorError, brandPalette, brandStyleVars,
  contrastRatio,
} from "../src/brand";

const base = { name: "Renamed", description: "About" };
describe("personalization phase 1", () => {
  test("accent needs contrast against white and black", () => {
    expect(accentContrastOk("#5f7d67")).toBe(true);
    expect(accentContrastOk("#ffffff")).toBe(false);
    expect(accentContrastOk("#000000")).toBe(false);
    expect(accentContrastOk("red")).toBe(false);
    expect(updateInputSchema.safeParse({ ...base, accent_color: "#ffffff" }).success).toBe(false);
    expect(updateInputSchema.safeParse({ ...base, accent_color: "" }).success).toBe(true);
  });
  test("tagline capped, logo URL safe", () => {
    expect(updateInputSchema.safeParse({ ...base, tagline: "x".repeat(151) }).success).toBe(false);
    expect(updateInputSchema.safeParse({ ...base, logo_url: "javascript:alert(1)" }).success).toBe(false);
    // Media contract 2026-12-22: logo/cover upload-only server-side;
    // arbitrary paths and external/SVG/WebP logos are rejected.
    expect(updateInputSchema.safeParse({ ...base, logo_url: "/logo.png", tagline: "Short" }).success).toBe(false);
    expect(updateInputSchema.safeParse({ ...base, logo_url: "https://evil.test/logo.png" }).success).toBe(false);
    expect(updateInputSchema.safeParse({ ...base, logo_url: "/api/community/media/community/abc.svg" }).success).toBe(false);
    expect(updateInputSchema.safeParse({ ...base, logo_url: "/api/community/media/community/abc.webp" }).success).toBe(false);
    expect(updateInputSchema.safeParse({ ...base, logo_url: "/api/community/media/community/abc.png", tagline: "Short" }).success).toBe(true);
  });
  test("identity fields are owner business settings", () => {
    for (const f of ["logo_url", "tagline", "accent_color"]) expect(BUSINESS_SETTING_FIELDS).toContain(f as never);
    expect(businessSettingChanges({ logo_url: "" }, { logo_url: "/l.png" })).toEqual(["logo_url"]);
    expect(businessSettingChanges({ tagline: "a" }, { tagline: "a" })).toEqual([]);
  });
  test("JSON-LD logo separate from cover image, tagline description", () => {
    const ld = communityJsonLd({ name: "Renamed", description: "Tag", url: "https://x.test/community/sdq/about", image: "/cover.jpg", logo: "/logo.png", memberCount: 3 });
    // OG/JSON-LD URLs absolute https (media contract 2026-12-22).
    expect(ld.logo).toBe("https://x.test/logo.png"); expect(ld.image).toBe("https://x.test/cover.jpg"); expect(ld.description).toBe("Tag");
  });
  test("ICS carries renamed community", () => {
    const links = addToCalendarLinks({ communityName: "Renamed", id: "e1", title: "Live", description: "", starts_at: "2026-12-21T10:00:00Z", ends_at: "2026-12-21T11:00:00Z", location: "", join_url: "" });
    expect(decodeURIComponent(links.ics)).toContain("PRODID:-//Renamed//Calendar//EN");
  });
  test("email template carries logo and accent, rejects bad accent", () => {
    const html = renderEmailTemplate({ brand: "Renamed", brandLogo: "https://x.test/l.png", accentColor: "#14532d", heading: "Hi", bodyHtml: "<p>x</p>", ctaLabel: "Open", ctaUrl: "https://x.test" });
    expect(html).toContain("https://x.test/l.png"); expect(html).toContain("#14532d"); expect(html).toContain("Renamed");
    const bad = renderEmailTemplate({ heading: "Hi", bodyHtml: "", ctaLabel: "Open", ctaUrl: "https://x.test", accentColor: "red;evil" });
    expect(bad).not.toContain("evil");
  });
});

describe("personalization phase 2", () => {
  test("links https-only, max 12, label required", () => {
    expect(updateInputSchema.safeParse({ ...base, links: [{ label: "Site", url: "https://x.test" }] }).success).toBe(true);
    expect(updateInputSchema.safeParse({ ...base, links: [{ label: "Site", url: "http://x.test" }] }).success).toBe(false);
    expect(updateInputSchema.safeParse({ ...base, links: [{ label: "", url: "https://x.test" }] }).success).toBe(false);
    expect(updateInputSchema.safeParse({ ...base, links: Array.from({ length: 12 }, (_, i) => ({ label: `L${i}`, url: "https://x.test" })) }).success).toBe(true);
    expect(updateInputSchema.safeParse({ ...base, links: Array.from({ length: 13 }, (_, i) => ({ label: `L${i}`, url: "https://x.test" })) }).success).toBe(false);
  });
  test("stored links read leniently, unsafe dropped", () => {
    expect(parseCommunityLinks("not json")).toEqual([]);
    expect(parseCommunityLinks(JSON.stringify([
      { label: "Good", url: "https://x.test" },
      { label: "Bad", url: "javascript:alert(1)" },
      { label: "", url: "https://y.test" },
    ]))).toEqual([{ platform: "custom", label: "Good", url: "https://x.test" }]);
  });
  test("welcome placeholders, both spellings", () => {
    expect(renderWelcomeMessage("Hi {name}, welcome to {community}!", "Henry", "SDQ"))
      .toBe("Hi Henry, welcome to SDQ!");
    expect(renderWelcomeMessage("Hi #NAME# of #GROUPNAME#", "Henry", "SDQ"))
      .toBe("Hi Henry of SDQ");
    expect(renderWelcomeMessage("", "Henry", "SDQ")).toBe("");
    expect(updateInputSchema.safeParse({ ...base, welcome_message: "x".repeat(2001) }).success).toBe(false);
  });
  test("links/rules/welcome are owner business settings", () => {
    for (const f of ["links", "rules_pt", "welcome_message"]) expect(BUSINESS_SETTING_FIELDS).toContain(f as never);
    const current = { links_json: JSON.stringify([{ label: "A", url: "https://x.test" }]), rules_pt: "", welcome_message: "" };
    expect(businessSettingChanges(current, { links: [{ label: "A", url: "https://x.test" }] })).toEqual([]);
    expect(businessSettingChanges(current, { links: [] })).toEqual(["links"]);
    expect(businessSettingChanges(current, { welcome_message: "Hi" })).toEqual(["welcome_message"]);
  });
});

describe("batch B one brand owner", () => {
  test("empty pick = system default everywhere, reset value", () => {
    const p = brandPalette("");
    expect(p.isDefault).toBe(true);
    expect(p.brand).toBe(DEFAULT_BRAND_COLOR);
    expect(brandPalette("not-a-color").brand).toBe(DEFAULT_BRAND_COLOR);
    expect(brandStyleVars("")).toContain("--color-brand:light-dark(#3f5244,#7c9282)");
    expect(brandStyleVars("").toLowerCase()).not.toContain("#b7791f");
    expect(brandStyleVars("").toLowerCase()).not.toContain("#c99a2b");
  });
  test("extreme valid picks derive readable light/dark/email pairs", () => {
    // Edges of the validation band: pale, deep, saturated.
    for (const pick of ["#1d4ed8", "#b45309", "#15803d", "#be185d", "#0f766e", "#7c3aed"]) {
      expect(brandColorError(pick)).toBeNull();
      const p = brandPalette(pick);
      expect(contrastRatio(p.light.onBrand, p.light.brand)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.dark.onBrand, p.dark.brand)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.dark.brand, "#181816")).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.email.buttonText, p.email.accent)).toBeGreaterThanOrEqual(4.5);
      const vars = brandStyleVars(pick);
      for (const role of ["--color-brand:", "--color-brand-soft:", "--color-on-brand:",
        "--color-focus:", "--color-mark:", "--color-highlight:"])
        expect(vars).toContain(role);
      expect(vars).toContain(pick);
    }
  });
  test("guard speaks human, not ratios", () => {
    expect(brandColorError("")).toBeNull();
    expect(brandColorError("#ffffff")).toContain("too light");
    expect(brandColorError("#000000")).toContain("too dark");
    expect(brandColorError("red")).toContain("hex");
    const bad = updateInputSchema.safeParse({ ...base, accent_color: "#ffffff" });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0].message).toContain("too light");
  });
});
