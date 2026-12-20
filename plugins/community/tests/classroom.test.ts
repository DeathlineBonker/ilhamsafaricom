// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { embedSrc, recognizeEmbed } from "../src/media/registry";

describe("lesson video via media registry (R4, videoEmbedUrl dead)", () => {
  const embed = (url: string) => {
    const ref = recognizeEmbed(url);
    return ref ? embedSrc({ _type: "media", _key: "", kind: "embed", ...ref }) : null;
  };
  test("youtube watch and short links", () => {
    expect(embed("https://www.youtube.com/watch?v=abc123XYZ_-")).toContain("/embed/abc123XYZ_-");
    expect(embed("https://youtu.be/abc123XYZ_-")).toContain("/embed/abc123XYZ_-");
  });
  test("vimeo + loom", () => {
    expect(embed("https://vimeo.com/123456")).toContain("player.vimeo.com/video/123456");
    expect(embed("https://www.loom.com/share/abcdef0123456789")).toContain("loom.com/embed/");
  });
  test("rejects others", () => {
    expect(embed("https://example.com/video")).toBeNull();
    expect(embed("")).toBeNull();
  });
});

import { lessonNeighbors, orderedLessons } from "../src/classroom";
import { coursePath, lessonPath, modulePath } from "../src/constants";

describe("orderedLessons + lessonNeighbors (Gate Stage 4)", () => {
  const modules = [{ id: "m2" }, { id: "m1" }];
  const lessons = [
    { id: "u1", module_id: null },
    { id: "a", module_id: "m1" },
    { id: "b", module_id: "m2" },
    { id: "c", module_id: "m1" },
    { id: "orphan", module_id: "gone" },
  ];
  test("reading order: modules in order, ungrouped last, orphan kept", () => {
    expect(orderedLessons(modules, lessons).map((l) => l.id))
      .toEqual(["b", "a", "c", "u1", "orphan"]);
    expect(orderedLessons([], lessons).map((l) => l.id))
      .toEqual(["u1", "a", "b", "c", "orphan"]);
  });
  test("neighbors at middle, first, last, missing", () => {
    const ordered = orderedLessons(modules, lessons);
    const mid = lessonNeighbors(ordered, "a");
    expect([mid.index, mid.total, mid.prev?.id, mid.next?.id]).toEqual([1, 5, "b", "c"]);
    expect(lessonNeighbors(ordered, "b").prev).toBeNull();
    expect(lessonNeighbors(ordered, "orphan").next).toBeNull();
    const missing = lessonNeighbors(ordered, "nope");
    expect([missing.index, missing.prev, missing.next]).toEqual([-1, null, null]);
    expect(lessonNeighbors([], null)).toEqual({ index: -1, total: 0, prev: null, next: null });
  });
  test("canonical paths", () => {
    expect(coursePath("c1")).toBe("/community/sdq/classroom/c1");
    expect(modulePath("c1", "m1")).toBe("/community/sdq/classroom/c1?module=m1");
    expect(lessonPath("c1", "l1")).toBe("/community/sdq/classroom/c1?lesson=l1");
  });
});

import { bloomBand, classroomInputSchema, effectiveBloom } from "../src/rules";
describe("Bloom framework (phase B, never a gate)", () => {
  test("lesson inherits course bloom, own value wins, garbage is null", () => {
    expect(effectiveBloom(null, "apply")).toBe("apply");
    expect(effectiveBloom("create", "apply")).toBe("create");
    expect(effectiveBloom("nonsense", null)).toBeNull();
    expect(effectiveBloom(undefined, undefined)).toBeNull();
  });
  test("member band collapses six levels to Fondasi/Praktik/Mahir", () => {
    expect(bloomBand("remember")).toBe("Fondasi");
    expect(bloomBand("understand")).toBe("Fondasi");
    expect(bloomBand("apply")).toBe("Praktik");
    expect(bloomBand("analyze")).toBe("Praktik");
    expect(bloomBand("evaluate")).toBe("Mahir");
    expect(bloomBand("create")).toBe("Mahir");
    expect(bloomBand(null)).toBeNull();
  });
  test("course input accepts outcome/prerequisite/topics, rejects bad bloom", () => {
    const ok = classroomInputSchema.parse({
      action: "create-course", title: "C", outcome: "Ship a site",
      prerequisite_course_id: "c0", bloom: "apply", category_ids: ["t1", "t2"],
    });
    expect(ok.category_ids).toEqual(["t1", "t2"]);
    expect(() => classroomInputSchema.parse(
      { action: "create-course", title: "C", bloom: "mastery" })).toThrow();
    // Clearing is explicit null; omitting keeps (undefined).
    expect(classroomInputSchema.parse(
      { action: "update-course", course_id: "c1", title: "C", bloom: null }).bloom).toBeNull();
    expect(classroomInputSchema.parse(
      { action: "update-course", course_id: "c1", title: "C" }).bloom).toBeUndefined();
  });
});

describe("phase H1 visitor preview through the one gate", () => {
  const classroomSrc = readFileSync("plugins/community/src/classroom.ts", "utf8");
  const catalog = readFileSync("src/pages/community/[slug]/classroom/index.astro", "utf8");
  test("no second preview system; cards are links, not modal doors", () => {
    // The cancelled parallel preview column stays dead everywhere.
    expect(classroomSrc).not.toContain("preview" + "_mode");
    expect(catalog).not.toContain("GateModal");
    expect(catalog).not.toContain("cover--locked");
  });
  test("new lessons inherit the course gate; has_preview derives from actual gate", () => {
    // Phase H2: no automatic first-lesson Free preview. createLesson
    // inserts gate_mode 'inherit' unconditionally (team sets
    // Free/Members/Premium/VIP in the gate editor); the badge still
    // derives from the effective gate via has_preview SQL.
    expect(classroomSrc).toContain("AS has_preview");
    expect(classroomSrc).toContain("NULL, 0, 'inherit'");
    expect(classroomSrc).not.toContain("THEN 'free' ELSE NULL END");
    expect(classroomSrc).not.toContain("THEN 'custom' ELSE 'inherit' END");
  });
});
