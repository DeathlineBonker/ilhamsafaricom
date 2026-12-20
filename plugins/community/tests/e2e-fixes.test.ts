// Architecture reason (mega P2): E2E regression fixes; behaviour asserted by value where importable, retained locks pin surface wiring.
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
    // Batch 2: ONE audience definition lives in the registry —
    // membership role roster plus explicit owner, never EmDash.
    const registry = readFileSync(new URL("../src/notifications.ts", import.meta.url), "utf8");
    expect(registry).toContain("membershipStaffPersonIds(db)");
    expect(registry).toContain("currentOwnerId(db)");
    expect(registry).toContain("ids.add(ownerId)");
    expect(email).toContain('audience("team")');
    expect(email).not.toContain("m.user_id = c.owner_user_id");
    expect(email).not.toMatch(/staff_role\s*>=/);
    // Proof status copy lives on payment's /pay page (boundary #162),
    // not community checkout; scheduled downgrade shows on Plans.
    const pay = readFileSync(new URL("../../payment/src/PayPage.astro", import.meta.url), "utf8");
    expect(pay).not.toContain("Proof submitted");
    const plans = readFileSync(new URL("../../../src/pages/community/[slug]/plans.astro", import.meta.url), "utf8");
    expect(plans).toContain("pending_starts_at");
  });
});
