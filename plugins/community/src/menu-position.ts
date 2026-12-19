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

export interface MenuBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Pure clamp: preferred position -> position fully inside the
 *  viewport, and inside `bounds` (the trigger's open dialog) when
 *  given — a dialog clips at its own edge (overflow: hidden), so
 *  viewport-only clamping let the post menu's labels run past the
 *  dialog's right edge and get cut. */
export function clampMenuPosition(
  trigger: { left: number; right: number; top: number; bottom: number },
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  align: "start" | "end",
  gap = 6,
  margin = 12,
  bounds?: MenuBounds | null,
): MenuBox {
  const minLeft = Math.max(margin, bounds ? bounds.left + margin : margin);
  const limitRight = Math.min(viewport.width, bounds?.right ?? viewport.width);
  const preferredLeft = align === "end" ? trigger.right - menu.width : trigger.left;
  const maxLeft = Math.max(minLeft, limitRight - menu.width - margin);
  const left = Math.min(Math.max(preferredLeft, minLeft), maxLeft);

  const minTop = Math.max(margin, bounds ? bounds.top + margin : margin);
  const limitBottom = Math.min(viewport.height, bounds?.bottom ?? viewport.height);
  const belowTop = trigger.bottom + gap;
  const fitsBelow = belowTop + menu.height <= limitBottom - margin;
  const aboveTop = trigger.top - gap - menu.height;
  const top = fitsBelow || aboveTop < minTop
    ? Math.min(belowTop, Math.max(minTop, limitBottom - menu.height - margin))
    : aboveTop;
  return { left, top };
}

/**
 * Place an already-visible menu under its trigger, clamped to the
 * viewport and to the trigger's open dialog when there is one.
 * The menu must be unhidden before calling so it can be measured.
 * Returns nothing; clear with clearMenuPosition on close.
 *
 * Measured again one frame after opening: inside a dialog the
 * first measure can catch the popover before CSS fragment/fonts
 * settle, narrower than its final width, and the end-aligned
 * right edge then drifts past the dialog edge as it grows. If
 * the settled size differs, re-place with the real size.
 */
export function placeMenu(trigger: HTMLElement, menu: HTMLElement, align: "start" | "end"): void {
  const apply = (): { width: number; height: number } => {
    const t = trigger.getBoundingClientRect();
    const dialog = trigger.closest("dialog[open]");
    const bounds = dialog ? dialog.getBoundingClientRect() : null;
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
      6,
      12,
      bounds,
    );
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    return { width, height };
  };
  const first = apply();
  requestAnimationFrame(() => {
    // Closed (or fragment-swapped away) in the meantime: leave it.
    if (!menu.isConnected || menu.style.position !== "fixed") return;
    if (menu.offsetWidth === first.width && menu.offsetHeight === first.height) return;
    if (menu.offsetWidth === 0 || menu.offsetHeight === 0) return;
    apply();
  });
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
