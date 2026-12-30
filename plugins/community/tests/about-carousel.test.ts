// About gallery carousel + owner frame + gallery editor guards.
// Behaviour where a pure door exists (parseAboutMedia, registry
// facade render); source guards for the Astro/React surfaces —
// the repo has no jsdom, same pattern as phase1-shell.test.ts.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseAboutMedia } from "../src/rules";
import { recognizeVideoEmbed, renderMediaHtml } from "../src/media/registry";

const about = readFileSync("src/pages/community/[slug]/about.astro", "utf8");
const settings = readFileSync("plugins/community/src/admin/SettingsTab.tsx", "utf8");
const admin = readFileSync("plugins/community/src/admin.tsx", "utf8");
const has = (src: string, sub: string) => src.indexOf(sub) > -1;

describe("about gallery data door", () => {
  test("empty / broken JSON reads as no gallery (cover fallback)", () => {
    expect(parseAboutMedia("")).toEqual([]);
    expect(parseAboutMedia(null)).toEqual([]);
    expect(parseAboutMedia(undefined)).toEqual([]);
    expect(parseAboutMedia("not json")).toEqual([]);
    expect(parseAboutMedia("{}")).toEqual([]);
  });

  test("valid items keep order, junk items drop, cap is 6", () => {
    const items = [
      { kind: "embed", provider: "youtube", providerId: "dQw4w9WgXcQ" },
      { kind: "image", src: "/api/community/media/community/a.png" },
      { kind: "video", src: "/api/community/media/community/b.mp4" },
      { kind: "audio", src: "/api/community/media/community/c.mp3" },
      { kind: "image", src: "https://evil.example/x.png" },
      { kind: "embed", provider: "slides", providerId: "abcdefghijklmnopqrst" },
      "junk",
      null,
    ];
    const parsed = parseAboutMedia(JSON.stringify(items));
    expect(parsed.map((i) => i.kind)).toEqual(["embed", "image", "video"]);
    const many = Array.from({ length: 9 }, (_, i) => ({
      kind: "image", src: `/api/community/media/community/${i}.png`,
    }));
    expect(parseAboutMedia(JSON.stringify(many))).toHaveLength(6);
  });

  test("embed slide murni: data-media-* figure + lazy iframe provider", () => {
    const html = renderMediaHtml({
      _type: "media", _key: "about-gallery-0", kind: "embed",
      provider: "youtube", providerId: "dQw4w9WgXcQ",
    });
    expect(has(html, 'data-media-kind="embed"')).toBe(true);
    expect(has(html, 'data-media-provider="youtube"')).toBe(true);
    expect(has(html, "data-media-facade")).toBe(false);
    expect(html).toContain("<iframe");
    expect(html).toContain('loading="lazy"');
    // The editor's link door recognizes video providers only.
    expect(recognizeVideoEmbed("https://youtu.be/dQw4w9WgXcQ")?.provider).toBe("youtube");
    expect(recognizeVideoEmbed("https://docs.google.com/presentation/d/abcdefghijklmnopqrst/edit")).toBeNull();
  });
});

describe("about carousel surface", () => {
  test("gallery from about_media_json, cover fallback, private gate hides", () => {
    expect(has(about, "parseAboutMedia(community.about_media_json)")).toBe(true);
    expect(has(about, "privateGate ? [] : parseAboutMedia")).toBe(true);
    expect(has(about, '{ kind: "image", src: community.cover_url }')).toBe(true);
    expect(has(about, "{slides.length > 0 && (")).toBe(true);
  });

  test("scroll-snap 16/9, controls only when more than one slide", () => {
    expect(has(about, "scroll-snap-type: x mandatory")).toBe(true);
    expect(has(about, "aspect-ratio: 16/9")).toBe(true);
    expect(about.split("{slides.length > 1 && (")).toHaveLength(3);
    expect(has(about, "data-about-prev")).toBe(true);
    expect(has(about, "data-about-next")).toBe(true);
    expect(has(about, "data-about-dot={i}")).toBe(true);
    expect(has(about, "data-about-counter")).toBe(true);
    expect(has(about, "1 / {slides.length}")).toBe(true);
  });

  test("keyboard, aria, reduced motion, 44px targets", () => {
    expect(has(about, 'aria-roledescription="carousel"')).toBe(true);
    expect(has(about, 'aria-roledescription="slide"')).toBe(true);
    expect(has(about, 'e.key === "ArrowLeft"')).toBe(true);
    expect(has(about, 'e.key === "ArrowRight"')).toBe(true);
    expect(has(about, 'matchMedia("(prefers-reduced-motion: reduce)")')).toBe(true);
    expect(has(about, "@media (prefers-reduced-motion: reduce)")).toBe(true);
    expect(has(about, "width: var(--tap-target); height: var(--tap-target)")).toBe(true);
  });

  test("video slide is native; embed slide is the registry pure iframe", () => {
    expect(has(about, 'data-media-kind="video"')).toBe(true);
    expect(has(about, "controls playsinline preload=\"metadata\"")).toBe(true);
    expect(has(about, "renderMediaHtml({ _type: \"media\"")).toBe(true);
    expect(has(about, 'kind: "embed", provider: item.provider')).toBe(true);
  });

  test("leaving a slide stops its media through the one door", () => {
    expect(has(about, 'import { stopMediaIn } from "../../../../plugins/community/src/media/viewer"')).toBe(true);
    // Arrow/dot/keyboard path and swipe-settle path both stop the
    // slide being left.
    expect(about.split("stopMediaIn(slideEls[index])")).toHaveLength(3);
  });

  test("owner avatar carries the level frame at 44px", () => {
    expect(has(about,
      "size={44} level={levelForPoints(owner.points_total ?? 0, levelConfig)}")).toBe(true);
    expect(has(about, "parseLevelConfig(community.level_config)")).toBe(true);
  });

  test("spacing comes from shell tokens, not literal px padding", () => {
    expect(has(about, ".about-body { padding: var(--card-pad); }")).toBe(true);
    expect(has(about, ".reviews { margin-top: var(--card-gap); padding: var(--card-pad); }")).toBe(true);
    expect(about).not.toContain("padding: 22px");
    expect(about).not.toContain("margin: 10px 0 0");
  });

  test("JSON-LD video comes from the gallery first, description fallback", () => {
    expect(has(about,
      'slides.find((m) => m.kind === "video" || m.kind === "embed")')).toBe(true);
    expect(has(about, "legacyToMedia(b)")).toBe(true);
  });
});

describe("about gallery editor (Manage Settings)", () => {
  test("state, dirty, save payload and discard all carry about_media", () => {
    expect(has(settings, "parseAboutMedia(data.community.about_media_json)")).toBe(true);
    expect(has(settings, "parseAboutMedia(summary.community.about_media_json)")).toBe(true);
    expect(has(settings, "about_media: aboutMedia")).toBe(true);
    expect(has(settings, "setAboutMedia(parseAboutMedia(c.about_media_json))")).toBe(true);
  });

  test("add photo / video link / video upload, cap 6, reorder, remove", () => {
    expect(has(settings, "ABOUT_MEDIA_MAX, COMMUNITY_LINKS_MAX")).toBe(true);
    expect(has(settings, '<MediaPicker label="Add photo" value=""')).toBe(true);
    expect(has(settings, "parseEmbedInput(aboutVideoUrl, \"about\")")).toBe(true);
    expect(has(settings, 'uploadMediaWithRetry(file, { isStaff: true, kinds: ["video"] })')).toBe(true);
    expect(has(settings, "moveAboutMedia(i, -1)")).toBe(true);
    expect(has(settings, "moveAboutMedia(i, 1)")).toBe(true);
    expect(has(settings, "cur.filter((_, j) => j !== i)")).toBe(true);
  });

  test("owner-only: every gallery control disabled for non-owners", () => {
    const gallery = settings.slice(
      settings.indexOf("About gallery (max"),
      settings.indexOf('<MediaPicker label="Community logo"'));
    expect(gallery.length).toBeGreaterThan(0);
    expect(has(gallery, "disabled={!isOwner}")).toBe(true);
    expect(gallery).not.toContain("disabled={false}");
  });
});

describe("manage tab change stops hidden-panel media", () => {
  test("previous panel is stopped on navigate and on hash route change", () => {
    expect(has(admin, 'import { stopMediaIn } from "./media/viewer";')).toBe(true);
    expect(has(admin, "data-manage-panel=")).toBe(true);
    expect(admin.split("stopMediaIn(panel)")).toHaveLength(3);
    expect(has(admin, "if (tab !== route.tab) stopPanelMedia(route.tab);")).toBe(true);
  });
});
