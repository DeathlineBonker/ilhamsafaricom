// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  buildMediaFacade, handleMediaVisibilityMutations, installMediaLifecycle,
  installMediaViewer, noteStoppedFrameVisibility, stopMediaIn,
} from "../src/media/viewer";
import { renderMediaHtml } from "../src/media/registry";
const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("media viewer R2 (old lightbox destroyed)", () => {
  const layout = read("src/layouts/CommunityLayout.astro");
  const css = read("src/styles/media.css");
  const viewer = read("plugins/community/src/media/viewer.ts");
  const viewerMarkup = read("src/components/community/MediaViewer.astro");
  test("layout has no lightbox; mounts MediaViewer once", () => {
    expect(layout.toLowerCase()).not.toContain("lightbox");
    expect(layout.match(/<MediaViewer \/>/g)).toHaveLength(1);
  });
  test("viewer is a top-layer dialog, fullscreen geometry reset", () => {
    // Acceptance 2026-12-24 changed the old decision (plain fixed
    // div): it rendered BEHIND the post modal's top layer. The
    // viewer is a real <dialog> through dialog.ts now.
    expect(viewerMarkup.includes('<dialog class="media-viewer cm-work"')).toBe(true);
    expect(css.includes("dialog.media-viewer{position:fixed;inset:0")).toBe(true);
    expect(css.includes("max-width:none;max-height:none;margin:0;border:0")).toBe(true);
    expect(css.includes("dialog.media-viewer::backdrop{background:#000}")).toBe(true);
    expect(css).not.toContain(".media-viewer[hidden]");
    expect(css).toContain("max-width:100%;max-height:100%");
    expect(css).toContain("env(safe-area-inset-top)");
    expect(css).toContain("width:48px;height:48px");
    expect(viewer.includes("openDialog(viewer")).toBe(true);
    expect(viewer.includes("closeDialog(viewer)")).toBe(true);
    expect(viewer).not.toContain("pushEscape");
    expect(viewer).not.toContain("lockScroll");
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
    expect(viewer).toContain("ArrowLeft");
    expect(viewer).toContain("pinchDist");
  });
  test("no second parser/uploader-era media hooks in src", () => {
    expect(read("plugins/community/src/wysiwyg.ts")).not.toContain("function youtubeId(");
    expect(read("plugins/community/src/richtext.ts")).not.toContain("<iframe");
    expect(read("src/styles/rich-body.css")).not.toContain("pt-youtube");
  });
});

// ── Lifecycle media (contract 2026-12-29 §4.1/§6 file 18):
// behaviour contract atas stopMediaIn + pemicunya, dengan fake
// DOM struktural (repo tidak punya jsdom/happy-dom). Fake hanya
// mengimplementasikan permukaan yang dipakai viewer.ts:
// querySelectorAll/closest/contains/dataset/pause/replaceWith.
type FakeListener = {
  type: string; capture: boolean;
  handler: (e: Record<string, unknown>) => void;
};
class FakeEl {
  tagName: string;
  className = "";
  dataset: Record<string, string | undefined> = {};
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  parentElement: FakeEl | null = null;
  ownerDocument: FakeDocument;
  src = "";
  paused = true;
  pauseCalls = 0;
  currentTime = 0;
  hidden = false;
  open = false;
  innerHTML = "";
  textContent = "";
  title = "";
  type = "";
  allow = "";
  referrerPolicy = "";
  isConnected = true;
  style: Record<string, string> = {};
  listeners: FakeListener[] = [];
  replacedBy: FakeEl | null = null;
  constructor(tag: string, doc: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
    if (name === "src") this.src = value;
    if (name === "class") this.className = value;
  }
  getAttribute(name: string): string | null {
    if (this.attrs.has(name)) return this.attrs.get(name)!;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      return this.dataset[camel] ?? null;
    }
    return null;
  }
  appendChild(child: FakeEl): FakeEl {
    if (child.parentElement)
      child.parentElement.children =
        child.parentElement.children.filter((c) => c !== child);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  replaceWith(node: FakeEl) {
    this.replacedBy = node;
    if (this.parentElement) {
      const i = this.parentElement.children.indexOf(this);
      this.parentElement.children.splice(i, 1, node);
      node.parentElement = this.parentElement;
    }
    this.parentElement = null;
  }
  pause() { this.pauseCalls++; this.paused = true; }
  remove() {
    if (this.parentElement)
      this.parentElement.children =
        this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  contains(node: unknown): boolean {
    for (let n = node as FakeEl | null; n; n = n.parentElement)
      if (n === this) return true;
    return false;
  }
  addEventListener(type: string, handler: FakeListener["handler"], options?: unknown) {
    this.listeners.push({
      type, handler,
      capture: options === true || !!(options as { capture?: boolean })?.capture,
    });
  }
  matches(selector: string): boolean { return matchSelector(this, selector); }
  closest(selector: string): FakeEl | null {
    for (let n: FakeEl | null = this; n; n = n.parentElement)
      if (matchSelector(n, selector)) return n;
    return null;
  }
  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    for (const part of selector.split(",")) {
      const p = part.trim();
      if (p.startsWith(":scope > ")) {
        const compound = p.slice(":scope > ".length).trim();
        for (const child of this.children)
          if (matchCompound(child, compound) && !out.includes(child)) out.push(child);
        continue;
      }
      const walk = (el: FakeEl) => {
        for (const child of el.children) {
          if (matchSelector(child, p) && !out.includes(child)) out.push(child);
          walk(child);
        }
      };
      walk(this);
    }
    return out;
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
function matchCompound(el: FakeEl, compound: string): boolean {
  let rest = compound.trim();
  const tag = rest.match(/^[a-zA-Z][\w-]*/);
  if (tag) {
    if (el.tagName !== tag[0].toUpperCase()) return false;
    rest = rest.slice(tag[0].length);
  }
  while (rest) {
    const cls = rest.match(/^\.([\w-]+)/);
    if (cls) {
      if (!el.className.split(/\s+/).includes(cls[1])) return false;
      rest = rest.slice(cls[0].length);
      continue;
    }
    const attr = rest.match(/^\[([\w-]+)(?:=(?:'([^']*)'|"([^"]*)"))?\]/);
    if (attr) {
      const value = el.getAttribute(attr[1]);
      const expected = attr[2] ?? attr[3];
      if (expected === undefined ? value === null : value !== expected) return false;
      rest = rest.slice(attr[0].length);
      continue;
    }
    return false;
  }
  return true;
}
function matchSelector(el: FakeEl, selector: string): boolean {
  return selector.split(",").some((part) => {
    const compounds = part.trim().split(/\s+/);
    if (!matchCompound(el, compounds[compounds.length - 1])) return false;
    let ancestor = el.parentElement;
    for (let i = compounds.length - 2; i >= 0; i--) {
      while (ancestor && !matchCompound(ancestor, compounds[i]))
        ancestor = ancestor.parentElement;
      if (!ancestor) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
}
class FakeDocument {
  documentElement: FakeEl;
  body: FakeEl;
  listeners: FakeListener[] = [];
  fullscreenElement: FakeEl | null = null;
  constructor() {
    this.documentElement = new FakeEl("html", this);
    this.body = new FakeEl("body", this);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): FakeEl { return new FakeEl(tag, this); }
  addEventListener(type: string, handler: FakeListener["handler"], options?: unknown) {
    this.listeners.push({
      type, handler,
      capture: options === true || !!(options as { capture?: boolean })?.capture,
    });
  }
  querySelectorAll(selector: string): FakeEl[] {
    return this.documentElement.querySelectorAll(selector);
  }
  querySelector(selector: string): FakeEl | null {
    return this.documentElement.querySelector(selector);
  }
  dispatch(type: string, target: unknown): Record<string, unknown> {
    const event: Record<string, unknown> = {
      type, target, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    for (const l of this.listeners.filter((x) => x.type === type)) l.handler(event);
    return event;
  }
  exitFullscreen(): Promise<void> { return Promise.resolve(); }
}
const asDoc = (d: FakeDocument) => d as unknown as Document;
const asEl = (e: FakeEl) => e as unknown as HTMLElement;
function makeEl(
  doc: FakeDocument, tag: string, className = "",
  dataset: Record<string, string> = {},
): FakeEl {
  const el = doc.createElement(tag);
  el.className = className;
  Object.assign(el.dataset, dataset);
  return el;
}
function embedFigure(
  doc: FakeDocument, provider: string, providerId: string, playing = true,
): { figure: FakeEl; frame: FakeEl | null } {
  const figure = makeEl(doc, "figure", "media media--embed",
    { mediaKind: "embed", mediaProvider: provider, mediaProviderId: providerId });
  let frame: FakeEl | null = null;
  if (playing) {
    frame = makeEl(doc, "iframe", "media__frame");
    frame.setAttribute("src", `https://player.example/${provider}/${providerId}?autoplay=1`);
    figure.appendChild(frame);
  }
  return { figure, frame };
}
function nativeFigure(doc: FakeDocument, kind: "video" | "audio") {
  const figure = makeEl(doc, "figure", `media media--${kind}`, { mediaKind: kind });
  const player = makeEl(doc, kind, `media__${kind}`);
  player.setAttribute("src", `/api/community/media/community/clip.${kind === "video" ? "mp4" : "mp3"}`);
  player.paused = false;
  player.currentTime = 42;
  figure.appendChild(player);
  return { figure, player };
}
function presentationFigure(doc: FakeDocument) {
  const { figure, frame } = embedFigure(doc, "slides", "slides-id-1234567890");
  figure.className = "media media--embed media--presentation";
  frame!.setAttribute("src",
    "https://docs.google.com/presentation/d/slides-id-1234567890/embed?start=false");
  return { figure, frame: frame! };
}
function pdfFigure(doc: FakeDocument) {
  const figure = makeEl(doc, "figure", "media media--file media--pdf", { mediaKind: "file" });
  const frame = makeEl(doc, "iframe", "media__frame media__pdf");
  frame.setAttribute("src", "/api/community/media/community/materi.pdf");
  figure.appendChild(frame);
  return { figure, frame };
}

describe("media lifecycle: stopMediaIn (contract 2026-12-29 §4.1)", () => {
  test("close container: embed unload+facade kembali, native pause posisi utuh, presentasi/PDF unload di tempat", () => {
    const doc = new FakeDocument();
    const dialog = makeEl(doc, "dialog");
    const yt = embedFigure(doc, "youtube", "dQw4w9WgXcQ");
    const video = nativeFigure(doc, "video");
    const audio = nativeFigure(doc, "audio");
    const slides = presentationFigure(doc);
    const pdf = pdfFigure(doc);
    for (const f of [yt.figure, video.figure, audio.figure, slides.figure, pdf.figure])
      dialog.appendChild(f);
    doc.body.appendChild(dialog);

    stopMediaIn(asEl(dialog));

    // Embed video: iframe dibongkar, facade thumbnail kembali.
    expect(yt.frame!.src).toBe("about:blank");
    expect(yt.frame!.parentElement).toBeNull();
    const facade = yt.figure.querySelector("[data-media-facade]")!;
    expect(facade.tagName).toBe("A");
    expect(facade.className).toBe("media__facade");
    expect(facade.getAttribute("href")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(facade.getAttribute("target")).toBe("_blank");
    expect(facade.getAttribute("rel")).toBe("noopener noreferrer");
    expect(facade.getAttribute("aria-label")).toBe("Play video");
    const thumb = facade.children[0];
    expect(thumb.tagName).toBe("IMG");
    expect(thumb.getAttribute("src")).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
    expect(thumb.getAttribute("alt")).toBe("");
    expect(thumb.getAttribute("loading")).toBe("lazy");
    expect(facade.children[1].className).toBe("media__play");
    expect(facade.children[1].getAttribute("aria-hidden")).toBe("true");
    expect(facade.children[1].innerHTML).toContain("M8 5v14l11-7z");
    // Native: pause saja, posisi + src tidak disentuh.
    for (const p of [video.player, audio.player]) {
      expect(p.pauseCalls).toBe(1);
      expect(p.paused).toBe(true);
      expect(p.currentTime).toBe(42);
      expect(p.src).toContain("/api/community/media/community/clip.");
    }
    // Presentasi/PDF: elemen tetap, src disimpan untuk reload.
    expect(slides.frame.parentElement).toBe(slides.figure);
    expect(slides.frame.src).toBe("about:blank");
    expect(slides.frame.dataset.mediaStoppedSrc).toContain("docs.google.com/presentation");
    expect(pdf.frame.parentElement).toBe(pdf.figure);
    expect(pdf.frame.src).toBe("about:blank");
    expect(pdf.frame.dataset.mediaStoppedSrc).toBe("/api/community/media/community/materi.pdf");
  });

  test("facade yang dikembalikan sama dengan facade registry renderMediaHtml", () => {
    const doc = new FakeDocument();
    const html = renderMediaHtml({
      _type: "media", _key: "", kind: "embed",
      provider: "youtube", providerId: "dQw4w9WgXcQ",
    });
    const registryHref = html.match(/href="([^"]+)"/)![1];
    const registryThumb = html.match(/<img src="([^"]+)"/)![1];
    const yt = embedFigure(doc, "youtube", "dQw4w9WgXcQ");
    stopMediaIn(asEl(yt.figure));
    const facade = yt.figure.querySelector("[data-media-facade]")!;
    expect(facade.getAttribute("href")).toBe(registryHref);
    expect(facade.children[0].getAttribute("src")).toBe(registryThumb);
    // Provider tanpa thumbnail (Vimeo/Loom): label provider sama
    // seperti registry, bukan facade-blank hitam.
    const vimeo = embedFigure(doc, "vimeo", "123456789");
    stopMediaIn(asEl(vimeo.figure));
    const vFacade = vimeo.figure.querySelector("[data-media-facade]")!;
    expect(vFacade.getAttribute("href")).toBe("https://vimeo.com/123456789");
    expect(vFacade.children[0].className).toBe("media__facade-label");
    expect(vFacade.children[0].textContent).toBe("Vimeo");
    expect(renderMediaHtml({
      _type: "media", _key: "", kind: "embed",
      provider: "vimeo", providerId: "123456789",
    })).toContain("media__facade-label");
  });

  test("stage watermark tetap membungkus facade hasil restore; poster khusus dipakai lagi", () => {
    const doc = new FakeDocument();
    const yt = embedFigure(doc, "youtube", "dQw4w9WgXcQ");
    yt.figure.dataset.mediaThumb = "https://example.com/poster.jpg";
    const stage = makeEl(doc, "div", "media__stage");
    yt.figure.children = [];
    stage.appendChild(yt.frame!);
    const mark = makeEl(doc, "span", "media__watermark");
    const fs = makeEl(doc, "button", "media__fs");
    stage.appendChild(mark);
    stage.appendChild(fs);
    yt.figure.appendChild(stage);

    stopMediaIn(asEl(yt.figure));

    const facade = stage.querySelector("[data-media-facade]")!;
    expect(facade.parentElement).toBe(stage);
    expect(facade.children[0].getAttribute("src")).toBe("https://example.com/poster.jpg");
    expect(stage.children).toContain(mark);
    expect(stage.children).toContain(fs);
  });

  test("idempoten + reload presentasi hanya sesudah pernah sembunyi", () => {
    const doc = new FakeDocument();
    const yt = embedFigure(doc, "youtube", "dQw4w9WgXcQ");
    const slides = presentationFigure(doc);
    const root = makeEl(doc, "div");
    root.appendChild(yt.figure);
    root.appendChild(slides.figure);

    stopMediaIn(asEl(root));
    stopMediaIn(asEl(root));
    expect(yt.figure.querySelectorAll("[data-media-facade]")).toHaveLength(1);
    expect(slides.frame.dataset.mediaStoppedSrc).toContain("docs.google.com");

    // Masih terlihat saat di-stop (slide sedang bergeser keluar /
    // tab sesaat sebelum hidden): tidak boleh langsung reload.
    expect(noteStoppedFrameVisibility(slides.frame, true)).toBe(false);
    expect(slides.frame.src).toBe("about:blank");
    // Sembunyi lalu tampil lagi: reload lazy seperti semula.
    expect(noteStoppedFrameVisibility(slides.frame, false)).toBe(false);
    expect(noteStoppedFrameVisibility(slides.frame, true)).toBe(true);
    expect(slides.frame.src).toContain("docs.google.com/presentation");
    expect(slides.frame.dataset.mediaStoppedSrc).toBeUndefined();
    expect(noteStoppedFrameVisibility(slides.frame, true)).toBe(false);
  });

  test("soundingOnly + except: yang mulai main dan presentasi/PDF terlihat tidak disentuh", () => {
    const doc = new FakeDocument();
    const playing = nativeFigure(doc, "video");
    const otherNative = nativeFigure(doc, "audio");
    const otherEmbed = embedFigure(doc, "loom", "loomid1234567890ab");
    const slides = presentationFigure(doc);
    const pdf = pdfFigure(doc);
    const root = makeEl(doc, "div");
    for (const f of [playing.figure, otherNative.figure, otherEmbed.figure,
      slides.figure, pdf.figure]) root.appendChild(f);

    stopMediaIn(asEl(root), { except: playing.player, soundingOnly: true });

    expect(playing.player.pauseCalls).toBe(0);
    expect(otherNative.player.pauseCalls).toBe(1);
    expect(otherEmbed.figure.querySelector("[data-media-facade]")).not.toBeNull();
    expect(slides.frame.src).toContain("docs.google.com");
    expect(pdf.frame.src).toContain("materi.pdf");
  });

  test("root boleh elemen media itu sendiri", () => {
    const doc = new FakeDocument();
    const video = nativeFigure(doc, "video");
    stopMediaIn(asEl(video.player));
    expect(video.player.pauseCalls).toBe(1);
    const yt = embedFigure(doc, "youtube", "dQw4w9WgXcQ");
    stopMediaIn(asEl(yt.frame!));
    expect(yt.figure.querySelector("[data-media-facade]")).not.toBeNull();
  });
});

describe("media lifecycle: pemicu (dialog/hide/navigasi/play-lain)", () => {
  test("hidden/details tutup menghentikan isi; tampil lagi reload presentasi; dialog open reload, dialog close tidak", () => {
    const doc = new FakeDocument();
    // <details> ditutup berisi embed + native.
    const details = makeEl(doc, "details");
    details.open = false;
    const yt = embedFigure(doc, "youtube", "dQw4w9WgXcQ");
    const video = nativeFigure(doc, "video");
    details.appendChild(yt.figure);
    details.appendChild(video.figure);
    handleMediaVisibilityMutations([{ target: details, attributeName: "open" }]);
    expect(yt.figure.querySelector("[data-media-facade]")).not.toBeNull();
    expect(video.player.pauseCalls).toBe(1);
    // Container di-hide (tab keep-alive Manage / form edit).
    const panel = makeEl(doc, "div");
    panel.hidden = true;
    const audio = nativeFigure(doc, "audio");
    const slides = presentationFigure(doc);
    panel.appendChild(audio.figure);
    panel.appendChild(slides.figure);
    handleMediaVisibilityMutations([{ target: panel, attributeName: "hidden" }]);
    expect(audio.player.pauseCalls).toBe(1);
    expect(slides.frame.src).toBe("about:blank");
    // Di-unhide: presentasi reload; facade video tetap menunggu klik.
    panel.hidden = false;
    handleMediaVisibilityMutations([{ target: panel, attributeName: "hidden" }]);
    expect(slides.frame.src).toContain("docs.google.com");
    // Dialog: record open saat tutup tidak menghidupkan frame yang
    // baru di-stop event close; record open saat dibuka reload —
    // dan unhide container luar tidak reload frame di dialog tutup.
    const wrap = makeEl(doc, "div");
    const dialog = makeEl(doc, "dialog");
    dialog.open = false;
    const pdf = pdfFigure(doc);
    dialog.appendChild(pdf.figure);
    wrap.appendChild(dialog);
    stopMediaIn(asEl(dialog));
    expect(pdf.frame.src).toBe("about:blank");
    handleMediaVisibilityMutations([{ target: wrap, attributeName: "hidden" }]);
    expect(pdf.frame.src).toBe("about:blank");
    handleMediaVisibilityMutations([{ target: dialog, attributeName: "open" }]);
    expect(pdf.frame.src).toBe("about:blank");
    dialog.open = true;
    handleMediaVisibilityMutations([{ target: dialog, attributeName: "open" }]);
    expect(pdf.frame.src).toContain("materi.pdf");
  });

  test("install idempoten; close capture menangkap semua cara dialog tutup; play capture + before-swap", () => {
    const doc = new FakeDocument();
    installMediaLifecycle(asDoc(doc));
    installMediaLifecycle(asDoc(doc));
    for (const type of ["close", "play", "click", "astro:before-swap"])
      expect(doc.listeners.filter((l) => l.type === type)).toHaveLength(1);
    // close + play tidak bubble: wajib capture dari document,
    // inilah yang menangkap form method="dialog" dan
    // dlg.close() bypass, bukan cuma closeDialog dialog.ts.
    expect(doc.listeners.find((l) => l.type === "close")!.capture).toBe(true);
    expect(doc.listeners.find((l) => l.type === "play")!.capture).toBe(true);

    // Dialog tutup: media di dalamnya berhenti, di luar tidak.
    const dialog = makeEl(doc, "dialog");
    const inside = embedFigure(doc, "youtube", "dQw4w9WgXcQ");
    const insideNative = nativeFigure(doc, "video");
    dialog.appendChild(inside.figure);
    dialog.appendChild(insideNative.figure);
    const outside = nativeFigure(doc, "audio");
    doc.body.appendChild(dialog);
    doc.body.appendChild(outside.figure);
    doc.dispatch("close", dialog);
    expect(inside.figure.querySelector("[data-media-facade]")).not.toBeNull();
    expect(insideNative.player.pauseCalls).toBe(1);
    expect(outside.player.pauseCalls).toBe(0);

    // Native play: media lain berhenti, yang main tidak.
    const first = nativeFigure(doc, "video");
    const second = nativeFigure(doc, "video");
    const embed = embedFigure(doc, "vimeo", "123456789");
    doc.body.appendChild(first.figure);
    doc.body.appendChild(second.figure);
    doc.body.appendChild(embed.figure);
    doc.dispatch("play", first.player);
    expect(first.player.pauseCalls).toBe(0);
    expect(second.player.pauseCalls).toBe(1);
    expect(embed.figure.querySelector("[data-media-facade]")).not.toBeNull();

    // Navigasi router: semua media halaman lama berhenti.
    const last = embedFigure(doc, "youtube", "dQw4w9WgXcQ");
    const lastNative = nativeFigure(doc, "audio");
    doc.body.appendChild(last.figure);
    doc.body.appendChild(lastNative.figure);
    doc.dispatch("astro:before-swap", doc);
    expect(last.figure.querySelector("[data-media-facade]")).not.toBeNull();
    expect(lastNative.player.pauseCalls).toBe(1);
  });

  test("klik facade: media lain berhenti dulu, iframe autoplay inline, round-trip poster", () => {
    const doc = new FakeDocument();
    const yt = embedFigure(doc, "youtube", "dQw4w9WgXcQ", false);
    const facade = buildMediaFacade(
      asDoc(doc), "youtube", "dQw4w9WgXcQ", "https://example.com/poster.jpg",
    ) as unknown as FakeEl;
    yt.figure.appendChild(facade);
    const other = embedFigure(doc, "vimeo", "123456789");
    const native = nativeFigure(doc, "video");
    doc.body.appendChild(yt.figure);
    doc.body.appendChild(other.figure);
    doc.body.appendChild(native.figure);
    installMediaLifecycle(asDoc(doc));

    const event = doc.dispatch("click", facade.children[1]);
    expect(event.defaultPrevented).toBe(true);
    expect(other.figure.querySelector("[data-media-facade]")).not.toBeNull();
    expect(native.player.pauseCalls).toBe(1);
    const frame = yt.figure.querySelector("iframe.media__frame")!;
    expect(frame.src).toContain("youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(frame.src).toContain("autoplay=1");
    expect(frame.parentElement!.className).toBe("media__stage");
    expect(yt.figure.dataset.mediaThumb).toBe("https://example.com/poster.jpg");

    stopMediaIn(asEl(yt.figure));
    const restored = yt.figure.querySelector("[data-media-facade]")!;
    expect(restored.children[0].getAttribute("src")).toBe("https://example.com/poster.jpg");
  });

  test("installMediaViewer tanpa image viewer tetap memasang lifecycle + facade hidup", () => {
    const doc = new FakeDocument();
    const yt = embedFigure(doc, "youtube", "dQw4w9WgXcQ", false);
    const facade = buildMediaFacade(
      asDoc(doc), "youtube", "dQw4w9WgXcQ",
    ) as unknown as FakeEl;
    yt.figure.appendChild(facade);
    const native = nativeFigure(doc, "audio");
    doc.body.appendChild(yt.figure);
    doc.body.appendChild(native.figure);

    // Tidak ada [data-media-viewer] di dokumen ini: early-return
    // viewer gambar tidak boleh membatalkan lifecycle.
    installMediaViewer(asDoc(doc));
    expect(doc.listeners.some((l) => l.type === "close" && l.capture)).toBe(true);
    doc.dispatch("click", facade);
    expect(yt.figure.querySelector("iframe.media__frame")).not.toBeNull();
    expect(native.player.pauseCalls).toBe(1);
  });
});

describe("classroom bersih Allplay (contract 2026-12-30)", () => {
  test("iframe langsung allplay: nol stage/watermark/fs/facade/spinner SDQ", () => {
    const doc = new FakeDocument();
    const ap = embedFigure(doc, "allplay", "280afa44e0f2");
    ap.frame!.setAttribute("src", "https://allplay.nulis.in/v/280afa44e0f2");
    doc.body.appendChild(ap.figure);
    // Enhance awal (installMediaViewer) tidak memasang stage:
    // fullscreen + watermark pill milik player Allplay sendiri.
    installMediaViewer(asDoc(doc));
    expect(ap.figure.querySelector("iframe.media__frame")).toBe(ap.frame);
    expect(ap.figure.querySelector("[data-media-facade]")).toBeNull();
    expect(ap.figure.querySelector(".media__stage")).toBeNull();
    expect(ap.figure.querySelector(".media__watermark")).toBeNull();
    expect(ap.figure.querySelector(".media__fs")).toBeNull();
    expect(ap.figure.querySelector(".media__loading")).toBeNull();
  });

  test("stopMediaIn allplay: src iframe ter-reset ke facade Allplay, nol facade SDQ", () => {
    const doc = new FakeDocument();
    const ap = embedFigure(doc, "allplay", "280afa44e0f2");
    // Sedang main di dalam iframe Allplay.
    ap.frame!.setAttribute("src", "https://allplay.nulis.in/v/280afa44e0f2?autoplay=1");
    doc.body.appendChild(ap.figure);

    stopMediaIn(asEl(ap.figure));
    // Iframe tetap, src kembali tanpa autoplay (facade Allplay),
    // facade/stage/watermark/spinner SDQ tidak dibangkitkan.
    expect(ap.figure.querySelector("iframe.media__frame")).toBe(ap.frame);
    expect(ap.frame!.src).toBe("https://allplay.nulis.in/v/280afa44e0f2");
    expect(ap.figure.querySelector("[data-media-facade]")).toBeNull();
    expect(ap.figure.querySelector(".media__stage")).toBeNull();
    expect(ap.figure.querySelector(".media__watermark")).toBeNull();
    expect(ap.figure.querySelector(".media__loading")).toBeNull();
    // Idempoten hasil akhir: stop kedua tetap facade yang sama,
    // iframe yang sama, nol facade SDQ.
    stopMediaIn(asEl(ap.figure));
    expect(ap.frame!.src).toBe("https://allplay.nulis.in/v/280afa44e0f2");
    expect(ap.figure.querySelector("iframe.media__frame")).toBe(ap.frame);
  });

  test("stopMediaIn allplay src facade nyata: tetap reload, suara mati saat container tutup", () => {
    const doc = new FakeDocument();
    const ap = embedFigure(doc, "allplay", "280afa44e0f2");
    // Keadaan nyata sesudah penonton klik facade di dalam iframe:
    // video main di dalam, src parent tidak berubah dari facade
    // tanpa autoplay, nol postMessage ke parent.
    ap.frame!.setAttribute("src", "https://allplay.nulis.in/v/280afa44e0f2");
    doc.body.appendChild(ap.figure);
    const assignments: string[] = [];
    let current = ap.frame!.src;
    Object.defineProperty(ap.frame!, "src", {
      get: () => current,
      set: (value: string) => { assignments.push(value); current = value; },
    });

    stopMediaIn(asEl(ap.figure));
    // Reload selalu: dokumen lama dibongkar ke about:blank lalu
    // facade Allplay dimuat lagi, walau src awal sudah facade.
    expect(assignments).toEqual([
      "about:blank",
      "https://allplay.nulis.in/v/280afa44e0f2",
    ]);
    expect(ap.frame!.src).toBe("https://allplay.nulis.in/v/280afa44e0f2");
    expect(ap.figure.querySelector("[data-media-facade]")).toBeNull();
  });

  test("provider youtube tetap watermark + fs stage, tanpa fullscreen iframe, tanpa spinner", () => {
    const doc = new FakeDocument();
    const yt = embedFigure(doc, "youtube", "dQw4w9WgXcQ", false);
    const facade = buildMediaFacade(
      asDoc(doc), "youtube", "dQw4w9WgXcQ",
    ) as unknown as FakeEl;
    yt.figure.appendChild(facade);
    doc.body.appendChild(yt.figure);
    installMediaLifecycle(asDoc(doc));
    doc.dispatch("click", facade);
    const frame = yt.figure.querySelector("iframe.media__frame")!;
    expect(frame.parentElement!.className).toBe("media__stage");
    expect(yt.figure.querySelector(".media__watermark")).not.toBeNull();
    expect(yt.figure.querySelector(".media__fs")).not.toBeNull();
    expect(frame.allow).not.toContain("fullscreen");
    expect(yt.figure.querySelector(".media__loading")).toBeNull();
    // Spinner SDQ sudah mati (satu facade milik Allplay);
    // nol .media__loading di semua provider.
  });
});
