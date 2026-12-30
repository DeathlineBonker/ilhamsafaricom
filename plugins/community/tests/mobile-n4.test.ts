// N4 geometry polish (mobile-extra contract): landscape layer,
// calendar chip tablet, tablet cap, feed spacing, zoom leaks,
// classroom sisa. Fase 3E guard conversion: CSS assertions parse
// declarations and assert values (parsed structure), dead patterns
// stay absence locks; rendered geometry is proven by the Playwright
// smoke + device screenshots, not by exact source strings.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cssPx as px, cssRule as rule } from "./helpers/css-rule";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const calendar = read("../../../src/pages/community/[slug]/calendar.astro");
const course = read("../../../src/pages/community/[slug]/classroom/[course].astro");
const profile = read("../../../src/pages/community/[slug]/profile.astro");
const wysiwyg = read("../src/wysiwyg.ts");
const dialog = read("../src/dialog.ts");

describe("N4 landscape layer", () => {
  test("landscape phone gets two-class dialogs + sticky tabs + 44px tabs", () => {
    const block = layout.slice(layout.indexOf("N4 geometry polish"));
    // A short-landscape media layer exists in layout and dialog owner.
    const media = [...block.matchAll(/@media \(([^)]+)\) and \(([^)]+)\)/g)]
      .map((m) => [m[1], m[2]]);
    expect(media).toContainEqual(
      ["orientation:landscape", "max-height:500px"]);
    const owner = dialog.slice(dialog.indexOf("DIALOG_SHEET_CSS"));
    expect([...owner.matchAll(/max-height:500px/g)].length)
      .toBeGreaterThanOrEqual(1);
    expect(rule(block, ".cm__tabs").position).toBe("sticky");
    expect(rule(block, ".cm__tab")["min-height"]).toBe("var(--tap-target)");
  });

  test("account menu is capped and scrolls (Sign out reachable)", () => {
    const caps = [...layout.matchAll(
      /\.cm__me-menu\{max-height:calc\(var\(--vvh,100dvh\) - (\d+)px\)/g)]
      .map((m) => Number(m[1]));
    expect(caps.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...caps)).toBeLessThanOrEqual(76);
    expect(rule(layout, ".cm__me-menu")["overflow-y"]).toBe("auto");
  });
});

describe("N4 tablet cap + feed spacing", () => {
  test("reading surfaces capped at 720 on tablet, grid surfaces not", () => {
    expect(layout.match(/data-tab=\{activeTab\}/g)?.length).toBe(1);
    const cap = rule(layout, '.cm[data-tab="community"] .cm__main');
    expect(px(cap["max-width"])).toBe(720);
    expect(cap["justify-self"]).toBe("center");
    const block = layout.slice(layout.indexOf("Tablet cap"));
    for (const tab of ["calendar", "classroom", "plans"])
      expect(block).not.toContain(`data-tab="${tab}"`);
  });

  test("phone shell chrome tightened to spacing tokens", () => {
    const block = layout.slice(layout.indexOf("Feed spacing"));
    expect(rule(block, ".cm")["padding-top"])
      .toBe("max(var(--spacing-3),var(--safe-top))");
    expect(rule(block, ".cm__tabs")["margin-top"]).toBe("var(--spacing-3)");
    expect(rule(block, ".cm__grid")["margin-top"])
      .toBe("var(--spacing-3-5)");
  });
});

describe("N4 calendar chip tablet", () => {
  test("chip target at 641-1024 outranks min-height:0", () => {
    const chip = rule(calendar, ".cal-grid .cal-chip");
    expect(chip.display).toBe("flex");
    expect(px(chip["min-height"])).toBeGreaterThanOrEqual(34);
  });
});

describe("N4 zoom leaks", () => {
  test("search header, referral, alt-image inputs are 16px", () => {
    expect(rule(layout, ".cm__search input")["font-size"])
      .toBe("var(--font-size-base)");
    expect(profile).not.toContain("color: inherit; font-size: 13px; }");
    expect(rule(wysiwyg, ".wys__alt input")["min-height"])
      .toBe("var(--tap-target)");
    expect(wysiwyg).not.toContain("font-size:15px}");
  });

  test("retry + alt buttons are 44px targets", () => {
    for (const sel of [".wys__status button", ".wys__alt button"]) {
      const r = rule(wysiwyg, sel);
      expect(r["min-height"]).toBe("var(--tap-target)");
      expect(r["min-width"]).toBe("var(--tap-target)");
    }
  });
});

describe("N4 classroom sisa", () => {
  test("drawer lock label sits below the title, not beside it", () => {
    expect(course.match(/side__lesson-title/g)?.length)
      .toBeGreaterThanOrEqual(1);
    const lesson = rule(course, ".side__lesson{");
    expect(lesson["min-height"]).toBe("var(--tap-target)");
    expect(lesson["flex-direction"]).toBe("column");
  });

  test("mark-as-done once, below the lesson only (Henry 2026-12-30: hapus Done atas)", () => {
    expect(course.match(/data-lesson=\{current\.id\}/g)?.length).toBe(1);
    expect(course.match(/class="done-row"/g)?.length).toBeGreaterThanOrEqual(1);
    // The one button syncs through the siblings loop.
    expect(course.match(/siblings\.forEach/g)?.length).toBeGreaterThanOrEqual(1);
  });

  test("prev card carries the lock label like next", () => {
    const gates = [...course.matchAll(/!gateFor\(nav\.(prev|next)\)\.allowed/g)]
      .map((m) => m[1]).sort();
    expect(gates).toEqual(["next", "prev"]);
  });

  test("lesson video is registry markup, eager header only, gate first (R4)", () => {
    expect(course).not.toContain("lesson-video");
    expect(course).not.toContain("videoEmbedUrl");
    // Denied readers never receive the embed URL: the gate check
    // exists exactly as a branch condition, counted not string-locked.
    expect(course.match(/if \(!currentGate\.allowed\b/g)?.length)
      .toBeGreaterThanOrEqual(1);
    // Eager hanya video header lesson (embed + upload); body
    // media tetap lazy lewat default registry.
    expect(course.match(/\{ eager: true \}/g)?.length).toBe(2);
  });

  test("dead CSS + dead previewText removed, fade anchored", () => {
    expect(course).not.toContain("previewText");
    expect(course).not.toContain(".lesson .body ul[data-type=");
    expect(course).not.toContain(".body a.mention-chip {");
    expect(course).not.toContain(".lesson h1{");
    expect(rule(course, ".lesson__head h3")["font-size"])
      .toBe("var(--font-size-xl)");
    expect(course.match(/gate__preview-wrap/g)?.length)
      .toBeGreaterThanOrEqual(1);
    expect(px(rule(course, ".gate__fade").height)).toBe(140);
    expect(course).not.toContain("margin-top: -140px");
  });
});
