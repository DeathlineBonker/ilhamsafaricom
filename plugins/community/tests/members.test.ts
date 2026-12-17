// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { memberWhere, membersCsv } from "../src/members";

describe("memberWhere", () => {
  test("empty query filters only by community", () => {
    const { where, binds } = memberWhere({});
    expect(where).toBe("m.community_id = ?");
    expect(binds).toEqual(["sdq"]);
  });
  test("search matches name only by default (no email oracle)", () => {
    const { where, binds } = memberWhere({ search: " Ilham " });
    expect(where).not.toContain("m.email");
    expect(binds).toEqual(["sdq", "%ilham%"]);
  });
  test("staff opt-in search also matches email, lowercased", () => {
    const { where, binds } = memberWhere({ search: " Ilham ", search_email: true });
    expect(where).toContain("LOWER(m.email) LIKE ?");
    expect(binds).toEqual(["sdq", "%ilham%", "%ilham%"]);
  });
  test("tier, status, trusted combine", () => {
    const { where, binds } = memberWhere({ tier: "premium", status: "banned", trusted: true });
    expect(where).toContain("plan_m.pending_tier"); // one-plan-honest tier filter
    expect(where).not.toContain("community_entitlement_grants");
    expect(where).not.toContain("m.tier = ?");
    expect(where).toContain("m.status = ?");
    expect(where).toContain("m.trusted = ?");
    expect(binds).toEqual(["sdq", "premium", "banned", 1]);
  });
});

describe("membersCsv", () => {
  test("header, quoting, trusted flag", () => {
    const csv = membersCsv([
      {
        user_id: "1", email: "a@example.com", display_name: 'A "Quote"',
        status: "active", joined_at: "2026-12-11T00:00:00Z", tier: "premium", trusted: 1,
      },
    ]);
    const lines = csv.split("\n");
    expect(lines[0]).toBe("name,email,tier,status,trusted,joined_at");
    expect(lines[1]).toContain('"A ""Quote"""');
    expect(lines[1]).toContain(",premium,active,yes,");
  });
});

import { chunks } from "../src/members";
import { membersInputSchema, moderationInputSchema } from "../src/rules";

describe("chunks (bulk IN binds)", () => {
  test("splits at size, keeps order, empty stays empty", () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunks([])).toEqual([]);
    expect(chunks(Array.from({ length: 1000 }, (_, i) => i)).map((c) => c.length)).toEqual([89,89,89,89,89,89,89,89,89,89,89,21]); // D1 bind cap
  });
});

describe("bulk input schemas", () => {
  test("members bulk with ids and all_filtered", () => {
    expect(membersInputSchema.parse({ action: "bulk", bulk_action: "ban", ids: ["a", "b"] }).bulk_action).toBe("ban");
    expect(membersInputSchema.parse({ action: "bulk", bulk_action: "tier", slot: "vip", all_filtered: true, tier: "standard" }).all_filtered).toBe(true);
  });
  test("moderation bulk items", () => {
    const parsed = moderationInputSchema.parse({
      action: "bulk-approve",
      items: [{ target_type: "post", target_id: "p1" }, { target_type: "comment", target_id: "c1" }],
    });
    expect(parsed.items).toHaveLength(2);
  });
});
