// @ts-ignore - bun:test types are not available under npm; this test runs with bun (bun test).
import { describe, expect, it } from "bun:test";
import { isValidEmail, validateTestEmailInput } from "../src/settings";

describe("Mailketing settings validation", () => {
  it("accepts well-formed email addresses", () => {
    expect(isValidEmail("ilham@ilhamsafari.com")).toBe(true);
    expect(isValidEmail("  hello@ilhamsafari.com  ")).toBe(true);
    expect(isValidEmail("first.last+tag@mail.example.co.id")).toBe(true);
  });

  it("rejects malformed email addresses", () => {
    expect(isValidEmail("")).toBe(false);
    expect(isValidEmail("plainaddress")).toBe(false);
    expect(isValidEmail("missing-domain@")).toBe(false);
    expect(isValidEmail("@missing-local.com")).toBe(false);
    expect(isValidEmail("two@@example.com")).toBe(false);
    expect(isValidEmail("no-dot@domain")).toBe(false);
    expect(isValidEmail("has space@example.com")).toBe(false);
    expect(isValidEmail(null)).toBe(false);
    expect(isValidEmail(42)).toBe(false);
  });

  it("validates a test-email request body", () => {
    const ok = validateTestEmailInput({ to: "  test@example.com " });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.to).toBe("test@example.com");
  });

  it("rejects a test-email request without a valid recipient", () => {
    expect(validateTestEmailInput({})).toEqual({
      ok: false,
      error: "A valid recipient email address (\"to\") is required.",
    });
    expect(validateTestEmailInput({ to: "not-an-email" })).toEqual({
      ok: false,
      error: "A valid recipient email address (\"to\") is required.",
    });
    expect(validateTestEmailInput(null)).toEqual({
      ok: false,
      error: "Request body must be a JSON object with a \"to\" email address.",
    });
    expect(validateTestEmailInput("test@example.com")).toEqual({
      ok: false,
      error: "Request body must be a JSON object with a \"to\" email address.",
    });
  });
});
