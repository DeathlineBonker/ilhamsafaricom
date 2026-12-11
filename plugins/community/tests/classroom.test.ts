// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { videoEmbedUrl } from "../src/rules";

describe("videoEmbedUrl", () => {
  test("youtube watch and short links", () => {
    expect(videoEmbedUrl("https://www.youtube.com/watch?v=abc123XYZ_-")).toContain("/embed/abc123XYZ_-");
    expect(videoEmbedUrl("https://youtu.be/abc123XYZ_-")).toContain("/embed/abc123XYZ_-");
  });
  test("vimeo", () => {
    expect(videoEmbedUrl("https://vimeo.com/123456")).toBe("https://player.vimeo.com/video/123456");
  });
  test("rejects others", () => {
    expect(videoEmbedUrl("https://example.com/video")).toBeNull();
    expect(videoEmbedUrl("")).toBeNull();
  });
});
