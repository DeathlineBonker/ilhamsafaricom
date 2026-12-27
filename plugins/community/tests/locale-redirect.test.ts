// @ts-ignore bun:test types not installed
import { describe, expect, test } from "bun:test";
import { decideLocale } from "../../../src/utils/locale";

describe("locale redirect priority (Henry 2026-12-27)", () => {
  test("device ID at root goes /id, EN at /id goes /", () => {
    expect(decideLocale({ pathname: "/", acceptLanguage: "id-ID,id;q=0.9" })).toBe("id");
    expect(decideLocale({ pathname: "/id", acceptLanguage: "en-US,en;q=0.9" })).toBe("en");
    expect(decideLocale({ pathname: "/id", acceptLanguage: "id" })).toBeNull();
    expect(decideLocale({ pathname: "/", acceptLanguage: "en" })).toBeNull();
  });
  test("manual cookie always wins", () => {
    expect(decideLocale({ pathname: "/", cookie: "en", acceptLanguage: "id" })).toBeNull();
    expect(decideLocale({ pathname: "/", cookie: "id", acceptLanguage: "en" })).toBe("id");
    expect(decideLocale({ pathname: "/", cookie: "xx", acceptLanguage: "id" })).toBe("id");
  });
  test("q-values respected, geo only fallback", () => {
    expect(decideLocale({ pathname: "/", acceptLanguage: "en;q=0.5,id;q=0.9" })).toBe("id");
    expect(decideLocale({ pathname: "/", acceptLanguage: "fr", country: "ID" })).toBe("id");
    expect(decideLocale({ pathname: "/", acceptLanguage: "fr", country: "US" })).toBeNull();
    expect(decideLocale({ pathname: "/", acceptLanguage: "id", country: "US" })).toBe("id");
  });
  test("bots and inner/community paths never redirect", () => {
    expect(decideLocale({ pathname: "/", acceptLanguage: "id", userAgent: "Googlebot/2.1" })).toBeNull();
    expect(decideLocale({ pathname: "/id", acceptLanguage: "en", userAgent: "facebookexternalhit/1.1" })).toBeNull();
    expect(decideLocale({ pathname: "/contact", acceptLanguage: "id" })).toBeNull();
    expect(decideLocale({ pathname: "/id/kontak", acceptLanguage: "en" })).toBeNull();
    expect(decideLocale({ pathname: "/community/sdq", acceptLanguage: "id" })).toBeNull();
  });
});
