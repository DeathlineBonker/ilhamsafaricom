// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("media viewer R2 (old lightbox destroyed)", () => {
  const layout = read("src/layouts/CommunityLayout.astro");
  const css = read("src/styles/media.css");
  const viewer = read("plugins/community/src/media/viewer.ts");
  test("layout has no lightbox; mounts MediaViewer once", () => {
    expect(layout.toLowerCase()).not.toContain("lightbox");
    expect(layout.match(/<MediaViewer \/>/g)).toHaveLength(1);
  });
  test("viewer geometry: fixed inset 0, intrinsic ratio, no dialog centering chain", () => {
    expect(css).toContain(".media-viewer{position:fixed;inset:0");
    expect(css).toContain("max-width:100%;max-height:100%");
    expect(css).not.toContain("translate:");
    expect(css).not.toContain("--kb-inset");
    expect(css).toContain("env(safe-area-inset-top)");
    expect(css).toContain("width:48px;height:48px");
  });
  test("one handler on data-media-*, video inline + native fullscreen, zoom/swipe/keyboard", () => {
    expect(viewer).toContain("[data-media-open]");
    expect(viewer).toContain("[data-media-facade]");
    expect(viewer).toContain("requestFullscreen");
    expect(viewer).not.toContain("cm-lightbox");
    expect(viewer).toContain("ArrowLeft"); expect(viewer).toContain("Escape");
    expect(viewer).toContain("pinchDist");
  });
  test("no second parser/uploader-era media hooks in src", () => {
    expect(read("plugins/community/src/wysiwyg.ts")).not.toContain("function youtubeId(");
    expect(read("plugins/community/src/richtext.ts")).not.toContain("<iframe");
    expect(read("src/styles/rich-body.css")).not.toContain("pt-youtube");
  });
});
