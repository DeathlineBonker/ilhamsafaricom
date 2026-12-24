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
const searchOwner = read("../src/search.ts");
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

// Geometry reason (mega P2): locked treatment is a visual contract —
// one dim level + opaque chip everywhere. Asserted on parsed CSS
// declarations (values/relationships), not exact source sentences.
const decls = (css: string, needle: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].includes(needle))
    .flatMap((m) => m[2].split(";").flatMap((d) => {
      const k = d.indexOf(":");
      return k < 0 ? [] : [{ prop: d.slice(0, k).trim(), value: d.slice(k + 1).trim() }];
    }));
const customProps = (css: string) => new Map(
  [...css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

describe("N1 one locked treatment", () => {
  test("token owns brightness .72 + chip + scrim", () => {
    const props = customProps(tokens);
    const brightness = Number(props.get("--locked-cover-filter")
      ?.match(/brightness\(([\d.]+)\)/)?.[1]);
    expect(brightness).toBeGreaterThan(0.6);
    expect(brightness).toBeLessThan(0.85); // dimmed, still recognisable
    for (const name of ["--locked-chip-bg", "--locked-chip-fg",
      "--locked-chip-border", "--scrim"])
      expect(props.has(name)).toBe(true);
    // Chip is opaque enough to read over any cover.
    const chipAlpha = Number(props.get("--locked-chip-bg")
      ?.match(/\/\s*([\d.]+)\)/)?.[1] ?? 1);
    expect(chipAlpha).toBeGreaterThanOrEqual(0.7);
    // The one treatment class consumes the token; chip is padded,
    // bold, small text (parsed declarations, exact values may drift).
    expect(decls(tokens, ".locked-cover")
      .some((d) => d.prop === "filter" && d.value.includes("var(--locked-cover-filter)")))
      .toBe(true);
    const chip = decls(tokens, ".locked-chip");
    expect(chip.some((d) => d.prop === "padding")).toBe(true);
    expect(chip.some((d) => d.prop === "font-weight"
      && Number(d.value) >= 600)).toBe(true);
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
      read("../src/admin/window.tsx"),
    ];
    for (const src of surfaces)
      for (const line of src.split("\n"))
        if (line.includes("::backdrop") && line.includes("background"))
          expect(line).toContain("var(--scrim");
    // Manage window overlay (mega M1-M7) uses the same scrim token.
    expect(read("../src/admin/window.tsx")).toContain("bg-[var(--scrim)]");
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
    const sm = decls(tokens, ".locked-chip--sm");
    expect(sm.some((d) => d.prop === "font-size"
      && parseFloat(d.value) <= 12)).toBe(true);
    // H1: locked classroom cover is a LINK into the course (gate
    // chip stays as the label), keyboard-visible like any cover.
    expect(classroom).not.toContain("cover--locked");
    expect(decls(classroom, ".cover:focus-visible").length)
      .toBeGreaterThan(0);
  });

  test("search Classroom rows carry the lock label via resolveGate", () => {
    // Search realtime contract: gate resolution moved to the search
    // owner door (plugins/community/src/search.ts) so the page and
    // the realtime endpoint share one answer; the page only renders
    // the label. Pin follows the owner, not the old page location.
    expect(searchOwner).toContain("resolveGate([c]");
    expect(search).not.toContain("resolveGate([c]");
    // C15 S1: lock icon is inline SVG next to the gate label.
    expect(search).toContain("{gateLabel(courseGates[i].gate)}");
    expect(search).not.toContain("🔒");
    expect(search).toContain("!courseGates[i].allowed");
  });
});

describe("N2 course banner", () => {
  test("below coursebar, above locked/layout, capped heights", () => {
    expect(course.indexOf('class="coursebar"')).toBeLessThan(course.indexOf("<CourseBanner"));
    expect(course.indexOf("<CourseBanner")).toBeLessThan(course.indexOf("{showLocked && ("));
    // Capped heights as parsed clamp bounds: desktop cap > phone cap,
    // neither swallows the viewport; landscape phones shrink further.
    const clamps = [...banner.matchAll(
      /height:\s*clamp\((\d+)px,[^,]+,\s*(\d+)px\)/g)]
      .map((m) => ({ min: Number(m[1]), max: Number(m[2]) }));
    expect(clamps.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...clamps.map((c) => c.max))).toBeLessThanOrEqual(320);
    expect(Math.min(...clamps.map((c) => c.max))).toBeLessThanOrEqual(200);
    expect(/@media[^{]*orientation:\s*landscape/.test(banner)).toBe(true);
    const heights = decls(banner, ".course-banner")
      .filter((d) => d.prop === "height" && /^\d+px$/.test(d.value))
      .map((d) => parseFloat(d.value));
    expect(Math.min(...heights)).toBeLessThanOrEqual(160);
    expect(decls(banner, ".course-banner")
      .some((d) => d.prop === "border-radius")).toBe(true);
    const imgAttrs = new Set([...banner.matchAll(/(\w[\w-]*)="([^"]*)"/g)]
      .map((m) => `${m[1]}=${m[2]}`));
    expect(imgAttrs.has("fetchpriority=high")).toBe(true);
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
    // Guidance role (T3 shortened the sentence): the cover field
    // carries size guidance + a banner-crop preview, wired through
    // MediaPicker's bannerPreview prop with a wide preview ratio.
    const guidance = classroomTab.match(/guidance="([^"]+)"/)?.[1] ?? "";
    expect(/\d+×\d+/.test(guidance)).toBe(true); // recommended size stated
    expect(/crop/i.test(guidance)).toBe(true); // crop warning stated
    expect(/<MediaPicker[^>]*bannerPreview/.test(classroomTab)).toBe(true);
    expect(/bannerPreview\?:\s*boolean/.test(mediaPicker)).toBe(true);
    const ratios = [...mediaPicker.matchAll(/aspect-\[(\d+)\/(\d+)\]/g)]
      .map((m) => Number(m[1]) / Number(m[2]));
    expect(Math.max(...ratios)).toBeGreaterThan(3); // wide banner preview
    // Upload compresses with a fallback, SVG exempt (vector).
    expect(/compressImageIfLarge\(file\)\.catch/.test(upload)).toBe(true);
    expect(/image\/svg\+xml/.test(upload)).toBe(true);
  });
});
