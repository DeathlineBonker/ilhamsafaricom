// Geometry reason (mega P2): card media preview structure; preview behaviour asserted by value, retained locks pin card wiring.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { firstMediaPreview } from "../src/portable";

const pt = (blocks: unknown[]) => JSON.stringify(blocks);
const text = { _type: "block", _key: "a", style: "normal", markDefs: [], children: [{ _type: "span", _key: "s", text: "hi", marks: [] }] };

describe("card media preview (Skool right thumbnail)", () => {
  test("youtube block -> yt thumbnail + video flag", () => {
    const p = firstMediaPreview(pt([text, { _type: "youtube", _key: "y", videoId: "dQw4w9WgXcQ" }]));
    expect(p).toEqual({ src: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg", video: true });
  });
  test("first media wins; image has no video flag", () => {
    const p = firstMediaPreview(pt([
      { _type: "image", _key: "i", src: "https://example.com/a.jpg" },
      { _type: "youtube", _key: "y", videoId: "dQw4w9WgXcQ" },
    ]));
    expect(p).toEqual({ src: "https://example.com/a.jpg", video: false });
  });
  test("falls back to image_url, null when no media", () => {
    expect(firstMediaPreview(pt([text]), "https://example.com/c.jpg"))
      .toEqual({ src: "https://example.com/c.jpg", video: false });
    expect(firstMediaPreview(pt([text]))).toBeNull();
    expect(firstMediaPreview(null, "javascript:alert(1)")).toBeNull();
  });
  test("legacy body markers: uploaded image post without body_pt", () => {
    expect(firstMediaPreview(null, null,
      "test image\n\n/api/community/media/community/abc-123.png"))
      .toEqual({ src: "/api/community/media/community/abc-123.png", video: false });
    // Inline media path and external image URL count too.
    expect(firstMediaPreview(pt([text]), null,
      "look /api/community/media/community/xyz-9.jpg here"))
      .toEqual({ src: "/api/community/media/community/xyz-9.jpg", video: false });
    expect(firstMediaPreview(null, null, "see https://example.com/pic.webp?w=800 now"))
      .toEqual({ src: "https://example.com/pic.webp?w=800", video: false });
  });
  test("legacy body markers: YouTube post without body_pt", () => {
    expect(firstMediaPreview(null, null,
      "watch this\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ"))
      .toEqual({ src: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg", video: true });
    expect(firstMediaPreview(null, null, "https://youtu.be/dQw4w9WgXcQ."))
      .toEqual({ src: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg", video: true });
    expect(firstMediaPreview(pt([text]), null,
      "E2E test link (https://www.youtube.com/shorts/dQw4w9WgXcQ)"))
      .toEqual({ src: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg", video: true });
  });
  test("legacy scan keeps document order, ignores code fences and plain links", () => {
    expect(firstMediaPreview(null, null,
      "https://example.com/a.jpg then https://youtu.be/dQw4w9WgXcQ"))
      .toEqual({ src: "https://example.com/a.jpg", video: false });
    expect(firstMediaPreview(null, null,
      "```\nhttps://youtu.be/dQw4w9WgXcQ\n```\nread https://example.com/article"))
      .toBeNull();
    // body_pt media still wins over the legacy projection.
    expect(firstMediaPreview(
      pt([{ _type: "image", _key: "i", src: "https://example.com/pt.jpg" }]), null,
      "https://youtu.be/dQw4w9WgXcQ"))
      .toEqual({ src: "https://example.com/pt.jpg", video: false });
  });
  test("card is 77x72 with play pill and 2-line excerpt", () => {
    const card = readFileSync(new URL("../../../src/components/community/PostCard.astro", import.meta.url), "utf8");
    expect(card).toContain("width: 77px; height: 72px");
    expect(card).toContain("post__play");
    expect(card).toContain("preview.video");
    expect(card).toContain("-webkit-line-clamp: 2");
  });
});
