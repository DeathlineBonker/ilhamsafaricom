// Media viewer client (R2): ONE handler reading data-media-* markup.
// Images open the viewer (zoom/pan/swipe gallery); video/embed play
// INLINE everywhere with player controls — no forced fullscreen/landscape.
import { embedCategory, embedSrc } from "./registry";
import type { EmbedProvider } from "./model";
import { pushEscape } from "../escape-stack";
import { lockScroll, unlockScroll } from "../dialog";

// Watermark penonton (kontrak media 2026-12-22, keputusan Henry):
// nama member sebagai lapisan samar di atas player video — embed
// maupun file R2 — berpindah posisi berkala antar sudut dan tengah,
// fullscreen wadah kita supaya lapisan ikut tampil, tanpa tombol
// unduh. Bukan DRM: file asli bersih dan rekam layar tetap bisa;
// fungsinya jejak bocoran ke penontonnya. Markup tidak membawa
// penanda gated (konten terkunci tidak dirender sama sekali), jadi
// semua video komunitas yang ditonton member bertanda namanya;
// pengunjung anonim tidak punya nama, tidak ada watermark.
// Nama penonton = nama sesi Better Auth (identity.ts menetapkan
// viewer.name persis dari baUser.name): dibaca dari
// [data-viewer-name] yang dirender CommunityLayout dari sesi
// server (satu pintu fetch tetap terjaga: tidak ada fetch baru).
const WM_POSITIONS = ["tl", "tr", "br", "bl", "c"] as const;
const WM_CYCLE_MS = 18_000;
function resolveViewerName(root: Document): Promise<string> {
  const attr = root.querySelector<HTMLElement>("[data-viewer-name]")
    ?.dataset.viewerName?.trim();
  return Promise.resolve(attr ? attr.slice(0, 80) : "");
}

// Satu timer untuk semua watermark di halaman; stage yang sudah
// lepas dari DOM (router swap, modal tutup) dibuang saat tick.
const wmStages = new Set<HTMLElement>();
let wmTick = 0, wmOffsetSeq = 0;
let wmTimer: ReturnType<typeof setInterval> | null = null;
function placeWatermark(stage: HTMLElement) {
  const mark = stage.querySelector<HTMLElement>(".media__watermark");
  if (!mark) return;
  const offset = Number(stage.dataset.wmOffset ?? 0);
  mark.dataset.pos = WM_POSITIONS[(wmTick + offset) % WM_POSITIONS.length];
}
function ensureWatermarkTimer() {
  if (wmTimer) return;
  wmTimer = setInterval(() => {
    wmTick++;
    for (const stage of wmStages) {
      if (!stage.isConnected) { wmStages.delete(stage); continue; }
      placeWatermark(stage);
    }
    if (!wmStages.size && wmTimer) { clearInterval(wmTimer); wmTimer = null; }
  }, WM_CYCLE_MS);
}

// Fullscreen native elemen (tombol bawaan Safari untuk <video>,
// controlsList diabaikan di sana) kehilangan watermark: tukar ke
// fullscreen wadah stage. Iframe embed tidak diberi izin
// fullscreen sama sekali (lihat handler facade), jadi jalurnya
// tombol fullscreen kita.
let fsGuardInstalled = false;
function installFullscreenGuard() {
  if (fsGuardInstalled) return;
  fsGuardInstalled = true;
  document.addEventListener("fullscreenchange", () => {
    const el = document.fullscreenElement as HTMLElement | null;
    if (!el || el.classList.contains("media__stage")) return;
    const stage = el.closest<HTMLElement>(".media__stage");
    if (!stage) return;
    void document.exitFullscreen()
      .then(() => stage.requestFullscreen())
      .catch(() => { /* aktivasi habis: member tetap bisa pakai tombol kita */ });
  });
}

const FS_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/></svg>`;

/** Bungkus player (facade/video/iframe) dalam stage kita: lapisan
 *  watermark + tombol fullscreen wadah + tanpa unduh/PiP. Idempoten. */
function enhanceVideoFigure(fig: HTMLElement, root: Document) {
  if (fig.dataset.wmStage) return;
  const player = fig.querySelector<HTMLElement>(
    ":scope > .media__facade, :scope > .media__video, :scope > .media__frame");
  if (!player) return;
  fig.dataset.wmStage = "1";
  const stage = document.createElement("div");
  stage.className = "media__stage";
  stage.dataset.wmOffset = String(wmOffsetSeq++ % WM_POSITIONS.length);
  player.replaceWith(stage);
  stage.appendChild(player);
  if (player instanceof HTMLVideoElement) {
    // Tanpa tombol unduh dan tanpa fullscreen elemen (watermark
    // hilang di sana); PiP dan remote playback juga melewati
    // lapisan, jadi dimatikan untuk video komunitas.
    (player as HTMLVideoElement & { controlsList?: { add: (...t: string[]) => void } }).controlsList?.add("nodownload", "nofullscreen");
    player.disablePictureInPicture = true;
    player.disableRemotePlayback = true;
  }
  const mark = document.createElement("span");
  mark.className = "media__watermark";
  mark.setAttribute("aria-hidden", "true");
  stage.appendChild(mark);
  const fs = document.createElement("button");
  fs.type = "button";
  fs.className = "media__fs";
  fs.setAttribute("aria-label", "Fullscreen");
  fs.title = "Fullscreen";
  fs.innerHTML = FS_ICON;
  fs.addEventListener("click", () => {
    if (document.fullscreenElement) { void document.exitFullscreen().catch(() => {}); return; }
    // iPhone Safari tidak punya fullscreen elemen: satu-satunya
    // jalan video native, watermark tidak ikut (batas jujur).
    const video = stage.querySelector<HTMLVideoElement>("video.media__video");
    const webkitEnter = (video as unknown as
      { webkitEnterFullscreen?: () => void } | null)?.webkitEnterFullscreen;
    if (typeof stage.requestFullscreen === "function") {
      stage.requestFullscreen().catch(() => webkitEnter?.call(video));
    } else webkitEnter?.call(video);
  });
  stage.appendChild(fs);
  // Klik kanan ringan: cegah menu "Save video as" di atas player.
  stage.addEventListener("contextmenu", (e) => e.preventDefault());
  wmStages.add(stage);
  placeWatermark(stage);
  ensureWatermarkTimer();
  installFullscreenGuard();
  void resolveViewerName(root).then((name) => {
    if (name && stage.isConnected) mark.textContent = name;
  });
}

const VIDEO_FIGURE = "[data-media-kind='video'], [data-media-kind='embed']";
function enhanceVideoFigures(scope: ParentNode, root: Document) {
  scope.querySelectorAll<HTMLElement>(VIDEO_FIGURE).forEach((fig) => {
    // Presentasi (Slides/Canva) bukan video: tanpa watermark.
    const provider = fig.dataset.mediaProvider as EmbedProvider | undefined;
    if (provider && embedCategory(provider) !== "video") return;
    enhanceVideoFigure(fig, root);
  });
}

// Konten yang datang belakangan (modal post, feed lanjutan) tetap
// dapat stage: observer hanya memindai node yang baru masuk.
let stageObserver: MutationObserver | null = null;
function observeVideoFigures(root: Document) {
  stageObserver?.disconnect();
  if (!root.body) return;
  stageObserver = new MutationObserver((records) => {
    for (const record of records) {
      record.addedNodes.forEach((node) => {
        if (!(node instanceof HTMLElement)) return;
        if (node.matches(VIDEO_FIGURE)) enhanceVideoFigures((node.parentNode as ParentNode | null) ?? root, root);
        else if (node.querySelector(VIDEO_FIGURE)) enhanceVideoFigures(node as unknown as ParentNode, root);
      });
    }
  });
  stageObserver.observe(root.body, { childList: true, subtree: true });
}

export function installMediaViewer(root: Document = document) {
  // Stage watermark untuk semua player video di halaman, termasuk
  // yang masuk belakangan; berjalan walau viewer gambar absen.
  enhanceVideoFigures(root, root);
  observeVideoFigures(root);
  const viewer = root.querySelector<HTMLElement>("[data-media-viewer]");
  if (!viewer || viewer.dataset.installed) return;
  viewer.dataset.installed = "1";
  const img = viewer.querySelector<HTMLImageElement>("[data-media-viewer-img]")!;
  const captionEl = viewer.querySelector<HTMLElement>("[data-media-viewer-caption]")!;
  const counter = viewer.querySelector<HTMLElement>("[data-media-viewer-counter]")!;
  let gallery: { src: string; alt: string; caption: string }[] = [];
  let index = 0, scale = 1, tx = 0, ty = 0, trigger: HTMLElement | null = null;
  const apply = () => { img.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`; };
  const show = () => {
    const item = gallery[index]; if (!item) return;
    img.src = item.src; img.alt = item.alt;
    captionEl.textContent = item.caption; captionEl.hidden = !item.caption;
    counter.textContent = gallery.length > 1 ? `${index + 1} / ${gallery.length}` : "";
    scale = 1; tx = 0; ty = 0; apply();
    viewer.querySelectorAll("[data-media-viewer-prev],[data-media-viewer-next]")
      .forEach((el) => ((el as HTMLElement).hidden = gallery.length < 2));
  };
  let popEscape: (() => void) | null = null;
  const open = (items: typeof gallery, at: number, from: HTMLElement) => {
    gallery = items; index = at; trigger = from;
    viewer.hidden = false; lockScroll();
    // Kontrak G: Escape closes only the topmost layer (viewer above
    // the post modal closes first, modal on the next press).
    popEscape ??= pushEscape(() => close());
    show(); viewer.querySelector<HTMLElement>("[data-media-viewer-close]")?.focus({ preventScroll: true });
  };
  const close = () => {
    if (viewer.hidden) return;
    popEscape?.(); popEscape = null;
    viewer.hidden = true; img.removeAttribute("src");
    unlockScroll();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  };
  const step = (d: number) => { index = (index + d + gallery.length) % gallery.length; show(); };
  // LT-17: swap membuang viewer ini; tutup resmi supaya Escape
  // stack + scroll-lock tidak bocor ke halaman berikutnya.
  root.addEventListener("astro:before-swap", () => {
    if (viewer.isConnected && !viewer.hidden) close();
  });

  root.addEventListener("click", (e) => {
    // LT-17: sesudah router swap viewer lama detached; handler
    // dokumennya harus diam, viewer halaman baru yang bekerja.
    if (!viewer.isConnected) return;
    const t = e.target as HTMLElement;
    const facade = t.closest?.("[data-media-facade]") as HTMLAnchorElement | null;
    if (facade) {
      const fig = facade.closest("[data-media-kind='embed']") as HTMLElement | null;
      const provider = fig?.dataset.mediaProvider as EmbedProvider | undefined;
      const providerId = fig?.dataset.mediaProviderId;
      if (!fig || !provider || !providerId) return;
      e.preventDefault();
      // Stage harus ada sebelum facade diganti iframe, supaya
      // watermark + tombol fullscreen wadah membungkus playernya.
      enhanceVideoFigure(fig, root);
      const frame = document.createElement("iframe");
      frame.src = embedSrc({ _type: "media", _key: "", kind: "embed", provider, providerId }, true);
      frame.title = "Video";
      // Tanpa izin fullscreen iframe: fullscreen embed membuang
      // watermark; jalurnya tombol fullscreen stage kita.
      frame.allow = "accelerometer; autoplay; encrypted-media";
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      frame.className = "media__frame";
      facade.replaceWith(frame);
      // Play INLINE with the player's own controls (Henry
      // 2026-12-17): never force fullscreen or landscape — the
      // member chooses fullscreen from the player if they want it.
      return;
    }
    const opener = t.closest?.("[data-media-open]") as HTMLImageElement | null;
    if (!opener || opener.closest("a")) return;
    const fig = opener.closest("[data-media-kind='image']") as HTMLElement | null;
    const group = fig?.dataset.mediaGroup;
    const scope = opener.closest(".rich-body") ?? root;
    const peers = group
      ? [...scope.querySelectorAll<HTMLImageElement>(`[data-media-group="${group}"] [data-media-open]`)]
      : [opener];
    const items = peers.map((p) => ({
      src: p.currentSrc || p.src, alt: p.alt || "",
      caption: p.closest("figure")?.querySelector("figcaption")?.textContent ?? "",
    }));
    open(items, Math.max(0, peers.indexOf(opener)), opener);
  });
  viewer.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("[data-media-viewer-close]") || t === viewer) close();
    else if (t.closest("[data-media-viewer-prev]")) step(-1);
    else if (t.closest("[data-media-viewer-next]")) step(1);
  });
  root.addEventListener("keydown", (e) => {
    if (!viewer.isConnected) return;
    if (viewer.hidden) return;
    if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
  });
  // Pinch zoom + pan + swipe (pointer events, one owner).
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist = 0, lastX = 0, lastY = 0, downX = 0;
  img.addEventListener("pointerdown", (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    lastX = downX = e.clientX; lastY = e.clientY;
    if (pointers.size === 2) { const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y); }
    img.setPointerCapture(e.pointerId);
  });
  img.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist) scale = Math.min(4, Math.max(1, scale * d / pinchDist));
      pinchDist = d; apply(); return; }
    if (scale > 1) { tx += e.clientX - lastX; ty += e.clientY - lastY; apply(); }
    lastX = e.clientX; lastY = e.clientY;
  });
  const release = (e: PointerEvent) => {
    const wasSwipe = pointers.size === 1 && scale === 1 && Math.abs(e.clientX - downX) > 48;
    pointers.delete(e.pointerId);
    if (wasSwipe && gallery.length > 1) step(e.clientX < downX ? 1 : -1);
    if (scale <= 1) { scale = 1; tx = 0; ty = 0; apply(); }
  };
  img.addEventListener("pointerup", release);
  img.addEventListener("pointercancel", release);
  img.addEventListener("dblclick", () => { scale = scale > 1 ? 1 : 2; tx = ty = 0; apply(); });
}
