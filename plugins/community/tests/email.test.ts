// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PREFS, backoffMinutes, escapeHtml, prefsAllow, renderEmail,
} from "../src/email";

describe("prefsAllow", () => {
  test("defaults allow every category", () => {
    expect(prefsAllow(DEFAULT_PREFS, "announcements")).toBe(true);
    expect(prefsAllow(DEFAULT_PREFS, "admin_alerts")).toBe(true);
  });
  test("category opt-out blocks only that category", () => {
    const prefs = { ...DEFAULT_PREFS, announcements: false };
    expect(prefsAllow(prefs, "announcements")).toBe(false);
    expect(prefsAllow(prefs, "quests")).toBe(true);
  });
  test("master switch blocks all non-transactional", () => {
    const prefs = { ...DEFAULT_PREFS, email_all: false };
    expect(prefsAllow(prefs, "welcome")).toBe(false);
    expect(prefsAllow(prefs, "welcome", true)).toBe(true);
  });
});

describe("backoffMinutes", () => {
  test("grows and caps at 60", () => {
    expect(backoffMinutes(1)).toBe(5);
    expect(backoffMinutes(2)).toBe(10);
    expect(backoffMinutes(3)).toBe(20);
    expect(backoffMinutes(9)).toBe(60);
  });
});

describe("renderEmail", () => {
  const content = {
    subject: "Hi", heading: "<script>alert(1)</script>",
    body: "First para.\n\nSecond <b>para</b>.",
    ctaLabel: "Open", ctaPath: "/community/sdq",
  };
  test("escapes heading/body and builds absolute CTA", () => {
    const out = renderEmail(content, "https://dev.ilhamsafari.com", "https://dev.ilhamsafari.com/community/sdq/unsubscribe?token=x&category=announcements");
    expect(out.html).not.toContain("<script>alert(1)</script>");
    expect(out.html).toContain("&lt;script&gt;");
    expect(out.html).toContain("https://dev.ilhamsafari.com/community/sdq");
    expect(out.html).toContain("Unsubscribe");
    expect(out.text).toContain("Unsubscribe:");
  });
  test("transactional render has no unsubscribe", () => {
    const out = renderEmail(content, "https://ilhamsafari.com", null);
    expect(out.html).not.toContain("Unsubscribe");
    expect(out.text).not.toContain("Unsubscribe:");
  });
  test("escapeHtml covers quotes", () => {
    expect(escapeHtml(`a"b'c&d`)).toBe("a&quot;b&#39;c&amp;d");
  });
});
