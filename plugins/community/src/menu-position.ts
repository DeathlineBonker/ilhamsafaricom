// Dropdown placement that cannot clip at the viewport edge.
//
// Root cause of the left-clipped menus: they were position:absolute
// inside ancestors that clip (the shell's overflow-x: clip, the rail
// card's overflow: hidden for its cover radius), and the share menu
// anchored right: 0 to a narrow trigger sitting at the left of its
// column, so the wider menu extended past the left edge and was cut.
//
// Fix: on open, place the menu position:fixed (escapes every clipping
// ancestor), align to the trigger edge that faces open space, then
// clamp both axes inside the viewport. Callers close on scroll/resize
// so a fixed menu never detaches from its trigger.
//
// Kontrak F slice 1: wireMenuLayer below is also the ONE menu wiring
// (outside click, Escape via escape-stack, scroll/resize close for
// fixed menus). Surfaces keep open/close state and placement only.
import { pushEscape } from "./escape-stack";

export interface MenuBox {
  left: number;
  top: number;
}

/** Pure clamp: preferred position -> position fully inside viewport. */
export function clampMenuPosition(
  trigger: { left: number; right: number; top: number; bottom: number },
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  align: "start" | "end",
  gap = 6,
  margin = 12,
): MenuBox {
  const preferredLeft = align === "end" ? trigger.right - menu.width : trigger.left;
  const maxLeft = Math.max(margin, viewport.width - menu.width - margin);
  const left = Math.min(Math.max(preferredLeft, margin), maxLeft);

  const belowTop = trigger.bottom + gap;
  const fitsBelow = belowTop + menu.height <= viewport.height - margin;
  const aboveTop = trigger.top - gap - menu.height;
  const top = fitsBelow || aboveTop < margin
    ? Math.min(belowTop, Math.max(margin, viewport.height - menu.height - margin))
    : aboveTop;
  return { left, top };
}

/**
 * Place an already-visible menu under its trigger, clamped to the
 * viewport. The menu must be unhidden before calling so it can be
 * measured. Returns nothing; clear with clearMenuPosition on close.
 */
export function placeMenu(trigger: HTMLElement, menu: HTMLElement, align: "start" | "end"): void {
  const t = trigger.getBoundingClientRect();
  // Measure at natural size first: fixed with no offsets would shrink
  // to fit remaining space, so pin width before reading height.
  menu.style.position = "fixed";
  menu.style.right = "auto";
  menu.style.bottom = "auto";
  menu.style.left = "0px";
  menu.style.top = "0px";
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const { left, top } = clampMenuPosition(
    t,
    { width, height },
    { width: window.innerWidth, height: window.innerHeight },
    align,
  );
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

export function clearMenuPosition(menu: HTMLElement): void {
  menu.style.position = "";
  menu.style.left = "";
  menu.style.right = "";
  menu.style.top = "";
  menu.style.bottom = "";
}

export interface MenuLayerOptions {
  /** Menu root (trigger + popover): clicks/scrolls inside it never
   *  close. Use isOutside instead for delegated multi-menu surfaces. */
  root?: HTMLElement | null;
  isOutside?: (target: Node) => boolean;
  isOpen?: () => boolean;
  onClose: () => void;
  /** Fixed-position menus close on scroll/resize so they never
   *  detach from their trigger. Absolute <details> menus opt out. */
  closeOnScrollResize?: boolean;
  focusOnEscape?: HTMLElement | null;
  /** Card menus close on any click, including choosing an item
   *  (their trigger stops propagation, so it never reaches here). */
  closeOnInsideClick?: boolean;
}

/** The one menu wiring: outside click + Escape (topmost layer only,
 *  via escape-stack) + optional scroll/resize close. Register when
 *  the menu opens (or once, with isOpen, for delegated surfaces);
 *  call the returned function when it closes/unmounts. */
export function wireMenuLayer(opts: MenuLayerOptions): () => void {
  const outside = opts.isOutside
    ?? ((target: Node) => !!opts.root && !opts.root.contains(target));
  const open = () => !opts.isOpen || opts.isOpen();
  const onClick = (e: MouseEvent) => {
    if (open() && (opts.closeOnInsideClick || outside(e.target as Node))) opts.onClose();
  };
  const onScroll = (e: Event) => {
    if (open() && outside(e.target as Node)) opts.onClose();
  };
  const onResize = () => { if (open()) opts.onClose(); };
  document.addEventListener("click", onClick);
  if (opts.closeOnScrollResize) {
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
  }
  const popEscape = pushEscape(() => {
    if (!open()) return false;
    opts.onClose();
    opts.focusOnEscape?.focus();
  });
  return () => {
    document.removeEventListener("click", onClick);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
    popEscape();
  };
}
