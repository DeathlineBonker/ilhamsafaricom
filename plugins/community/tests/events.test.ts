// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { eventInputSchema, monthCells, validEventTimes } from "../src/rules";

describe("monthCells", () => {
  test("42 Mon-first cells, Dec 2026 starts Mon 30 Nov", () => {
    const cells = monthCells(2026, 12);
    expect(cells.length).toBe(42);
    expect(cells[0]).toEqual({ key: "2026-11-30", day: 30, inMonth: false });
    expect(cells.filter((c) => c.inMonth).length).toBe(31);
    expect(cells.find((c) => c.key === "2026-12-25")?.inMonth).toBe(true);
  });
  test("Feb 2027 has 28 in-month cells", () => {
    expect(monthCells(2027, 2).filter((c) => c.inMonth).length).toBe(28);
  });
});

describe("validEventTimes", () => {
  test("end after start only", () => {
    expect(validEventTimes("2026-12-20T10:00:00Z", "2026-12-20T11:00:00Z")).toBe(true);
    expect(validEventTimes("2026-12-20T11:00:00Z", "2026-12-20T10:00:00Z")).toBe(false);
    expect(validEventTimes("nope", "2026-12-20T10:00:00Z")).toBe(false);
  });
});

describe("eventInputSchema", () => {
  test("accepts create, rejects bad tier/status", () => {
    expect(eventInputSchema.parse({ action: "create", title: "Live", required_tier: "premium", status: "published" }).action).toBe("create");
    expect(() => eventInputSchema.parse({ action: "create", required_tier: "gold" })).toThrow();
    expect(() => eventInputSchema.parse({ action: "create", status: "live" })).toThrow();
  });
});
