// Media viewer client (R2): ONE handler reading data-media-* markup.
// Images open the viewer (zoom/pan/swipe gallery); video/embed play
// INLINE everywhere with player controls — no forced fullscreen/landscape.
import { embedSrc } from "./registry";
import type { EmbedProvider } from "./model";
import { pushEscape } from "../escape-stack";

export function installMediaViewer(root: Document = document) {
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
    viewer.hidden = false; document.documentElement.style.overflow = "hidden";
    // Kontrak G: Escape closes only the topmost layer (viewer above
    // the post modal closes first, modal on the next press).
    popEscape ??= pushEscape(() => close());
    show(); viewer.querySelector<HTMLElement>("[data-media-viewer-close]")?.focus();
  };
  const close = () => {
    popEscape?.(); popEscape = null;
    viewer.hidden = true; img.removeAttribute("src");
    document.documentElement.style.overflow = ""; trigger?.focus();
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
      const frame = document.createElement("iframe");
      frame.src = embedSrc({ _type: "media", _key: "", kind: "embed", provider, providerId }, true);
      frame.title = "Video"; frame.allowFullscreen = true;
      frame.allow = "accelerometer; autoplay; encrypted-media; picture-in-picture; fullscreen";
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
