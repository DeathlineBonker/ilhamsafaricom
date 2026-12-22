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
  test("one handler on data-media-*, watermark stage fullscreen, zoom/swipe/keyboard", () => {
    expect(viewer).toContain("[data-media-open]");
    expect(viewer).toContain("[data-media-facade]");
    // Media contract 2026-12-22 (Henry): viewer-name watermark
    // moves over gated video; fullscreen is our stage container
    // so the watermark stays; no download affordance.
    for (const marker of ["media__watermark", "data-viewer-name", "stage.requestFullscreen", "nodownload"])
      expect(viewer.includes(marker)).toBe(true);
    expect(viewer).not.toContain("orientation");
    // Post modal mobile: work-class rule must be a valid rule
    // (missing "{" once dropped it -> sheet geometry, top gap).
    const dialog = read("plugins/community/src/dialog.ts");
    expect(dialog).toContain(":is(.cm dialog.cm-work,.cm-root dialog.cm-work){left:0;right:0;top:auto;bottom:var(--kb-inset,0px)");
    expect(dialog).toContain(".cm dialog.cm__post-modal{overflow:hidden}");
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
