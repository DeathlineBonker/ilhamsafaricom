// O1: ONE overlay system for every menu + tooltip (member shell,
// post/comment/share/bell/account/sort/calendar/staff menus, feed
// card menu, Manage overflow menu, icon tooltips). Replaces the two
// hand-rolled position systems (menu-position.ts + tooltip.ts) that
// clipped inside the modal dialog's coordinate space.
//
// Layer: the browser Popover API. Menus are popover="auto" (native
// light-dismiss + top layer above any <dialog>, outside every
// overflow/transform ancestor — no element is ever moved into a
// dialog). The tooltip is one popover="manual" element in <body>,
// driven by hover/focus. Position: Floating UI computePosition +
// autoUpdate with offset/flip/shift — the same engine the editor
// panels already use, now through this one door. Dismiss order:
// tooltip -> menu -> edit layer -> dialog, one layer per Escape,
// owned by escape-stack (menus/tooltip/edit register here).
//
// Two ways in, same state machine:
// - Declarative (Astro markup): trigger button carries
//   popovertarget="<menu id>", menu carries popover="auto"
//   data-overlay="menu" data-overlay-align="end|start|auto" hidden.
//   installOverlay() delegates toggle/click/pointerdown once, so
//   fragment-swapped menus work with zero per-surface wiring.
// - Imperative: attachMenu(trigger, menu, opts) for React (Manage)
//   and runtime-built pairs (feed cards). Sets the same attributes.
//
// Fallback (no Popover API): same code path, menu is a fixed
// element toggled via hidden, outside pointerdown closes, Escape
// via the stack. One system, different attribute — not a second
// implementation.
import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import { pushEscape, type EscapeHandler } from "./escape-stack";

export const TOOLTIP_DELAY_MS = 400;

export type OverlayAlign = "start" | "end" | "auto";

export interface MenuOptions {
  align?: OverlayAlign;
  /** Gap between trigger and menu in px (default 6). */
  gap?: number;
  /** Media query where CSS owns placement (share bottom sheet):
   *  positioning is skipped while it matches. */
  skipPositionMedia?: string;
  /** Focus the first focusable item when the menu opens. */
  focusFirst?: boolean;
  /** Close when any item inside the menu is clicked (feed cards). */
  closeOnInsideClick?: boolean;
  onToggle?: (open: boolean) => void;
}

export interface MenuController {
  open: () => void;
  close: (focusTrigger?: boolean) => void;
  toggle: () => void;
  isOpen: () => boolean;
  refresh: () => void;
  destroy: () => void;
}

type PopoverEl = HTMLElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
};

interface MenuState {
  trigger: HTMLElement;
  menu: PopoverEl;
  opts: MenuOptions;
  open: boolean;
  attached: boolean;
  stopAutoUpdate: (() => void) | null;
  popEscape: (() => void) | null;
  update: (() => void) | null;
  onTriggerClick: (() => void) | null;
  onMenuClick: (() => void) | null;
}

const states = new WeakMap<HTMLElement, MenuState>();
const triggerStates = new WeakMap<HTMLElement, MenuState>();
const openStates = new Set<MenuState>();
let menuSeq = 0;

const supportsPopover = (el: PopoverEl): boolean =>
  typeof el.showPopover === "function" && typeof el.hidePopover === "function";

function placementFor(trigger: HTMLElement, align: OverlayAlign): "bottom-start" | "bottom-end" {
  if (align === "start") return "bottom-start";
  if (align === "end") return "bottom-end";
  // auto: triggers on the right half align to their right edge,
  // left-side triggers open rightward (share button rule).
  const rect = trigger.getBoundingClientRect();
  return rect.right > window.innerWidth / 2 ? "bottom-end" : "bottom-start";
}

function positionMenu(state: MenuState): void {
  const { trigger, menu, opts } = state;
  const skip = opts.skipPositionMedia
    && typeof window.matchMedia === "function"
    && window.matchMedia(opts.skipPositionMedia).matches;
  if (skip) {
    // CSS owns placement here (mobile bottom sheet): clear any
    // inline coordinates a desktop open left behind.
    menu.style.position = "";
    menu.style.left = "";
    menu.style.top = "";
    menu.style.right = "";
    menu.style.bottom = "";
    menu.style.visibility = "";
    return;
  }
  menu.style.position = "fixed";
  menu.style.right = "auto";
  menu.style.bottom = "auto";
  menu.style.margin = "0";
  void computePosition(trigger, menu, {
    strategy: "fixed",
    placement: placementFor(trigger, opts.align ?? "end"),
    middleware: [offset(opts.gap ?? 6), flip({ padding: 12 }), shift({ padding: 12 })],
  }).then(({ x, y }) => {
    if (!state.open) return;
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.style.visibility = "";
  }).catch(() => { menu.style.visibility = ""; });
}

/** Register a non-popover layer (post edit form) in the one Escape
 *  order: above the dialog, below any menu/tooltip opened later. */
export function registerOverlayLayer(handler: EscapeHandler): () => void {
  return pushEscape(handler);
}

export function isMenuOpen(menu: HTMLElement): boolean {
  return states.get(menu)?.open ?? menu.dataset.overlayOpen === "1";
}

/** Re-run positioning (bell content landed and changed height). */
export function refreshMenu(menu: HTMLElement): void {
  states.get(menu)?.update?.();
}

function syncOpen(state: MenuState, open: boolean): void {
  const { trigger, menu } = state;
  if (state.open === open) {
    // Native toggle for an already-synced state (fallback dispatch
    // echo): still make sure aria/hidden agree, then stop.
    trigger.setAttribute("aria-expanded", String(open));
    return;
  }
  state.open = open;
  trigger.setAttribute("aria-expanded", String(open));
  if (open) {
    openStates.add(state);
    // Fallback parity with popover="auto": opening one menu closes
    // any other. Native popovers already did this before toggle.
    for (const other of [...openStates]) {
      if (other !== state) closeState(other, false);
    }
    menu.hidden = false;
    menu.dataset.overlayOpen = "1";
    // Invisible until first position lands: never flash at the UA
    // popover centre or the CSS absolute anchor.
    menu.style.visibility = "hidden";
    state.update = () => {
      if (!menu.isConnected || !trigger.isConnected) { closeState(state, false); return; }
      positionMenu(state);
    };
    state.stopAutoUpdate = autoUpdate(trigger, menu, state.update);
    state.popEscape = pushEscape(() => {
      if (!state.open) return false;
      if (!menu.isConnected) { syncOpen(state, false); return false; }
      closeState(state, true);
    });
    if (state.opts.focusFirst) {
      menu.querySelector<HTMLElement>("button:not([hidden]), a[href]")?.focus({ preventScroll: true });
    }
  } else {
    openStates.delete(state);
    delete menu.dataset.overlayOpen;
    menu.hidden = true;
    menu.style.visibility = "";
    state.stopAutoUpdate?.();
    state.stopAutoUpdate = null;
    state.update = null;
    state.popEscape?.();
    state.popEscape = null;
  }
  state.opts.onToggle?.(open);
}

function closeState(state: MenuState, focusTrigger: boolean): void {
  if (!state.open) return;
  if (supportsPopover(state.menu)) {
    try { state.menu.hidePopover!(); } catch { /* already closed */ }
    // hidePopover fires toggle (async in spec); sync now so aria,
    // Escape registration and focus are right in this frame. The
    // later toggle event hits the already-synced branch above.
    syncOpen(state, false);
  } else {
    syncOpen(state, false);
    dispatchToggle(state.menu, false);
  }
  if (focusTrigger && state.trigger.isConnected) state.trigger.focus({ preventScroll: true });
}

function openState(state: MenuState): void {
  if (state.open) return;
  if (supportsPopover(state.menu)) {
    state.menu.hidden = false;
    try { state.menu.showPopover!(); } catch { /* already showing */ }
    syncOpen(state, true);
  } else {
    syncOpen(state, true);
    dispatchToggle(state.menu, true);
  }
}

function dispatchToggle(menu: HTMLElement, open: boolean): void {
  // Fallback only: surfaces listening for the native toggle event
  // (bell lazy-load, share sheet) get the same signal.
  const e = new Event("toggle") as Event & { newState?: string; __cmOverlaySynced?: boolean };
  e.newState = open ? "open" : "closed";
  e.__cmOverlaySynced = true;
  menu.dispatchEvent(e);
}

export function closeMenu(menu: HTMLElement, focusTrigger = false): void {
  const state = states.get(menu);
  if (state) closeState(state, focusTrigger);
  else if (supportsPopover(menu as PopoverEl)) {
    try { (menu as PopoverEl).hidePopover!(); } catch { /* closed */ }
    menu.hidden = true;
  } else menu.hidden = true;
}

function stateFor(trigger: HTMLElement, menu: PopoverEl, opts: MenuOptions, attached: boolean): MenuState {
  let state = states.get(menu);
  if (!state) {
    state = {
      trigger, menu, opts, open: false, attached,
      stopAutoUpdate: null, popEscape: null, update: null,
      onTriggerClick: null, onMenuClick: null,
    };
    states.set(menu, state);
  } else {
    state.trigger = trigger;
    state.opts = { ...state.opts, ...opts };
    state.attached = state.attached || attached;
  }
  triggerStates.set(trigger, state);
  return state;
}

function wireInsideClick(state: MenuState): void {
  if (!state.opts.closeOnInsideClick || state.onMenuClick) return;
  state.onMenuClick = () => closeState(state, false);
  state.menu.addEventListener("click", state.onMenuClick);
}

/**
 * Imperative menu pair (Manage React, feed cards). The trigger
 * becomes the popover invoker; in fallback browsers its click
 * toggles the fixed menu. Returns the controller; destroy()
 * unmounts cleanly.
 */
export function attachMenu(
  trigger: HTMLElement,
  menu: HTMLElement,
  opts: MenuOptions = {},
): MenuController {
  installOverlay();
  const pop = menu as PopoverEl;
  if (!menu.id) menu.id = `cm-overlay-menu-${++menuSeq}`;
  menu.dataset.overlay = "menu";
  if (supportsPopover(pop)) {
    menu.setAttribute("popover", "auto");
    trigger.setAttribute("popovertarget", menu.id);
  }
  if (!trigger.getAttribute("aria-haspopup")) trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", menu.id);
  const state = stateFor(trigger, pop, opts, true);
  wireInsideClick(state);
  if (!supportsPopover(pop) && !state.onTriggerClick) {
    state.onTriggerClick = () => { state.open ? closeState(state, false) : openState(state); };
    trigger.addEventListener("click", state.onTriggerClick);
  }
  return {
    open: () => openState(state),
    close: (focusTrigger = false) => closeState(state, focusTrigger),
    toggle: () => { state.open ? closeState(state, false) : openState(state); },
    isOpen: () => state.open,
    refresh: () => state.update?.(),
    destroy: () => {
      closeState(state, false);
      if (state.onTriggerClick) trigger.removeEventListener("click", state.onTriggerClick);
      if (state.onMenuClick) menu.removeEventListener("click", state.onMenuClick);
      trigger.removeAttribute("popovertarget");
      states.delete(menu);
    },
  };
}

// --- Declarative delegation + tooltip (installed once) ---

const OVERLAY_CSS = [
  // Author display:flex on menu skins would otherwise override the
  // UA [popover]:not(:popover-open) hide rule and menus would sit
  // open in flow. Closed overlay menus are never displayed.
  '[data-overlay="menu"][popover]:not(:popover-open){display:none!important}',
  '[data-overlay="menu"][hidden]{display:none!important}',
  '[data-overlay="menu"]{margin:0;inset:auto}',
  ".cm-tooltip{position:fixed;inset:auto;margin:0;z-index:2147483000;max-width:min(260px,calc(100vw - 16px));padding:6px 10px;border:0;border-radius:8px;background:var(--color-text,#1c1917);color:var(--color-bg,#fbf9f5);font-size:12.5px;font-weight:600;line-height:1.35;pointer-events:none;box-shadow:0 8px 24px rgb(0 0 0/.22)}",
  ".cm-tooltip[popover]:not(:popover-open){display:none!important}",
  ".cm-tooltip[hidden]{display:none!important}",
].join("\n");

const TOOLTIP_SELECTOR = "[data-tooltip], [data-share-btn][aria-label]";

function declarativeState(menu: PopoverEl): MenuState | null {
  const existing = states.get(menu);
  if (existing) return existing;
  if (!menu.id) return null;
  const trigger = [...document.querySelectorAll<HTMLElement>("[popovertarget]")]
    .find((el) => el.getAttribute("popovertarget") === menu.id);
  if (!trigger) return null;
  const align = (menu.dataset.overlayAlign as OverlayAlign | undefined) ?? "end";
  const state = stateFor(trigger, menu, {
    align,
    gap: menu.dataset.overlayGap ? Number(menu.dataset.overlayGap) : undefined,
    skipPositionMedia: menu.dataset.overlaySkipPosition || undefined,
    focusFirst: menu.dataset.overlayFocusFirst === "1",
    closeOnInsideClick: menu.dataset.overlayCloseOnClick === "1",
  }, false);
  wireInsideClick(state);
  return state;
}

// Fase 3A menu keyboard (APG menu pattern, one owner): ArrowDown/
// ArrowUp wrap through the visible enabled items, Home/End jump,
// Tab closes without preventDefault (focus moves on naturally),
// ArrowDown/ArrowUp on the trigger opens and focuses first/last.
// Escape stays with escape-stack: exactly one layer per press.
function closestMenu(el: HTMLElement): PopoverEl | null {
  let node: HTMLElement | null = el;
  while (node) {
    if (node.dataset?.overlay === "menu"
        || node.getAttribute?.("data-overlay") === "menu")
      return node as PopoverEl;
    node = node.parentElement;
  }
  return null;
}

function menuItems(menu: HTMLElement): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  return [...menu.querySelectorAll<HTMLElement>(
    'button, a, [role="menuitem"]',
  )].filter((el) => {
    if (seen.has(el)) return false;
    seen.add(el);
    if (el.hidden || (el as HTMLButtonElement).disabled) return false;
    if (el.getAttribute("aria-disabled") === "true") return false;
    if (el.tagName === "A" && !el.getAttribute("href")
        && el.getAttribute("tabindex") === null) return false;
    let node: HTMLElement | null = el.parentElement;
    while (node && node !== menu) {
      if (node.hidden) return false;
      node = node.parentElement;
    }
    return true;
  });
}

function stateForTriggerEl(el: HTMLElement): MenuState | null {
  let node: HTMLElement | null = el;
  while (node) {
    const state = triggerStates.get(node);
    if (state) return state;
    node = node.parentElement;
  }
  const trigger = el.closest?.("[popovertarget]");
  if (trigger) {
    const menu = document.getElementById(
      trigger.getAttribute("popovertarget") ?? "") as PopoverEl | null;
    if (menu && (menu.dataset.overlay === "menu"
        || menu.getAttribute("data-overlay") === "menu"))
      return declarativeState(menu);
  }
  return null;
}

function installMenus(): void {
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key;
    if (!["ArrowDown", "ArrowUp", "Home", "End", "Tab"].includes(key)) return;
    const target = e.target as HTMLElement;
    if (!target || typeof target.closest !== "function") return;
    // Text fields keep their own keys (search/composer in a popover
    // is not a menu item).
    if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
        || target.isContentEditable) return;
    const menuEl = closestMenu(target);
    const openMenu = menuEl
      && (states.get(menuEl)?.open || menuEl.dataset.overlayOpen === "1")
      ? menuEl : null;
    if (openMenu) {
      if (key === "Tab") {
        const state = states.get(openMenu);
        if (state) closeState(state, false);
        else closeMenu(openMenu);
        return; // no preventDefault: focus moves on naturally
      }
      const items = menuItems(openMenu);
      if (!items.length) return;
      e.preventDefault();
      const byTarget = items.indexOf(target);
      const current = byTarget >= 0 ? byTarget
        : items.indexOf(document.activeElement as HTMLElement);
      const next = key === "Home" ? items[0]
        : key === "End" ? items[items.length - 1]
        : key === "ArrowDown" ? items[(current + 1) % items.length]
        : items[current <= 0 ? items.length - 1 : current - 1];
      next?.focus({ preventScroll: true });
      return;
    }
    const state = stateForTriggerEl(target);
    if (!state) return;
    if (key === "Tab") {
      if (state.open) closeState(state, false);
      return;
    }
    if (key !== "ArrowDown" && key !== "ArrowUp") return;
    e.preventDefault();
    openState(state);
    const items = menuItems(state.menu);
    const focusTarget = key === "ArrowDown"
      ? items[0] : items[items.length - 1];
    focusTarget?.focus({ preventScroll: true });
    // Fase 3E smoke found focus staying on the trigger when the
    // popover had just entered the top layer; re-focus next frame
    // if the first attempt did not land (menu still open).
    if (typeof requestAnimationFrame === "function")
      requestAnimationFrame(() => {
      if (state.open && document.activeElement !== focusTarget)
        focusTarget?.focus({ preventScroll: true });
      });
  });
  // Native popover toggle (capture: toggle does not bubble).
  document.addEventListener("toggle", (e) => {
    const menu = e.target as PopoverEl;
    if (!menu.dataset || menu.dataset.overlay !== "menu") return;
    if ((e as Event & { __cmOverlaySynced?: boolean }).__cmOverlaySynced) return;
    const state = declarativeState(menu);
    if (!state) return;
    const open = (e as Event & { newState?: string }).newState === "open";
    syncOpen(state, open);
  }, true);
  // Fallback toggle: declarative triggers have no native invoker
  // behaviour without the Popover API, so the click toggles here.
  document.addEventListener("click", (e) => {
    const trigger = (e.target as HTMLElement).closest?.<HTMLElement>("[popovertarget]");
    if (!trigger) return;
    const menu = document.getElementById(trigger.getAttribute("popovertarget") ?? "") as PopoverEl | null;
    if (!menu || menu.dataset.overlay !== "menu" || supportsPopover(menu)) return;
    const state = declarativeState(menu);
    if (!state || state.attached) return;
    state.open ? closeState(state, false) : openState(state);
  });
  // Outside pointerdown closes in both modes (native light-dismiss
  // is the popover path's own; this keeps fallback identical and
  // closes before the outside click's action runs). The trigger is
  // inside for this check, so invoker toggling never fights it.
  // ClientRouter swap discards the old DOM: close every open menu
  // first so no Escape registration or autoUpdate outlives it.
  document.addEventListener("astro:before-swap", () => {
    for (const state of [...openStates]) closeState(state, false);
  });
  document.addEventListener("pointerdown", (e) => {
    const target = e.target as Node;
    for (const state of [...openStates]) {
      if (!state.menu.contains(target) && !state.trigger.contains(target)) {
        closeState(state, false);
      }
    }
  });
}

let tipEl: PopoverEl | null = null;

function installTooltipDelegation(): void {
  const tip = document.createElement("div") as PopoverEl;
  tipEl = tip;
  tip.className = "cm-tooltip";
  tip.id = "cm-tooltip";
  tip.setAttribute("role", "tooltip");
  if (supportsPopover(tip)) tip.setAttribute("popover", "manual");
  tip.hidden = true;
  // Body is the host, always: the manual popover paints in the top
  // layer above any modal dialog. The tip is never moved into a
  // dialog (that was the old system's coordinate-space bug).
  document.body.appendChild(tip);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let current: HTMLElement | null = null;
  let popEscape: (() => void) | null = null;
  let stopAutoUpdate: (() => void) | null = null;

  const hide = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    current?.removeAttribute("aria-describedby");
    current = null;
    popEscape?.(); popEscape = null;
    stopAutoUpdate?.(); stopAutoUpdate = null;
    if (supportsPopover(tip)) {
      try { tip.hidePopover!(); } catch { /* not showing */ }
    }
    tip.hidden = true;
  };
  const show = (el: HTMLElement) => {
    const text = el.dataset.tooltip || el.getAttribute("aria-label") || "";
    if (!text || !el.isConnected) return;
    current = el;
    tip.textContent = text;
    tip.hidden = false;
    tip.style.visibility = "hidden";
    if (supportsPopover(tip)) {
      try { tip.showPopover!(); } catch { /* already showing */ }
    }
    const update = () => {
      if (!el.isConnected) { hide(); return; }
      tip.style.position = "fixed";
      tip.style.right = "auto";
      tip.style.bottom = "auto";
      tip.style.margin = "0";
      void computePosition(el, tip, {
        strategy: "fixed",
        placement: "top",
        middleware: [offset(8), flip({ padding: 8 }), shift({ padding: 8 })],
      }).then(({ x, y }) => {
        if (current !== el) return;
        tip.style.left = `${x}px`;
        tip.style.top = `${y}px`;
        tip.style.visibility = "";
      }).catch(() => { tip.style.visibility = ""; });
    };
    stopAutoUpdate?.();
    stopAutoUpdate = autoUpdate(el, tip, update);
    el.setAttribute("aria-describedby", tip.id);
    // Tooltip is the topmost layer while shown: one Escape hides
    // only the tip, the menu/dialog below keeps its own press.
    popEscape?.();
    popEscape = pushEscape(() => {
      if (!current) return false;
      hide();
    });
  };
  const arm = (el: HTMLElement) => {
    if (current === el && !tip.hidden) return;
    hide();
    current = el;
    timer = setTimeout(() => show(el), TOOLTIP_DELAY_MS);
  };
  document.addEventListener("pointerover", (e) => {
    if ((e as PointerEvent).pointerType === "touch") return;
    const el = (e.target as HTMLElement).closest?.<HTMLElement>(TOOLTIP_SELECTOR);
    if (el) arm(el);
  });
  document.addEventListener("pointerout", (e) => {
    const el = (e.target as HTMLElement).closest?.<HTMLElement>(TOOLTIP_SELECTOR);
    if (el && el === current
      && !el.contains((e as PointerEvent).relatedTarget as Node | null)) hide();
  });
  document.addEventListener("focusin", (e) => {
    const el = (e.target as HTMLElement).closest?.<HTMLElement>(TOOLTIP_SELECTOR);
    if (el) arm(el);
  });
  document.addEventListener("focusout", (e) => {
    const el = (e.target as HTMLElement).closest?.<HTMLElement>(TOOLTIP_SELECTOR);
    if (el && el === current) hide();
  });
  document.addEventListener("click", hide, true);
  document.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
  document.addEventListener("astro:before-swap", hide);
}

/** Install the one overlay system: menu delegation + tooltips +
 *  the one style block. Idempotent; every surface may call it. */
export function installOverlay(): void {
  // Listeners bind once; the style block and tooltip element live
  // in head/body, which ClientRouter swap replaces — re-ensure
  // them on every call (layout calls this on each page load).
  if (!document.getElementById("cm-overlay-css")) {
    const style = document.createElement("style");
    style.id = "cm-overlay-css";
    style.textContent = OVERLAY_CSS;
    document.head.appendChild(style);
  }
  if (tipEl && !tipEl.isConnected) document.body.appendChild(tipEl);
  const w = window as unknown as { __cmOverlayBound?: boolean };
  if (w.__cmOverlayBound) return;
  w.__cmOverlayBound = true;
  installMenus();
  installTooltipDelegation();
}
