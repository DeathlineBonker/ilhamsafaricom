// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { validateContactInput } from "../../../src/utils/contact-form";
import { formatReadingTime } from "../../../src/utils/reading-time";

describe("E2E fixes", () => {
  test("contact form validation + honeypot", () => {
    expect(validateContactInput({ name: "Ana", email: "ana@example.com", message: "I need a website please", locale: "id" }))
      .toEqual({ ok: true, value: { name: "Ana", email: "ana@example.com", message: "I need a website please", locale: "id" } });
    expect(validateContactInput({ name: "Ana", email: "nope", message: "hello there world" }).ok).toBe(false);
    expect(validateContactInput({ name: "Ana", email: "ana@example.com", message: "hello there world", company: "spam" }).ok).toBe(false);
  });
  test("ID read time", () => {
    expect(formatReadingTime(5, "id")).toBe("5 mnt baca");
    expect(formatReadingTime(5)).toBe("5 min read");
  });
  test("owner receives staff alerts; checkout proof status copy", () => {
    const email = readFileSync(new URL("../src/email.ts", import.meta.url), "utf8");
    expect(email).toContain("m.user_id = c.owner_user_id");
    const checkout = readFileSync(new URL("../../../src/pages/community/[slug]/checkout.astro", import.meta.url), "utf8");
    expect(checkout).toContain("Status: Proof submitted");
    expect(checkout).toContain("pending_starts_at");
  });
});
