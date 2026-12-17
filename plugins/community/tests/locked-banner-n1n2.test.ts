// N1+N2 (mobile-extra locked/banner contract): one locked-cover
// treatment (token brightness .72 + opaque chip) on every surface,
// search gate label, one --scrim, course banner below the coursebar
// (max 320 desktop / 200 phone), description locked-or-0-lessons
// only, Manage guidance + banner crop preview, MediaPicker uploads
// through compressImageIfLarge. Grep guards; geometry/contrast on a
// real device still owed before the contract closes.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const tokens = read("../../../src/styles/tokens.css");
const gateModal = read("../../../src/components/community/GateModal.astro");
const banner = read("../../../src/components/community/CourseBanner.astro");
const classroom = read("../../../src/pages/community/[slug]/classroom/index.astro");
const course = read("../../../src/pages/community/[slug]/classroom/[course].astro");
const calendar = read("../../../src/pages/community/[slug]/calendar.astro");
const search = read("../../../src/pages/community/[slug]/search.astro");
const mediaPicker = read("../src/admin/MediaPicker.tsx");
const upload = read("../src/media/upload-client.ts");
const classroomTab = read("../src/admin/ClassroomTab.tsx");

function astroFiles(dir: URL): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? astroFiles(new URL(`${e.name}/`, dir))
      : e.name.endsWith(".astro")
        ? [readFileSync(new URL(e.name, dir), "utf8")]
        : []);
}

describe("N1 one locked treatment", () => {
  test("token owns brightness .72 + chip + scrim", () => {
    expect(tokens).toContain("--locked-cover-filter: brightness(0.72) saturate(0.85);");
    expect(tokens).toContain("--locked-chip-bg: rgb(20 18 16 / 0.72);");
    expect(tokens).toContain("--locked-chip-fg: #fff;");
    expect(tokens).toContain("--locked-chip-border: rgb(255 255 255 / 0.18);");
    expect(tokens).toContain("--scrim: rgb(20 18 16 / 0.5);");
    expect(tokens).toContain(".locked-cover { filter: var(--locked-cover-filter); }");
    expect(tokens).toContain("padding: 8px 14px;");
    expect(tokens).toContain("font-size: 13px; font-weight: 700;");
  });

  test("guard: no per-surface brightness( in community surfaces", () => {
    const surfaces = [
      ...astroFiles(new URL("../../../src/pages/community/", import.meta.url)),
      ...astroFiles(new URL("../../../src/components/community/", import.meta.url)),
      read("../../../src/layouts/CommunityLayout.astro"),
    ];
    for (const src of surfaces) expect(src).not.toContain("brightness(");
  });

  test("guard: every ::backdrop uses the one --scrim token", () => {
    const surfaces = [
      ...astroFiles(new URL("../../../src/pages/community/", import.meta.url)),
      ...astroFiles(new URL("../../../src/components/community/", import.meta.url)),
      read("../../../src/layouts/CommunityLayout.astro"),
      read("../src/admin/styles.ts"),
    ];
    for (const src of surfaces)
      for (const line of src.split("\n"))
        if (line.includes("::backdrop") && line.includes("background"))
          expect(line).toContain("var(--scrim");
  });

  test("chip on classroom card, event thumb + modal, GateModal, banner", () => {
    for (const src of [classroom, calendar, gateModal, banner]) {
      expect(src).toContain("locked-cover");
      expect(src).toContain("locked-chip");
    }
    // The old double-dark overlays are gone.
    expect(classroom).not.toContain("rgba(0,0,0,0.45)");
    expect(classroom).not.toContain('class="dim"');
    expect(calendar).not.toContain("rgba(20,18,16,0.62)");
    expect(calendar).not.toContain("event__lock");
    // Event modal cover dims when locked (list/modal agree now).
    expect(calendar).toContain('"locked-cover": !unlocked[i]');
    // Small chip wraps in the 92px phone thumb.
    expect(calendar).toContain("locked-chip--sm");
    expect(tokens).toContain(".locked-chip--sm { padding: 6px 10px; font-size: 11px;");
    // Locked classroom cover is keyboard-visible.
    expect(classroom).toContain(".cover--locked:focus-visible");
  });

  test("search Classroom rows carry the lock label via resolveGate", () => {
    expect(search).toContain("resolveGate([c]");
    expect(search).toContain("🔒 {gateLabel(courseGates[i].gate)}");
    expect(search).toContain("!courseGates[i].allowed");
  });
});

describe("N2 course banner", () => {
  test("below coursebar, above locked/layout, capped heights", () => {
    expect(course.indexOf('class="coursebar"')).toBeLessThan(course.indexOf("<CourseBanner"));
    expect(course.indexOf("<CourseBanner")).toBeLessThan(course.indexOf("{showLocked && ("));
    expect(banner).toContain("height: clamp(220px, 26vw, 320px)");
    expect(banner).toContain("height: clamp(160px, 52vw, 200px)");
    expect(banner).toContain("(orientation: landscape) and (max-height: 500px)");
    expect(banner).toContain("height: 140px");
    expect(banner).toContain("border-radius: 14px");
    expect(banner).toContain('fetchpriority="high"');
    expect(banner).not.toContain('loading="lazy"');
    // No cover = no empty banner box.
    expect(banner).toContain("{(coverUrl || showDescription) && (");
    expect(banner).toContain("{coverUrl && (");
  });

  test("locked chip is the course gate; description locked/0 only, once", () => {
    expect(course).toContain("locked={!courseGate.allowed}");
    expect(course).toContain("showDescription={!courseGate.allowed || lessons.length === 0}");
    // The old locked-card cover + duplicate description are gone.
    expect(course).not.toContain(".locked img");
    expect(course).not.toContain('class="desc"');
    expect(banner).toContain('class="course-banner__desc"');
  });

  test("Manage guidance + banner crop preview; upload compresses", () => {
    expect(classroomTab).toContain(
      "Recommended 1600×900 (16:9). Keep title/logo in the center band — the course-page banner crops top and bottom.",
    );
    expect(classroomTab).toContain("bannerPreview");
    expect(mediaPicker).toContain("Course-page banner crop preview");
    expect(mediaPicker).toContain('aspectRatio: "31 / 8"');
    expect(upload).toContain("compressImageIfLarge(file).catch");
    expect(upload).toContain('file.type === "image/svg+xml"');
  });
});
