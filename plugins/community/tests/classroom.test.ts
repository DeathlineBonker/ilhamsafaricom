// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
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
