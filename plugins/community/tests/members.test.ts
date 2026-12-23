// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { ACTIVE_MEMBER_STATUS, activeMemberCountSql, memberWhere, membersCsv } from "../src/members";
import { CATEGORY_CACHE_PARTS, memberCountCacheParts } from "../src/shared-cache";
import { readFileSync } from "node:fs";

describe("memberWhere", () => {
  test("empty query = the one active-member definition (Batch D)", () => {
    // Manage default total must equal the rail count: active
    // only, never all statuses (banned/left inflated Manage).
    const { where, binds } = memberWhere({});
    expect(where).toBe("m.community_id = ? AND m.status = ?");
    expect(binds).toEqual(["sdq", ACTIVE_MEMBER_STATUS]);
    expect(ACTIVE_MEMBER_STATUS).toBe("active");
  });
  test("explicit status filters; status all is the every-status door", () => {
    expect(memberWhere({ status: "banned" }).binds).toEqual(["sdq", "banned"]);
    const all = memberWhere({ status: "all" });
    expect(all.where).toBe("m.community_id = ?");
    expect(all.binds).toEqual(["sdq"]);
  });
  test("active count SQL is the same definition, one owner", () => {
    expect(activeMemberCountSql()).toContain("status = 'active'");
    expect(activeMemberCountSql()).toContain("community_id = ?");
    // store.ts rail/count build on it, no copied count WHERE.
    const store = readFileSync("plugins/community/src/store.ts", "utf8");
    expect(store.indexOf("countMembers(COMMUNITY_ID)")).toBeGreaterThan(-1);
    expect(store).not.toContain("knownMemberCount");
    const layout = readFileSync("src/layouts/CommunityLayout.astro", "utf8");
    expect(layout.indexOf("{railInfo.members}</strong> Members")).toBeGreaterThan(-1);
    expect(layout).not.toContain("memberCount ?? railInfo.members");
  });
  test("cache purge parts: category + member count drop together", () => {
    expect([...CATEGORY_CACHE_PARTS]).toEqual(["categories", "rail"]);
    expect(memberCountCacheParts("sdq")).toEqual(["rail", "member-count:sdq"]);
    const routes = readFileSync("plugins/community/src/manage-routes.ts", "utf8");
    // Every category mutation (5) goes through the purge wrapper.
    expect(routes.split("mutated(() => f.").length - 1).toBe(5);
    expect(routes.indexOf("purgeCategoryCaches()"))
      .toBeLessThan(routes.indexOf("mutated(() => f.createCategory("));
  });
  test("search matches name only by default (no email oracle)", () => {
    const { where, binds } = memberWhere({ search: " Ilham " });
    expect(where).not.toContain("m.email");
    expect(binds).toEqual(["sdq", "%ilham%", "active"]);
  });
  test("staff opt-in search also matches email, lowercased", () => {
    const { where, binds } = memberWhere({ search: " Ilham ", search_email: true });
    expect(where).toContain("LOWER(m.email) LIKE ?");
    expect(binds).toEqual(["sdq", "%ilham%", "%ilham%", "active"]);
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
