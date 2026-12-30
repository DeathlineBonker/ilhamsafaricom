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
  test("canonicalLessonVideoUrl: embed code -> canonical, raw HTML never stored", () => {
    expect(canonicalLessonVideoUrl(
      '<iframe src="https://allplay.nulis.in/v/280afa44e0f2" allowfullscreen></iframe>'))
      .toEqual({ url: "https://allplay.nulis.in/v/280afa44e0f2", aspect: "" });
    // Fase 2: iframe 9/16 -> aspect captured at the parse door;
    // plain URL -> aspect kosong jujur. Preserve-on-resave is
    // locked in classroom.ts updateLesson (same URL, no signal
    // keeps stored aspect; changed URL without signal clears).
    expect(canonicalLessonVideoUrl(
      '<iframe src="https://allplay.nulis.in/v/2edcc05e9530" style="width:100%;aspect-ratio:9/16" allowfullscreen></iframe>'))
      .toEqual({ url: "https://allplay.nulis.in/v/2edcc05e9530", aspect: "9/16" });
    expect(canonicalLessonVideoUrl("https://allplay.nulis.in/v/2edcc05e9530").aspect).toBe("");
    expect(canonicalLessonVideoUrl("https://youtu.be/dQw4w9WgXcQ").url)
      .toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(canonicalLessonVideoUrl("")).toEqual({ url: "", aspect: "" });
    expect(canonicalLessonVideoUrl(
      "/api/community/media/community/abc123.mp4").url)
      .toBe("/api/community/media/community/abc123.mp4");
    expect(() => canonicalLessonVideoUrl(
      '<iframe src="https://evil.example/v/x" onload="alert(1)"></iframe>'))
      .toThrow("Example:");
    expect(() => canonicalLessonVideoUrl("https://example.com/video"))
      .toThrow("Example:");
  });
});

import { canonicalLessonVideoUrl, lessonNeighbors, orderedLessons, withLessonDone } from "../src/classroom";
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
  test("lesson done is boolean at the domain boundary, never stray 0", () => {
    expect(withLessonDone({ id: "a", done: 0 }).done).toBe(false);
    expect(withLessonDone({ id: "b", done: 1 }).done).toBe(true);
    expect(withLessonDone({ id: "c", done: true }).done).toBe(true);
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

import { lockedLessonPreview } from "../src/classroom";
import { effectiveTeaserMode } from "../src/rules";
import { portableCharCount, portableToPlain } from "../src/portable";
describe("operator Fase 3 locked teaser (one owner)", () => {
  const para = (key: string, text: string, style = "normal") => ({
    _type: "block", _key: key, style, markDefs: [],
    children: [{ _type: "span", _key: `${key}s`, text, marks: [] }],
  });
  const media = { _type: "image", _key: "img", src: "/api/community/media/x.png" };
  const video = { _type: "youtube", _key: "yt", url: "https://youtube.com/watch?v=secret" };
  const body = [
    media, para("h", "Judul besar", "h2"),
    para("p1", "Paragraf pertama yang boleh dilihat."),
    video, para("p2", "Paragraf kedua rahasia berbayar."),
    para("p3", "Paragraf ketiga juga rahasia."),
  ] as never;

  test("default is first paragraph only, heading/media/video never ride", () => {
    const out = lockedLessonPreview(body, null, null);
    expect(portableToPlain(out)).toBe("Paragraf pertama yang boleh dilihat.");
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(JSON.stringify(out)).not.toContain("media/x.png");
    expect(JSON.stringify(out)).not.toContain("rahasia");
  });
  test("lesson mode wins, course is default, garbage falls to first paragraph", () => {
    expect(effectiveTeaserMode(null, "none")).toBe("none");
    expect(effectiveTeaserMode("percent_30", "none")).toBe("percent_30");
    expect(effectiveTeaserMode("junk", "junk")).toBe("first_paragraph");
    expect(lockedLessonPreview(body, "none", "first_paragraph")).toEqual([]);
    expect(lockedLessonPreview(body, null, "none")).toEqual([]);
  });
  test("percent_30 cuts visible text and strips media wherever it sits", () => {
    const out = lockedLessonPreview(body, "percent_30", null);
    const plain = portableToPlain(out);
    expect(plain.length).toBeGreaterThan(0);
    expect(plain).not.toContain("Paragraf ketiga");
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(JSON.stringify(out)).not.toContain("media/x.png");
  });
  test("first paragraph hard cap 600 visible chars incl ellipsis", () => {
    const long = [para("p1", "kata ".repeat(300).trim()),
      para("p2", "rahasia")] as never;
    const out = lockedLessonPreview(long, null, null);
    expect(portableCharCount(out)).toBeLessThanOrEqual(600);
    expect(portableToPlain(out)).not.toContain("rahasia");
  });
  test("empty/media-only body teasers empty in every mode", () => {
    for (const mode of ["first_paragraph", "percent_30", "none"] as const) {
      expect(lockedLessonPreview([media, video] as never, mode, null)).toEqual([]);
      expect(lockedLessonPreview([], mode, null)).toEqual([]);
      expect(lockedLessonPreview(null, mode, null)).toEqual([]);
    }
  });
  test("classroom input accepts teaser modes, rejects junk, null explicit", () => {
    expect(classroomInputSchema.parse(
      { action: "create-course", title: "C", teaser_mode: "none" }).teaser_mode).toBe("none");
    expect(classroomInputSchema.parse(
      { action: "update-lesson", lesson_id: "l1", title: "L", teaser_mode: null }).teaser_mode).toBeNull();
    expect(() => classroomInputSchema.parse(
      { action: "create-course", title: "C", teaser_mode: "half" })).toThrow();
  });
});
