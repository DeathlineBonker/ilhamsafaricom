// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { movedOrder } from "../src/classroom";

describe("movedOrder", () => {
  test("moves down and up", () => {
    expect(movedOrder(["a", "b", "c"], "a", "down")).toEqual(["b", "a", "c"]);
    expect(movedOrder(["a", "b", "c"], "c", "up")).toEqual(["a", "c", "b"]);
  });
  test("edges stay put", () => {
    expect(movedOrder(["a", "b"], "a", "up")).toEqual(["a", "b"]);
    expect(movedOrder(["a", "b"], "b", "down")).toEqual(["a", "b"]);
    expect(movedOrder(["a"], "missing", "down")).toEqual(["a"]);
  });
});

import { clampPage, courseAdminWhere, escapeLike, fractionalOrder } from "../src/classroom";

describe("courseAdminWhere", () => {
  test("search covers title+description, escaped", () => {
    const { where, binds } = courseAdminWhere({ search: " 50%_off " });
    expect(where).toContain("LOWER(c.title) LIKE ?");
    expect(where).toContain("LOWER(c.description) LIKE ?");
    expect(binds[1]).toBe("%50\\%\\_off%");
    expect(binds[2]).toBe("%50\\%\\_off%");
  });
  test("status and tier filters", () => {
    const { where, binds } = courseAdminWhere({ status: "draft", tier: "vip" });
    expect(where).toContain("c.status = ?");
    expect(where).toContain("c.required_tier = ?");
    expect(binds).toEqual([binds[0], "draft", "vip"]);
  });
  test("empty query is community only", () => {
    const { where, binds } = courseAdminWhere({});
    expect(where).toBe("c.community_id = ?");
    expect(binds).toHaveLength(1);
  });
});

describe("clampPage", () => {
  test("clamps into range", () => {
    expect(clampPage(1000, 1, 25)).toEqual({ page: 1, pages: 40 });
    expect(clampPage(1000, 999, 25)).toEqual({ page: 40, pages: 40 });
    expect(clampPage(0, 5, 25)).toEqual({ page: 1, pages: 1 });
    expect(clampPage(26, 2, 25)).toEqual({ page: 2, pages: 2 });
  });
});

describe("fractionalOrder", () => {
  test("midpoint and open ends", () => {
    expect(fractionalOrder(0, 1024)).toBe(512);
    expect(fractionalOrder(null, 1024)).toBe(0);
    expect(fractionalOrder(1024, null)).toBe(2048);
    expect(fractionalOrder(null, null)).toBe(0);
  });
  test("exhausted gap signals renormalize", () => {
    expect(fractionalOrder(1, 1)).toBeNull();
    expect(fractionalOrder(1, 1 + 1e-9)).toBeNull();
  });
});

describe("escapeLike", () => {
  test("escapes wildcards and backslash", () => {
    expect(escapeLike("a%b_c\\d")).toBe("a\\%b\\_c\\\\d");
  });
});
