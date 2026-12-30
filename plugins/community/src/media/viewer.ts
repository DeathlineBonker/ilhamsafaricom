// Media viewer client (R2): ONE handler reading data-media-* markup.
// Images open the viewer (zoom/pan/swipe gallery); video/embed play
// INLINE everywhere with player controls — no forced fullscreen/landscape.
import { embedCategory, embedPageUrl, embedSrc, embedThumbnail } from "./registry";
import type { EmbedProvider } from "./model";
import { closeDialog, openDialog } from "../dialog";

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
/** Watermark nama hanya sesudah play (Fase 1C): di atas facade
 *  sebelum play ia bertumpuk dengan thumbnail/play host. Stage
 *  facade/native belum main = sembunyi; iframe yang sudah dimuat
 *  atau native yang sudah play = tampil. */
export function setWatermarkVisible(stage: unknown, visible: boolean): void {
  const el = stage as { querySelector?: (s: string) => unknown } | null;
  const mark = el?.querySelector?.(".media__watermark") as
    { style?: { display?: string } } | null;
  if (mark?.style) mark.style.display = visible ? "" : "none";
}
export function watermarkStartsVisible(playerTag: string, playerClass: string): boolean {
  // Hanya iframe player yang sudah termuat yang langsung bertanda;
  // facade dan <video> yang belum play menunggu gestur play.
  return playerTag === "IFRAME" && playerClass.split(/\s+/).includes("media__frame");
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
  // Node/Bun test runtimes: the watermark tick must not hold the
  // process open. Browsers return a number without unref.
  (wmTimer as { unref?: () => void }).unref?.();
}

// Fullscreen native elemen (tombol bawaan Safari untuk <video>,
// controlsList diabaikan di sana) kehilangan watermark: tukar ke
// fullscreen wadah stage. Iframe embed tidak diberi izin
// fullscreen sama sekali (lihat handler facade), jadi jalurnya
// tombol fullscreen kita.
let fsGuardInstalled = false;
function installFullscreenGuard(root: Document) {
  if (fsGuardInstalled) return;
  fsGuardInstalled = true;
  root.addEventListener("fullscreenchange", () => {
    const el = root.fullscreenElement as HTMLElement | null;
    if (!el || el.classList.contains("media__stage")) return;
    const stage = el.closest<HTMLElement>(".media__stage");
    if (!stage) return;
    void root.exitFullscreen()
      .then(() => stage.requestFullscreen())
      .catch(() => { /* aktivasi habis: member tetap bisa pakai tombol kita */ });
  });
}

const FS_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/></svg>`;

/** Bungkus player (facade/video/iframe) dalam stage kita: lapisan
 *  watermark + tombol fullscreen wadah + tanpa unduh/PiP. Idempoten. */
function enhanceVideoFigure(fig: HTMLElement, root: Document) {
  // Allplay (contract classroom bersih 2026-12-30): player-nya
  // sendiri yang memegang fullscreen + watermark pill di dalam;
  // stage kita (watermark nama + tombol fullscreen SDQ) tidak
  // dipasang sama sekali supaya tidak dobel di atas video.
  if (fig.dataset.mediaProvider === "allplay") return;
  if (fig.dataset.wmStage) return;
  const player = fig.querySelector<HTMLElement>(
    ":scope > .media__facade, :scope > .media__video, :scope > .media__frame");
  if (!player) return;
  fig.dataset.wmStage = "1";
  const stage = root.createElement("div");
  stage.className = "media__stage";
  stage.dataset.wmOffset = String(wmOffsetSeq++ % WM_POSITIONS.length);
  player.replaceWith(stage);
  stage.appendChild(player);
  if (player.tagName === "VIDEO") {
    // Tanpa tombol unduh dan tanpa fullscreen elemen (watermark
    // hilang di sana); PiP dan remote playback juga melewati
    // lapisan, jadi dimatikan untuk video komunitas.
    const native = player as HTMLVideoElement & { controlsList?: { add: (...t: string[]) => void } };
    native.controlsList?.add("nodownload", "nofullscreen");
    native.disablePictureInPicture = true;
    native.disableRemotePlayback = true;
  }
  const mark = root.createElement("span");
  mark.className = "media__watermark";
  mark.setAttribute("aria-hidden", "true");
  if (!watermarkStartsVisible(player.tagName, player.className)) {
    mark.style.display = "none";
  }
  stage.appendChild(mark);
  if (player.tagName === "VIDEO") {
    player.addEventListener("play", () => setWatermarkVisible(stage, true));
    if (!(player as HTMLVideoElement).paused) setWatermarkVisible(stage, true);
  }
  const fs = root.createElement("button");
  fs.type = "button";
  fs.className = "media__fs";
  fs.setAttribute("aria-label", "Fullscreen");
  fs.title = "Fullscreen";
  fs.innerHTML = FS_ICON;
  fs.addEventListener("click", () => {
    if (root.fullscreenElement) { void root.exitFullscreen().catch(() => {}); return; }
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
  installFullscreenGuard(root);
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
    if (provider === "allplay") return;
    enhanceVideoFigure(fig, root);
  });
}

// Konten yang datang belakangan (modal post, feed lanjutan) tetap
// dapat stage: observer hanya memindai node yang baru masuk.
let stageObserver: MutationObserver | null = null;
function observeVideoFigures(root: Document) {
  stageObserver?.disconnect();
  if (!root.body || typeof MutationObserver === "undefined") return;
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

// ── Lifecycle media (contract 2026-12-29 §4.1): viewer.ts pemilik
// tunggal play/stop semua surface. Close/hide/navigasi/play-lain
// menghentikan media di containernya; surface hanya memanggil
// stopMediaIn(root), tidak menulis logika stop sendiri.
// Cara berhenti yang mustahil gagal per jenis:
// - embed video (YouTube/Vimeo/Loom): iframe di-unload dan facade
//   thumbnail dikembalikan persis markup registry renderMediaHtml
//   (href/thumbnail dari helper registry yang sama; posisi reset,
//   klik play mulai dari awal — pause-API per provider tidak
//   andal, terutama Loom, jadi tidak dijanjikan).
// - native video/audio: pause() saja, posisi dipertahankan.
// - presentasi Slides/Canva + PDF: iframe di-unload di tempat
//   (src disimpan), dimuat ulang saat container terlihat lagi —
//   bukan facade video, reopen kembali seperti semula.
// Semua helper di bawah struktural (querySelectorAll/dataset/
// pause/replaceWith) supaya test perilaku bisa pakai fake DOM;
// repo tidak punya jsdom/happy-dom.
type MediaEl = {
  tagName?: string;
  className?: string;
  dataset?: Record<string, string | undefined>;
  src?: string;
  hidden?: boolean;
  open?: boolean;
  parentElement?: MediaEl | null;
  ownerDocument?: Document | null;
  querySelectorAll?: (selector: string) => Iterable<unknown>;
  querySelector?: (selector: string) => unknown;
  closest?: (selector: string) => unknown;
  contains?: (node: unknown) => boolean;
  replaceWith?: (node: unknown) => void;
  remove?: () => void;
  pause?: () => void;
  getAttribute?: (name: string) => string | null;
  setAttribute?: (name: string, value: string) => void;
  appendChild?: (node: unknown) => unknown;
};
const asMediaEl = (v: unknown): MediaEl | null =>
  v && typeof v === "object" ? (v as MediaEl) : null;
const MEDIA_FRAME_SELECTOR =
  "figure[data-media-kind='embed'] iframe.media__frame, " +
  "figure[data-media-kind='file'] iframe.media__frame, " +
  "figure.media iframe.media__frame";

/** Kumpulkan keturunan yang cocok, plus root sendiri bila root
 *  adalah elemen medianya (caller boleh menyerahkan figure,
 *  dialog, panel, slide, atau elemen video itu sendiri). */
function collectMedia(
  root: MediaEl, selector: string, isSelf: (el: MediaEl) => boolean,
): MediaEl[] {
  const found: MediaEl[] = [];
  for (const node of root.querySelectorAll?.(selector) ?? []) {
    const el = asMediaEl(node);
    if (el && !found.includes(el)) found.push(el);
  }
  if (isSelf(root) && !found.includes(root)) found.unshift(root);
  return found;
}
const isExcepted = (el: MediaEl, except: MediaEl | null): boolean =>
  !!except && (el === except || !!except.contains?.(el) || !!el.contains?.(except));

export type MediaFrameKind = "video-embed" | "presentation" | "pdf" | "unknown";
const STOP_KNOWN_PROVIDERS: readonly string[] = ["youtube", "vimeo", "loom", "slides", "canva", "allplay"];
/** Klasifikasi satu iframe media dari figure pemiliknya
 *  (data-media-provider/-id yang dirender registry). */
export function classifyMediaFrame(frame: unknown): {
  kind: MediaFrameKind; provider?: EmbedProvider; providerId?: string; figure: MediaEl | null;
} {
  const el = asMediaEl(frame);
  const figure = asMediaEl(el?.closest?.("figure"));
  const rawProvider = figure?.dataset?.mediaProvider;
  const provider = rawProvider && STOP_KNOWN_PROVIDERS.includes(rawProvider)
    ? (rawProvider as EmbedProvider) : undefined;
  const providerId = figure?.dataset?.mediaProviderId;
  if (figure?.dataset?.mediaKind === "file"
    || (el?.className ?? "").split(/\s+/).includes("media__pdf"))
    return { kind: "pdf", provider, providerId, figure };
  if (!provider || !providerId || !/^[\w-]{5,64}$/.test(providerId))
    return { kind: "unknown", provider, providerId, figure };
  return {
    kind: embedCategory(provider) === "presentation" ? "presentation" : "video-embed",
    provider, providerId, figure,
  };
}

const PLAY_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`;
/** Facade yang dikembalikan sesudah embed di-unload: struktur,
 *  class, dan data attr sama dengan facade registry
 *  renderMediaHtml; href + thumbnail dari helper registry yang
 *  sama (embedPageUrl/embedThumbnail), bukan salinan logika URL.
 *  thumbnail eksplisit = poster khusus yang distash saat play. */
export function buildMediaFacade(
  doc: Document, provider: EmbedProvider, providerId: string,
  thumbnail?: string | null,
): HTMLAnchorElement {
  const block = { _type: "media", _key: "", kind: "embed", provider, providerId } as const;
  const thumb = thumbnail ?? embedThumbnail(block);
  const facade = doc.createElement("a");
  facade.className = "media__facade";
  facade.setAttribute("data-media-facade", "");
  facade.setAttribute("href", embedPageUrl(block));
  facade.setAttribute("target", "_blank");
  facade.setAttribute("rel", "noopener noreferrer");
  facade.setAttribute("aria-label", "Play video");
  if (thumb) {
    const img = doc.createElement("img");
    img.setAttribute("src", thumb);
    img.setAttribute("alt", "");
    img.setAttribute("loading", "lazy");
    facade.appendChild(img);
  } else {
    const blank = doc.createElement("span");
    blank.className = "media__facade-blank";
    facade.appendChild(blank);
  }
  const play = doc.createElement("span");
  play.className = "media__play";
  play.setAttribute("aria-hidden", "true");
  play.innerHTML = PLAY_ICON;
  facade.appendChild(play);
  return facade;
}

// Presentasi/PDF yang di-unload di tempat: src asli disimpan di
// dataset, iframe diarahkan ke about:blank (dokumen lama benar-
// benar dibongkar, tidak bisa bersuara/hidup diam-diam), lalu
// dimuat ulang saat terlihat lagi. Reload hanya sesudah frame
// pernah tidak terlihat (armed): stop saat masih terlihat —
// misalnya slide carousel yang sedang bergeser keluar atau tab
// Manage sesaat sebelum hidden — tidak boleh langsung reload.
const stoppedFrames = new WeakMap<object, { armed: boolean }>();
let stoppedObserver: IntersectionObserver | null = null;
function watchStoppedFrame(frame: MediaEl) {
  if (typeof IntersectionObserver === "undefined") return;
  stoppedObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries)
      noteStoppedFrameVisibility(entry.target, entry.isIntersecting);
  });
  stoppedObserver.observe(frame as unknown as Element);
}
/** Satu langkah state machine reload presentasi/PDF; dipanggil
 *  IntersectionObserver, diekspor supaya test bisa menggerakkan
 *  urutan terlihat → sembunyi → terlihat tanpa browser. */
export function noteStoppedFrameVisibility(frame: unknown, isIntersecting: boolean): boolean {
  const el = asMediaEl(frame);
  const state = el ? stoppedFrames.get(el) : undefined;
  if (!el || !state) return false;
  if (!isIntersecting) { state.armed = true; return false; }
  return state.armed ? reloadStoppedFrame(el) : false;
}
export function reloadStoppedFrame(frame: unknown): boolean {
  const el = asMediaEl(frame);
  const src = el?.dataset?.mediaStoppedSrc;
  if (!el || !src) return false;
  delete el.dataset!.mediaStoppedSrc;
  stoppedFrames.delete(el);
  stoppedObserver?.unobserve(el as unknown as Element);
  el.src = src;
  return true;
}
/** Frame masih di dalam container tertutup (dialog/details
 *  tutup atau ancestor hidden): jangan dimuat ulang hanya
 *  karena container luarnya tampil lagi. */
function inClosedContainer(frame: MediaEl): boolean {
  for (let node = frame.parentElement; node; node = node.parentElement) {
    if (node.hidden === true) return true;
    if ((node.tagName === "DIALOG" || node.tagName === "DETAILS")
      && node.open === false) return true;
  }
  return false;
}
/** Muat ulang presentasi/PDF yang pernah di-stop di dalam root
 *  (container dibuka/di-unhide lagi). Facade video tidak ikut:
 *  video embed tetap menunggu klik play. */
export function reloadStoppedFramesIn(
  root: ParentNode | HTMLElement | Document,
): void {
  const rootEl = asMediaEl(root);
  if (!rootEl) return;
  for (const frame of collectMedia(rootEl, MEDIA_FRAME_SELECTOR,
    (el) => el.tagName === "IFRAME"
      && (el.className ?? "").split(/\s+/).includes("media__frame")))
    if (!inClosedContainer(frame)) reloadStoppedFrame(frame);
}
function stopFrameInPlace(frame: MediaEl) {
  const current = frame.getAttribute?.("src") ?? frame.src ?? "";
  if (current && current !== "about:blank" && frame.dataset)
    frame.dataset.mediaStoppedSrc = current;
  frame.src = "about:blank";
  if (!stoppedFrames.has(frame)) stoppedFrames.set(frame, { armed: false });
  watchStoppedFrame(frame);
}

export interface StopMediaOptions {
  /** Elemen yang sedang mulai main (figure facade / video native)
   *  beserta isinya tidak ikut dihentikan. */
  except?: unknown;
  /** Hanya media bersuara (embed video + native); presentasi/PDF
   *  yang terlihat tidak di-unload hanya karena video lain main. */
  soundingOnly?: boolean;
}
/** Pintu tunggal berhenti: semua media di dalam root berhenti.
 *  Idempoten — memanggilnya dua kali tidak menggandakan facade
 *  dan tidak menimpa src presentasi/PDF yang tersimpan. */
export function stopMediaIn(
  root: ParentNode | HTMLElement | Document,
  opts: StopMediaOptions = {},
): void {
  const rootEl = asMediaEl(root);
  if (!rootEl) return;
  const except = asMediaEl(opts.except);
  const frames = collectMedia(rootEl, MEDIA_FRAME_SELECTOR,
    (el) => el.tagName === "IFRAME"
      && (el.className ?? "").split(/\s+/).includes("media__frame"));
  for (const frame of frames) {
    if (isExcepted(frame, except)) continue;
    const { kind, provider, providerId, figure } = classifyMediaFrame(frame);
    if (opts.soundingOnly && kind !== "video-embed") continue;
    const doc = frame.ownerDocument ?? rootEl.ownerDocument
      ?? (typeof document !== "undefined" ? document : undefined);
    if (kind === "video-embed" && provider === "allplay" && providerId) {
      // Satu facade milik Allplay: stop = selalu reload iframe
      // ke embed tanpa autoplay (kembali ke facade Allplay),
      // bukan bangkitkan facade SDQ. Reload wajib walau src
      // parent sudah facadeSrc: penonton yang klik facade di
      // dalam iframe sedang main tanpa src parent berubah dan
      // nol postMessage, jadi membandingkan src saja membiarkan
      // suara lanjut saat container tertutup. about:blank dulu
      // membongkar dokumen lama (suara mati mustahil gagal),
      // lalu facade dimuat lagi.
      const facadeSrc = embedSrc(
        { _type: "media", _key: "", kind: "embed", provider, providerId });
      frame.src = "about:blank";
      frame.src = facadeSrc;
    } else if (kind === "video-embed" && provider && providerId && doc && frame.replaceWith) {
      frame.src = "about:blank";
      frame.replaceWith(buildMediaFacade(
        doc, provider, providerId, figure?.dataset?.mediaThumb));
      // Facade kembali = belum play: watermark sembunyi lagi.
      if (figure) setWatermarkVisible(figure, false);
    } else {
      stopFrameInPlace(frame);
    }
  }
  const natives = collectMedia(rootEl, "video, audio",
    (el) => el.tagName === "VIDEO" || el.tagName === "AUDIO");
  for (const native of natives) {
    if (isExcepted(native, except)) continue;
    native.pause?.();
  }
}

/** Reaksi observer hidden/details: container yang baru sembunyi
 *  atau details yang baru tutup menghentikan isinya; yang baru
 *  tampil memuat ulang presentasi/PDF yang pernah di-stop.
 *  Dialog tidak punya event open; record open-nya dipakai hanya
 *  untuk reload saat dibuka lagi — saat ditutup record yang sama
 *  tidak boleh menghidupkan frame yang baru di-stop event close. */
export function handleMediaVisibilityMutations(
  records: Iterable<{ target: unknown; attributeName?: string | null }>,
): void {
  for (const record of records) {
    const el = asMediaEl(record.target);
    if (!el) continue;
    const isDetails = el.tagName === "DETAILS";
    if (record.attributeName === "open" && el.tagName === "DIALOG") {
      if (el.open === true) reloadStoppedFramesIn(el as unknown as HTMLElement);
      continue;
    }
    if (record.attributeName === "open" && !isDetails) continue;
    if (el.hidden === true || (isDetails && el.open === false))
      stopMediaIn(el as unknown as HTMLElement);
    else if (el.hidden === false || (isDetails && el.open === true))
      reloadStoppedFramesIn(el as unknown as HTMLElement);
  }
}

const lifecycleDocs = new WeakSet<Document>();
const visibilityObservers = new Set<MutationObserver>();
/** Pasang semua pemicu stop sekali per document — idempoten
 *  lintas router swap (listener di document bertahan, dataset
 *  guard di documentElement juga menahan bundle duplikat).
 *  Berjalan walau viewer gambar absen di halaman. */
export function installMediaLifecycle(root: Document = document) {
  const docEl = root.documentElement as HTMLElement | undefined;
  if (docEl?.dataset.mediaLifecycle || lifecycleDocs.has(root)) return;
  if (docEl) docEl.dataset.mediaLifecycle = "1";
  lifecycleDocs.add(root);
  // Semua cara dialog tutup — X/backdrop/Escape/Back lewat
  // dialog.ts, form method="dialog", dlg.close() bypass —
  // bermuara ke event close native. Event itu tidak bubble,
  // jadi listener capture di document yang menangkap semuanya;
  // surface tidak mendaftar sendiri-sendiri.
  root.addEventListener("close", (e) => {
    const target = asMediaEl(e.target);
    if (target?.tagName === "DIALOG")
      stopMediaIn(target as unknown as HTMLElement);
  }, true);
  // Satu video main, yang lain berhenti. Event play native juga
  // tidak bubble; capture dari document menangkap semuanya.
  root.addEventListener("play", (e) => {
    const target = asMediaEl(e.target);
    if (target?.tagName === "VIDEO" || target?.tagName === "AUDIO")
      stopMediaIn(root, { except: target, soundingOnly: true });
  }, true);
  // Navigasi router: halaman lama berhenti sebelum swap, modal
  // yang terbuka ikut (DOM-nya dibuang, player tidak boleh lolos).
  root.addEventListener("astro:before-swap", () => stopMediaIn(root));
  // Klik facade: media lain berhenti dulu, baru facade diganti
  // iframe autoplay inline. Di sini, bukan di cabang viewer
  // gambar, supaya facade hidup di halaman tanpa image viewer.
  root.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const facade = t.closest?.("[data-media-facade]") as HTMLAnchorElement | null;
    if (!facade) return;
    const fig = facade.closest("[data-media-kind='embed']") as HTMLElement | null;
    const provider = fig?.dataset.mediaProvider as EmbedProvider | undefined;
    const providerId = fig?.dataset.mediaProviderId;
    if (!fig || !provider || !providerId || embedCategory(provider) !== "video") return;
    e.preventDefault();
    stopMediaIn(root, { except: fig, soundingOnly: true });
    // Poster khusus facade ini distash supaya facade yang
    // dikembalikan saat stop nanti sama persis, bukan thumbnail
    // default provider.
    const thumb = facade.querySelector("img")?.getAttribute("src");
    if (thumb) fig.dataset.mediaThumb = thumb;
    // Stage harus ada sebelum facade diganti iframe, supaya
    // watermark + tombol fullscreen wadah membungkus playernya.
    enhanceVideoFigure(fig, root);
    const frame = root.createElement("iframe");
    frame.title = "Video";
    // Provider biasa tanpa izin fullscreen iframe: fullscreen
    // embed membuang watermark; jalurnya tombol fullscreen
    // stage kita. Allplay kebalikannya: nol stage/watermark
    // kita, fullscreen satu-satunya dari tombol player Allplay,
    // jadi iframe-nya yang diberi izin fullscreen.
    frame.allow = provider === "allplay"
      ? "accelerometer; autoplay; encrypted-media; fullscreen"
      : "accelerometer; autoplay; encrypted-media";
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.className = "media__frame";
    // Allplay tidak pernah sampai sini dari markup registry
    // (iframe langsung, facade milik Allplay, nol spinner SDQ);
    // jalur ini hanya facade provider video lain.
    frame.src = embedSrc({ _type: "media", _key: "", kind: "embed", provider, providerId }, true);
    facade.replaceWith(frame);
    // Klik play sudah terjadi: watermark nama boleh tampil.
    setWatermarkVisible(fig, true);
    // Play INLINE with the player's own controls (Henry
    // 2026-12-17): never force fullscreen or landscape — the
    // member chooses fullscreen from the player if they want it.
  });
  // Container hide tanpa close: tab keep-alive Manage, form edit
  // yang di-hide, details yang ditutup. Carousel slide dan tab
  // Manage juga memanggil stopMediaIn langsung dari pemiliknya.
  if (typeof MutationObserver !== "undefined" && docEl) {
    const observer = new MutationObserver((records) =>
      handleMediaVisibilityMutations(records));
    observer.observe(docEl, {
      attributes: true, attributeFilter: ["hidden", "open"], subtree: true,
    });
    visibilityObservers.add(observer);
  }
}

export function installMediaViewer(root: Document = document) {
  // Lifecycle play/stop dipasang pertama dan tanpa syarat:
  // early-return viewer gambar di bawah tidak boleh
  // membatalkannya (halaman tanpa image viewer tetap harus
  // menghentikan video saat dialog/container tutup).
  installMediaLifecycle(root);
  // Stage watermark untuk semua player video di halaman, termasuk
  // yang masuk belakangan; berjalan walau viewer gambar absen.
  enhanceVideoFigures(root, root);
  observeVideoFigures(root);
  const viewer = root.querySelector<HTMLDialogElement>("[data-media-viewer]");
  if (!viewer || viewer.dataset.installed) return;
  viewer.dataset.installed = "1";
  const img = viewer.querySelector<HTMLImageElement>("[data-media-viewer-img]")!;
  const captionEl = viewer.querySelector<HTMLElement>("[data-media-viewer-caption]")!;
  const counter = viewer.querySelector<HTMLElement>("[data-media-viewer-counter]")!;
  let gallery: { src: string; alt: string; caption: string }[] = [];
  let index = 0, scale = 1, tx = 0, ty = 0;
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
  // Acceptance 2026-12-24: the viewer is a real <dialog> opened
  // through dialog.ts, so it lives in the browser top layer above
  // the post modal. As a fixed div it rendered BEHIND the modal
  // whatever its z-index. Dismissal, scroll-lock and focus return
  // are dialog.ts's — no viewer-owned layer wiring remains.
  const open = (items: typeof gallery, at: number, from: HTMLElement) => {
    gallery = items; index = at;
    show();
    openDialog(viewer, {
      returnFocus: from,
      onClose: () => img.removeAttribute("src"),
    });
    viewer.querySelector<HTMLElement>("[data-media-viewer-close]")?.focus({ preventScroll: true });
  };
  const close = () => closeDialog(viewer);
  const step = (d: number) => { index = (index + d + gallery.length) % gallery.length; show(); };
  // LT-17: swap membuang viewer ini; tutup resmi supaya Escape
  // stack + scroll-lock tidak bocor ke halaman berikutnya.
  root.addEventListener("astro:before-swap", () => {
    if (viewer.isConnected && viewer.open) close();
  });

  root.addEventListener("click", (e) => {
    // LT-17: sesudah router swap viewer lama detached; handler
    // dokumennya harus diam, viewer halaman baru yang bekerja.
    if (!viewer.isConnected) return;
    const t = e.target as HTMLElement;
    // Klik facade [data-media-facade] milik installMediaLifecycle
    // (berjalan juga tanpa viewer gambar); handler ini hanya
    // membuka viewer gambar.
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
    // Backdrop clicks are dialog.ts's request-close path.
    if (t.closest("[data-media-viewer-close]")) close();
    else if (t.closest("[data-media-viewer-prev]")) step(-1);
    else if (t.closest("[data-media-viewer-next]")) step(1);
  });
  root.addEventListener("keydown", (e) => {
    if (!viewer.isConnected) return;
    if (!viewer.open) return;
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
