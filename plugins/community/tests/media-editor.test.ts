// Media R4: editor/classroom/cover one path. Behavior first
// (slash/validate/registry/paste), source guards only for the
// deletions the contract promises (facade, manual cover URL,
// narrow slash) so the old systems cannot quietly return.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { filterSlashCommands, validateInsertUrl } from "../src/wysiwyg";
import { cleanPastedHtml } from "../src/editor-paste";
import { recognizeEmbed, renderMediaHtml, uploadAccept } from "../src/media/registry";
import { tiptapJsonToPortable, portableToTiptapJson } from "../src/portable";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const OWN = "/api/community/media/community/abc123.png";
const OWN_PDF = "/api/community/media/community/abc123.pdf";

describe("R4 slash Media/Video one door", () => {
  test("member slash has media+video, narrow image/youtube gone", () => {
    const ids = filterSlashCommands("", false).map((c) => c.id);
    expect(ids).not.toContain("image"); expect(ids).not.toContain("youtube");
  });
  test("Indonesian + provider keywords find the commands", () => {
    expect(filterSlashCommands("gambar", false)[0]?.id).toBe("media");
    expect(filterSlashCommands("lampiran", false)[0]?.id).toBe("media");
    expect(filterSlashCommands("vimeo", false)[0]?.id).toBe("video");
    expect(filterSlashCommands("loom", false)[0]?.id).toBe("video");
    expect(filterSlashCommands("slides", false)[0]?.id).toBe("video");
    expect(filterSlashCommands("allplay", false)[0]?.id).toBe("video");
    expect(filterSlashCommands("presentasi", false)[0]?.id).toBe("media");
  });
  test("accept comes from registry per role: member no video file, staff all kinds", () => {
    const member = uploadAccept(["image", "audio", "file"], false);
    expect(member).toContain("image/png"); expect(member).toContain("audio/mpeg");
    expect(member).toContain("application/pdf"); expect(member).not.toContain("video/");
    expect(member).not.toContain("image/svg+xml");
    // Office/ZIP are staff lesson material, never member uploads.
    expect(member).not.toContain("presentationml"); expect(member).not.toContain("application/zip");
    const staff = uploadAccept(["image", "video", "audio", "file"], true);
    expect(staff).toContain("video/mp4"); expect(staff).not.toContain("image/svg+xml");
    expect(staff).toContain("presentationml.presentation");
    expect(staff).toContain("application/zip");
  });
});

describe("R4 insert validation reads registry, hotlink dead", () => {
  test("video accepts youtube/vimeo/loom, rejects others humanly", () => {
    expect(validateInsertUrl("video", "https://vimeo.com/123456789").ok).toBe(true);
    expect(validateInsertUrl("video", "https://www.loom.com/share/abcdef0123456789").ok).toBe(true);
    expect(validateInsertUrl("video", "https://youtube.com/shorts/dQw4w9WgXcQ").ok).toBe(true);
    // Presentation providers enter through the same embed door.
    expect(validateInsertUrl("video",
      "https://docs.google.com/presentation/d/1AbC_dEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit").ok).toBe(true);
    expect(validateInsertUrl("video",
      "https://www.canva.com/design/DAGabc123_-x/view").ok).toBe(true);
    expect(validateInsertUrl("video",
      "https://allplay.nulis.in/v/280afa44e0f2").ok).toBe(true);
    const bad = validateInsertUrl("video", "https://example.com/movie.mp4");
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error).toContain("Allplay");
      expect(bad.error).toContain("Google Slides");
      expect(bad.error).toContain("Canva");
    }
  });
  test("media accepts own upload only, external hotlink rejected", () => {
    expect(validateInsertUrl("media", OWN).ok).toBe(true);
    expect(validateInsertUrl("media", OWN_PDF).ok).toBe(true);
    const hot = validateInsertUrl("media", "https://example.com/cat.png");
    expect(hot.ok).toBe(false);
    if (!hot.ok) expect(hot.error).toContain("upload the file instead");
  });
  test("recognizeEmbed covers shorts vertical + vimeo + loom", () => {
    expect(recognizeEmbed("https://youtube.com/shorts/dQw4w9WgXcQ")?.vertical).toBe(true);
    expect(recognizeEmbed("https://vimeo.com/123456789")?.provider).toBe("vimeo");
    expect(recognizeEmbed("https://evil.example/embed/dQw4w9WgXcQ")).toBeNull();
  });
});

describe("Fase 2 container vertikal", () => {
  test("Allplay 9/16 render media--vertical, horizontal tidak", () => {
    const v = renderMediaHtml({ _type: "media", _key: "", kind: "embed",
      provider: "allplay", providerId: "2edcc05e9530", width: 9, height: 16 });
    expect(v).toContain("media--vertical");
    expect(v).toContain("aspect-ratio:9/16");
    const h = renderMediaHtml({ _type: "media", _key: "", kind: "embed",
      provider: "allplay", providerId: "280afa44e0f2" });
    expect(h).not.toContain("media--vertical");
  });
});

describe("R4 paste: own media survives, external removed", () => {
  test("own image kept, hotlink removed and counted", () => {
    const kept = cleanPastedHtml(`<p>x</p><img src="${OWN}" alt="a">`);
    expect(kept.html).toContain(OWN); expect(kept.removedImages).toBe(0);
    const hot = cleanPastedHtml(`<p>x</p><img src="https://example.com/cat.png">`);
    expect(hot.html).not.toContain("example.com"); expect(hot.removedImages).toBe(1);
  });
});

describe("R4 media node = publish markup, round-trips", () => {
  test("registry markup is what the editor node renders", () => {
    const wys = src("plugins/community/src/wysiwyg.ts");
    expect(wys).toContain('renderMediaHtml(block, { surface: "editor" })');
    expect(wys).toContain('name: "media"');
  });
  test("media tiptap node converts to media block per kind", () => {
    const pt = tiptapJsonToPortable({ type: "doc", content: [
      { type: "media", attrs: { kind: "file", src: OWN_PDF } },
      { type: "media", attrs: { kind: "embed", src: "https://vimeo.com/123456789" } },
      { type: "media", attrs: { kind: "embed",
        src: "https://docs.google.com/presentation/d/1AbC_dEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit" } },
      { type: "media", attrs: { kind: "file", src: "/api/community/media/community/abc123.pptx" } },
    ] });
    expect(pt[0]).toMatchObject({ _type: "media", kind: "file", src: OWN_PDF });
    expect(pt[1]).toMatchObject({ _type: "media", kind: "embed", provider: "vimeo" });
    expect(pt[2]).toMatchObject({ _type: "media", kind: "embed", provider: "slides" });
    expect(pt[3]).toMatchObject({ _type: "media", kind: "file",
      src: "/api/community/media/community/abc123.pptx" });
  });
  test("published audio/file/embed blocks come back as media nodes", () => {
    const doc = portableToTiptapJson([
      { _type: "media", _key: "a", kind: "audio", src: "/api/community/media/community/abc123.mp3" },
      { _type: "media", _key: "b", kind: "embed", provider: "loom", providerId: "abcdef0123456789" },
    ] as never);
    expect(doc.content?.map((n) => n.type)).toEqual(["media", "media"]);
  });
  test("file block renders download card with name+size; PDF also inline", () => {
    const html = renderMediaHtml({ _type: "media", _key: "a", kind: "file", src: OWN_PDF, name: "Materi.pdf", size: 2048 });
    expect(html).toContain("Materi.pdf"); expect(html).toContain("download");
    expect(html).toContain("<iframe");
  });
  test("header video stays video-only in Manage, MCP and course page", () => {
    // Behavior (parseEmbedInput) is proven in media-registry;
    // this guard only locks the header callers to that door.
    for (const f of ["plugins/community/src/admin/ClassroomTab.tsx",
      "plugins/community/src/mcp/guard.ts",
      "src/pages/community/[slug]/classroom/[course].astro"])
      expect(src(f)).not.toContain("recognizeEmbed(");
  });
});

describe("R4 deletions cannot return", () => {
  test("narrow slash + hotlink panel dead in editor", () => {
    const wys = src("plugins/community/src/wysiwyg.ts");
    expect(wys).not.toContain("openImagePanel");
    expect(wys).not.toContain("openYoutubePanel");
    expect(wys).not.toContain('id: "image"');
    expect(wys).not.toContain('id: "youtube"');
    expect(wys).toContain('if (id === "media") file.click()');
  });
  test("composer has no Attach/Video duplicate buttons; slash door remains, comment Attach stays", () => {
    const feed = src("src/pages/community/[slug]/index.astro");
    // One insert door: "/" in the editor. The composer footer
    // Attach/Video buttons (and their hidden file input) called
    // the same slash commands and stay deleted.
    expect(/composer-(attach|video|file|image)/.test(feed)).toBe(false);
    const ids = filterSlashCommands("", false).map((c) => c.id);
    expect(ids).toContain("media"); expect(ids).toContain("video");
    const thread = src("src/components/community/CommentThread.astro");
    expect(thread).toContain("data-comment-attach");
    expect(thread).toContain('command("media")');
  });
  test("classroom facade + videoEmbedUrl dead, registry renders lesson video", () => {
    const course = src("src/pages/community/[slug]/classroom/[course].astro");
    expect(course).not.toContain("lesson-video");
    expect(course).not.toContain("videoEmbedUrl");
    expect(course).toContain("renderMediaHtml");
    expect(src("plugins/community/src/rules.ts")).not.toContain("videoEmbedUrl");
  });
  test("cover one picker: no manual URL inputs, accept from registry", () => {
    const picker = src("plugins/community/src/admin/MediaPicker.tsx");
    expect(picker).toContain("uploadAccept");
    expect(picker).not.toContain("https://… or upload");
    expect(picker).not.toContain('accept="image/png');
    const events = src("plugins/community/src/admin/EventsTab.tsx");
    expect(events).toContain("MediaPicker");
    expect(events).not.toContain('placeholder="https://… (optional)"');
    const cal = src("src/pages/community/[slug]/calendar.astro");
    expect(cal).not.toContain("Cover image URL");
    expect(cal).toContain("uploadImage");
  });
  test("lesson editor uploads all staff kinds via the one core", () => {
    // Kontrak G: upload lives in wysiwyg.ts; rich (admin/lesson)
    // profile accepts every staff kind, member does not get video.
    const wys = src("plugins/community/src/wysiwyg.ts");
    expect(wys).toContain('uploadAccept(richProfile ? ["image", "video", "audio", "file"]');
    expect(wys).toContain("recognizeEmbed");
    const lesson = src("plugins/community/src/LessonEditor.tsx");
    expect(lesson).not.toContain("uploadImages");
  });
  test("locked lesson preview strips media attachments everywhere", () => {
    // Fase 3: strip lives in the ONE teaser owner; both surfaces
    // consume it (behavior proven in classroom.test.ts).
    expect(src("plugins/community/src/classroom.ts"))
      .toContain('b._type !== "media"');
    expect(src("plugins/community/src/mcp/member-read.ts"))
      .toContain("lockedLessonPreview(");
    expect(src("src/pages/community/[slug]/classroom/[course].astro"))
      .toContain("lockedLessonPreview(");
  });
  test("MCP media validation via registry", () => {
    const guard = src("plugins/community/src/mcp/guard.ts");
    const tools = src("plugins/community/src/mcp/tools.ts");
    expect(guard + tools).toContain("parseEmbedInput");
    expect(guard + tools).toContain("MEDIA_PATH_RE");
  });
});
