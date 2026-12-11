// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { memberWhere, membersCsv } from "../src/members";

describe("memberWhere", () => {
  test("empty query filters only by community", () => {
    const { where, binds } = memberWhere({});
    expect(where).toBe("m.community_id = ?");
    expect(binds).toEqual(["sdq"]);
  });
  test("search matches name and email, lowercased", () => {
    const { where, binds } = memberWhere({ search: " Ilham " });
    expect(where).toContain("LOWER(m.email) LIKE ?");
    expect(binds).toEqual(["sdq", "%ilham%", "%ilham%"]);
  });
  test("tier, status, trusted combine", () => {
    const { where, binds } = memberWhere({ tier: "premium", status: "banned", trusted: true });
    expect(where).toContain("m.tier = ?");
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
