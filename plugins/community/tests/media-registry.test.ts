// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  recognizeEmbed, recognizeVideoEmbed, renderMediaHtml, mediaPreview,
  mediaPlain, renderMediaEmailHtml, embedSrc, embedPageUrl,
  EMBED_PROVIDER_CONTRACTS, EMBED_PROVIDER_IDS, providerAllowedOn,
  providersForSurface,
} from "../src/media/registry";
import { parseAboutMedia, aboutMediaItemSchema } from "../src/rules";
import { validatePortableText, renderPortableHtml, legacyTextToPortable } from "../src/portable";
import { setWatermarkVisible, watermarkStartsVisible } from "../src/media/viewer";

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

describe("phase E presentation embeds + rich files", () => {
  const SLIDES = "https://docs.google.com/presentation/d/1AbC_dEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit#slide=id.p";
  const CANVA = "https://www.canva.com/design/DAGabc123_-x/view?utm_content=DAGabc123_-x";
  test("slides/canva recognized as presentation, never header video", () => {
    expect(recognizeEmbed(SLIDES)).toMatchObject({ provider: "slides" });
    expect(recognizeEmbed(CANVA)).toMatchObject({ provider: "canva", providerId: "DAGabc123_-x" });
    expect(recognizeVideoEmbed(SLIDES)).toBeNull();
    expect(recognizeVideoEmbed(CANVA)).toBeNull();
    expect(recognizeVideoEmbed("https://vimeo.com/123456789")?.provider).toBe("vimeo");
    // Arbitrary hosts / wrong Google surface stay rejected.
    expect(recognizeEmbed("https://docs.google.com/document/d/1AbC_dEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit")).toBeNull();
    expect(recognizeEmbed("https://canva.com.evil.example/design/DAGabc123_-x/view")).toBeNull();
    expect(recognizeEmbed("https://www.canva.com/templates/")).toBeNull();
  });
  test("presentation renders direct lazy sandboxed iframe, no facade", () => {
    const html = renderMediaHtml({ _type: "media", _key: "s", kind: "embed",
      provider: "slides", providerId: "1AbC_dEfGhIjKlMnOpQrStUvWxYz0123456789abcd" });
    expect(html).toContain("<iframe"); expect(html).toContain('loading="lazy"');
    expect(html).toContain("sandbox="); expect(html).toContain("/embed?");
    expect(html).not.toContain("data-media-facade");
    const canva = renderMediaHtml({ _type: "media", _key: "c", kind: "embed",
      provider: "canva", providerId: "DAGabc123_-x" });
    expect(canva).toContain("canva.com/design/DAGabc123_-x/view?embed");
    expect(mediaPlain({ _type: "media", _key: "s", kind: "embed", provider: "slides",
      providerId: "1AbC_dEfGhIjKlMnOpQrStUvWxYz0123456789abcd" } as never))
      .toContain("docs.google.com/presentation/d/");
    expect(renderMediaEmailHtml({ _type: "media", _key: "s", kind: "embed",
      provider: "canva", providerId: "DAGabc123_-x" } as never, "https://x.test"))
      .toContain("Open presentation");
  });
  test("portable round-trip keeps slides/canva, old blocks still valid", () => {
    const v = validatePortableText([
      { _type: "media", _key: "s", kind: "embed", provider: "slides",
        providerId: "1AbC_dEfGhIjKlMnOpQrStUvWxYz0123456789abcd" },
      { _type: "media", _key: "c", kind: "embed", provider: "canva", providerId: "DAGabc123_-x" },
      { _type: "media", _key: "f", kind: "file",
        src: "/api/community/media/community/abc123.pptx", name: "Materi.pptx" },
    ], "lesson");
    expect(v.ok).toBe(true);
    const pt = legacyTextToPortable("materi\n" + SLIDES);
    expect(pt.some((b) => b._type === "media" && (b as never as { provider?: string }).provider === "slides")).toBe(true);
  });
  test("PDF inline + download card; PPTX download-only, no fake viewer", () => {
    const pdf = renderMediaHtml({ _type: "media", _key: "p", kind: "file",
      src: "/api/community/media/community/abc123.pdf", name: "Materi.pdf", size: 2048 });
    expect(pdf).toContain("<iframe"); expect(pdf).toContain("media__pdf");
    expect(pdf).toContain("download"); expect(pdf).toContain("Materi.pdf");
    const pptx = renderMediaHtml({ _type: "media", _key: "x", kind: "file",
      src: "/api/community/media/community/abc123.pptx", name: "Materi.pptx", size: 4096 });
    expect(pptx).not.toContain("<iframe"); expect(pptx).toContain("download");
    expect(pptx).toContain("Materi.pptx");
  });
});

describe("allplay provider (alternative-DRM embed)", () => {
  const ID = "280afa44e0f2";
  test("recognized as header video; lookalike hosts and watch slugs rejected", () => {
    expect(recognizeEmbed(`https://allplay.nulis.in/v/${ID}`))
      .toMatchObject({ provider: "allplay", providerId: ID });
    expect(recognizeVideoEmbed(`https://allplay.nulis.in/v/${ID}`)?.provider).toBe("allplay");
    expect(recognizeEmbed(`https://allplay.nulis.in.evil.example/v/${ID}`)).toBeNull();
    expect(recognizeEmbed("https://allplay.nulis.in/w/demo")).toBeNull();
    expect(recognizeEmbed("https://allplay.nulis.in/v/")).toBeNull();
  });
  test("direct lazy iframe, no SDQ facade; embed src is the Allplay player", () => {
    const block = { _type: "media", _key: "a", kind: "embed", provider: "allplay", providerId: ID } as const;
    const html = renderMediaHtml(block);
    expect(html).toContain('data-media-provider="allplay"');
    // Satu facade milik Allplay: iframe langsung lazy tanpa
    // autoplay, nol facade/play SDQ.
    expect(html).toContain("<iframe"); expect(html).not.toContain("data-media-facade");
    expect(html).not.toContain("media__play");
    expect(html).toContain(`src="https://allplay.nulis.in/v/${ID}"`);
    expect(html).not.toContain("autoplay=1");
    expect(html).toContain('loading="lazy"');
    expect(html).toContain("fullscreen");
    expect(html).toContain('referrerpolicy="strict-origin-when-cross-origin"');
    expect(embedSrc(block as never)).toBe(`https://allplay.nulis.in/v/${ID}`);
    expect(embedSrc(block as never, false)).toBe(`https://allplay.nulis.in/v/${ID}`);
    expect(embedSrc(block as never, true)).toBe(`https://allplay.nulis.in/v/${ID}?autoplay=1`);
    expect(embedPageUrl(block as never)).toBe(`https://allplay.nulis.in/v/${ID}`);
    expect(mediaPlain(block as never)).toContain("allplay.nulis.in/v/");
  });
});

describe("watermark nama sesudah play saja (Fase 1C)", () => {
  test("facade dan video belum play: sembunyi; iframe termuat: tampil", () => {
    expect(watermarkStartsVisible("A", "media__facade")).toBe(false);
    expect(watermarkStartsVisible("VIDEO", "media__video")).toBe(false);
    expect(watermarkStartsVisible("IFRAME", "media__frame")).toBe(true);
  });
  test("setWatermarkVisible menyembunyikan sebelum play, menampilkan sesudah", () => {
    const mark = { style: { display: "" } };
    const stage = { querySelector: (sel: string) => (sel === ".media__watermark" ? mark : null) };
    setWatermarkVisible(stage, false);
    expect(mark.style.display).toBe("none");
    setWatermarkVisible(stage, true);
    expect(mark.style.display).toBe("");
    // Stage tanpa watermark tidak melempar.
    setWatermarkVisible({ querySelector: () => null }, true);
    setWatermarkVisible(null, false);
  });
});

describe("provider contract satu tabel (Tahap 3)", () => {
  const ID = "280afa44e0f2";
  test("setiap provider menyatakan facade/watermark/fullscreen/loading/stop/thumbnail/surfaces", () => {
    for (const provider of EMBED_PROVIDER_IDS) {
      const c = EMBED_PROVIDER_CONTRACTS[provider];
      for (const key of ["facade", "watermark", "fullscreen", "loading",
        "stop", "thumbnail"] as const)
        expect(typeof c[key]).toBe("string");
      expect(c.surfaces.length).toBeGreaterThan(0);
      expect(c.label.length).toBeGreaterThan(0);
    }
    // Host tipis Allplay: semua milik provider, stop reload iframe.
    expect(EMBED_PROVIDER_CONTRACTS.allplay).toMatchObject({
      facade: "provider", watermark: "provider",
      fullscreen: "provider", loading: "provider",
      stop: "reload-iframe", thumbnail: "provider",
    });
    expect(providersForSurface("about")).toContain("allplay");
    expect(providersForSurface("about")).not.toContain("slides");
    expect(providersForSurface("lesson-header")).toContain("allplay");
    expect(providerAllowedOn("evil", "body")).toBe(false);
  });
  test("body embed Allplay lolos portable; provider asing ditolak", () => {
    const v = validatePortableText([
      { _type: "media", _key: "a", kind: "embed",
        provider: "allplay", providerId: ID, caption: "cap" },
    ], "lesson");
    expect(v.ok).toBe(true);
    const bad = validatePortableText([
      { _type: "media", _key: "x", kind: "embed",
        provider: "evil", providerId: ID },
    ], "lesson");
    expect(bad.ok).toBe(false);
    // Render body: figure+iframe lazy+caption, nol facade SDQ.
    const html = renderMediaHtml({ _type: "media", _key: "a", kind: "embed",
      provider: "allplay", providerId: ID, caption: "cap" });
    expect(html).toContain("<figcaption");
    expect(html).not.toContain("data-media-facade");
    expect(html).not.toContain("media__stage");
    expect(html).not.toContain("media__watermark");
    expect(html).not.toContain("media__fs");
  });
  test("About Allplay lolos rules; presentasi tetap ditolak", () => {
    expect(parseAboutMedia([
      { kind: "embed", provider: "allplay", providerId: ID },
      { kind: "embed", provider: "slides", providerId: ID },
    ])).toEqual([{ kind: "embed", provider: "allplay", providerId: ID }]);
    expect(aboutMediaItemSchema.safeParse(
      { kind: "embed", provider: "allplay", providerId: ID }).success).toBe(true);
    expect(aboutMediaItemSchema.safeParse(
      { kind: "embed", provider: "canva", providerId: ID }).success).toBe(false);
  });
  test("editor preview statis, facade tanpa thumbnail berlabel bukan blank hitam", () => {
    const editor = renderMediaHtml({ _type: "media", _key: "a", kind: "embed",
      provider: "allplay", providerId: ID }, { surface: "editor" });
    expect(editor).not.toContain("<iframe");
    expect(editor).toContain("media__embed-static");
    expect(editor).toContain("Allplay");
    const vimeo = renderMediaHtml({ _type: "media", _key: "v", kind: "embed",
      provider: "vimeo", providerId: "123456789" });
    expect(vimeo).toContain("media__facade-label");
    expect(vimeo).toContain("Vimeo");
    expect(vimeo).not.toContain("facade-blank");
  });
  test("grep gate: nol special-case allplay / whitelist salinan di surface", () => {
    const read = (f: string) =>
      readFileSync(new URL(`../../../${f}`, import.meta.url), "utf8");
    for (const f of [
      "plugins/community/src/media/viewer.ts",
      "plugins/community/src/portable.ts",
      "plugins/community/src/rules.ts",
      "plugins/community/src/wysiwyg.ts",
      "plugins/community/src/mcp/tools.ts",
      "src/styles/media.css",
    ]) {
      const text = read(f);
      expect(text).not.toContain('=== "allplay"');
      expect(text).not.toContain("STOP_KNOWN_PROVIDERS");
      expect(text).not.toContain("facade-blank");
      expect(text).not.toContain('"youtube","vimeo"');
      expect(text).not.toContain('"youtube", "vimeo"');
      expect(text).not.toContain("youtube|vimeo|loom");
    }
  });
});
