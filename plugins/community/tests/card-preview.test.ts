import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { firstMediaPreview } from "../src/portable";

const pt = (blocks: unknown[]) => JSON.stringify(blocks);
const text = { _type: "block", _key: "a", style: "normal", markDefs: [], children: [{ _type: "span", _key: "s", text: "hi", marks: [] }] };

describe("card media preview (Skool right thumbnail)", () => {
  test("youtube block -> yt thumbnail + video flag", () => {
    const p = firstMediaPreview(pt([text, { _type: "youtube", _key: "y", videoId: "dQw4w9WgXcQ" }]));
    expect(p).toEqual({ src: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", video: true });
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
  test("card is 77x72 with play pill and 2-line excerpt", () => {
    const card = readFileSync(new URL("../../../src/components/community/PostCard.astro", import.meta.url), "utf8");
    expect(card).toContain("width: 77px; height: 72px");
    expect(card).toContain("post__play");
    expect(card).toContain("preview.video");
    expect(card).toContain("-webkit-line-clamp: 2");
  });
});
