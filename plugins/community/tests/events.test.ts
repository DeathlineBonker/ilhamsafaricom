// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { siteConfig } from "../../../site.config";
import { addToCalendarLinks, eventInputSchema, monthCells, redactLockedEvent, validEventTimes } from "../src/rules";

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
    expect(eventInputSchema.parse({ action: "create", title: "Live", gate_tier: "premium", status: "published" }).action).toBe("create");
    expect(() => eventInputSchema.parse({ action: "create", gate_tier: "gold" })).toThrow();
    expect(() => eventInputSchema.parse({ action: "create", status: "live" })).toThrow();
  });
});

describe("addToCalendarLinks", () => {
  const links = addToCalendarLinks({
    id: "ev1", title: "Live, Q&A; weekly", description: "Bring questions",
    starts_at: "2026-12-20T10:00:00.000Z", ends_at: "2026-12-20T11:00:00.000Z",
    location: "Online", join_url: "https://example.com/join",
  });
  test("google/outlook/yahoo carry title and stamps", () => {
    expect(links.google).toContain("calendar.google.com");
    expect(links.google).toContain("20261220T100000Z%2F20261220T110000Z");
    expect(links.outlook).toContain("outlook.live.com");
    expect(links.yahoo).toContain("calendar.yahoo.com");
  });
  test("ics escapes commas/semicolons and carries uid", () => {
    const ics = decodeURIComponent(links.ics.split(",").slice(1).join(","));
    expect(ics).toContain(`UID:ev1@${siteConfig.domain}`);
    expect(ics).toContain(`PRODID:-//${siteConfig.community.name}//Calendar//EN`);
    expect(ics).toContain("SUMMARY:Live\\, Q&A\\; weekly");
    expect(ics).toContain("DTSTART:20261220T100000Z");
  });
});

describe("redactLockedEvent (Batch A)", () => {
  const ev = { id: "e1", title: "Live", description: "SECRET DESCRIPTION",
    description_pt: [{ _type: "block" }], location: "SECRET PLACE",
    join_url: "https://meet.example/secret" };
  test("locked event carries no description, location, or join link", () => {
    const out = redactLockedEvent(ev, false);
    expect(JSON.stringify(out)).not.toContain("SECRET");
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(out.title).toBe("Live");
  });
  test("allowed event is untouched", () => {
    expect(redactLockedEvent(ev, true)).toBe(ev);
  });
});

describe("eventInputSchema Fase 4 admin actions", () => {
  test("list/get/update/delete ride the same schema door", () => {
    for (const action of ["list", "get", "create", "update", "delete"])
      expect(eventInputSchema.parse(
        { action, id: "e1", title: "Live" }).action).toBe(action);
    expect(() => eventInputSchema.parse(
      { action: "publish", id: "e1" })).toThrow();
    // Capacity null = unlimited seats, a real update value.
    expect(eventInputSchema.parse(
      { action: "update", id: "e1", title: "Live", capacity: null })
      .capacity).toBeNull();
    expect(eventInputSchema.parse(
      { action: "list", page: 2 }).page).toBe(2);
    expect(() => eventInputSchema.parse(
      { action: "update", id: "e1", gate_level: 10 })).toThrow();
  });
});
