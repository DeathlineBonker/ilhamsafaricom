// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { accentContrastOk, addToCalendarLinks, updateInputSchema } from "../src/rules";
import { communityJsonLd } from "../src/seo";
import { BUSINESS_SETTING_FIELDS, businessSettingChanges } from "../src/admin-team";
import { renderEmailTemplate } from "../../../src/lib/email-outbox";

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
    expect(updateInputSchema.safeParse({ ...base, logo_url: "/logo.png", tagline: "Short" }).success).toBe(true);
  });
  test("identity fields are owner business settings", () => {
    for (const f of ["logo_url", "tagline", "accent_color"]) expect(BUSINESS_SETTING_FIELDS).toContain(f as never);
    expect(businessSettingChanges({ logo_url: "" }, { logo_url: "/l.png" })).toEqual(["logo_url"]);
    expect(businessSettingChanges({ tagline: "a" }, { tagline: "a" })).toEqual([]);
  });
  test("JSON-LD logo separate from cover image, tagline description", () => {
    const ld = communityJsonLd({ name: "Renamed", description: "Tag", url: "https://x.test/community/sdq/about", image: "/cover.jpg", logo: "/logo.png", memberCount: 3 });
    expect(ld.logo).toBe("/logo.png"); expect(ld.image).toBe("/cover.jpg"); expect(ld.description).toBe("Tag");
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
