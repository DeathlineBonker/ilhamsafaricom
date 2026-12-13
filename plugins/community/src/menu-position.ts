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
