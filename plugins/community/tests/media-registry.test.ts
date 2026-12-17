// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { recognizeEmbed, renderMediaHtml, mediaPreview, mediaPlain, renderMediaEmailHtml } from "../src/media/registry";
import { validatePortableText, renderPortableHtml, legacyTextToPortable } from "../src/portable";

describe("media registry R1", () => {
  test("recognizes youtube/vimeo/loom, rejects arbitrary iframe hosts", () => {
    expect(recognizeEmbed("https://youtu.be/dQw4w9WgXcQ")).toMatchObject({ provider: "youtube" });
    expect(recognizeEmbed("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toMatchObject({ vertical: true });
    expect(recognizeEmbed("https://vimeo.com/123456789")).toMatchObject({ provider: "vimeo" });
    expect(recognizeEmbed("https://www.loom.com/share/abcdef0123456789abcdef01")).toMatchObject({ provider: "loom" });
    expect(recognizeEmbed("https://evil.example/embed/x")).toBeNull();
  });
  test("every kind renders data-media markup, facade has no iframe", () => {
    const img = renderMediaHtml({ _type: "media", _key: "a", kind: "image", src: "/api/community/media/community/x.png", width: 800, height: 600, caption: "cap" }, { group: "g1" });
    expect(img).toContain('data-media-kind="image"'); expect(img).toContain("data-media-open");
    expect(img).toContain('width="800"'); expect(img).toContain("cap");
    const emb = renderMediaHtml({ _type: "media", _key: "b", kind: "embed", provider: "vimeo", providerId: "123456789" });
    expect(emb).toContain("data-media-facade"); expect(emb).not.toContain("<iframe");
    expect(renderMediaHtml({ _type: "media", _key: "c", kind: "video", src: "/api/community/media/community/x.mp4" })).toContain("<video");
    expect(renderMediaHtml({ _type: "media", _key: "d", kind: "audio", src: "/api/community/media/community/x.mp3" })).toContain("<audio");
    expect(renderMediaHtml({ _type: "media", _key: "e", kind: "file", src: "/api/community/media/community/x.pdf", name: "a.pdf", size: 2048 })).toContain("download");
    expect(renderMediaHtml({ _type: "media", _key: "f", kind: "image", src: "javascript:alert(1)" })).toBe("");
  });
  test("legacy blocks read as media; new writes are media only", () => {
    const v = validatePortableText([
      { _type: "image", _key: "i", src: "/api/community/media/community/x.png" },
      { _type: "youtube", _key: "y", videoId: "dQw4w9WgXcQ" },
      { _type: "media", _key: "m", kind: "embed", provider: "loom", providerId: "abcdef0123456789abcdef01" },
    ], "member");
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value.map((b) => b._type)).toEqual(["media", "media", "media"]);
    const pt = legacyTextToPortable("hi\nhttps://vimeo.com/123456789");
    expect(pt.some((b) => b._type === "media")).toBe(true);
    const html = renderPortableHtml([{ _type: "image", _key: "i", src: "/api/community/media/community/x.png" }] as any);
    expect(html).toContain('data-media-kind="image"');
  });
  test("preview/plain/email from registry, email never iframe", () => {
    const emb = { _type: "media", _key: "b", kind: "embed", provider: "youtube", providerId: "dQw4w9WgXcQ" } as const;
    expect(mediaPreview(emb)).toMatchObject({ video: true });
    expect(mediaPlain(emb)).toContain("youtube.com/watch");
    expect(renderMediaEmailHtml(emb, "https://x.test")).not.toContain("<iframe");
  });
  test("consecutive images share a gallery group", () => {
    const html = renderPortableHtml([
      { _type: "media", _key: "1", kind: "image", src: "/api/community/media/community/a.png" },
      { _type: "media", _key: "2", kind: "image", src: "/api/community/media/community/b.png" },
    ] as any);
    expect(html.match(/data-media-group="g1"/g)).toHaveLength(2);
  });
});
