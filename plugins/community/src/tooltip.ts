// One tooltip for every icon-only member control (Batch A):
// attach, send, bell, share, menu, like. Delegated on
// [data-tooltip]; the share button's component lives outside this
// batch and carries its label as aria-label with no title=, so it
// joins through the same door instead of growing a second system.
// Short labels only — long explanations stay visible text.
// Hover + keyboard focus, ~400ms delay, Escape/scroll/click close,
// never covering the control it names.
//
// A modal <dialog> lives in the browser top layer, above every
// body child whatever its z-index — a body-mounted tip is painted
// BEHIND the dialog, so attach/send/like inside post/composer
// dialogs never showed while the bell (outside) did. The one tip
// element therefore moves into the trigger's closest open dialog
// on show, and back to body for triggers outside any dialog.
// Position stays fixed in viewport coordinates either way.
export const TOOLTIP_DELAY_MS = 400;

/** Host the tip must live in to paint above its trigger: the
 *  closest open dialog, or null (caller uses document.body). */
export function tooltipHostFor(
  trigger: { closest: (selector: string) => Element | null },
): Element | null {
  return trigger.closest("dialog[open]");
}

const SELECTOR = "[data-tooltip], [data-share-btn][aria-label]";

/** Pure placement: centred above the trigger, flipped below when
 *  there is no room above, clamped inside the viewport with an
 *  8px gap so the tip never covers its control. */
export function tooltipPosition(
  trigger: { left: number; right: number; top: number; bottom: number },
  tip: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 8,
  margin = 8,
): { left: number; top: number } {
  const centred = (trigger.left + trigger.right) / 2 - tip.width / 2;
  const maxLeft = Math.max(margin, viewport.width - tip.width - margin);
  const left = Math.min(Math.max(centred, margin), maxLeft);
  const above = trigger.top - gap - tip.height;
  const top = above >= margin ? above : trigger.bottom + gap;
  return { left, top };
}

const CSS = `.cm-tooltip{position:fixed;z-index:2147483000;max-width:min(260px,calc(100vw - 16px));padding:6px 10px;border-radius:8px;background:var(--color-text,#1c1917);color:var(--color-bg,#fbf9f5);font-size:12.5px;font-weight:600;line-height:1.35;pointer-events:none;box-shadow:0 8px 24px rgb(0 0 0/.22)}`;

/** Bind once; delegation serves fragment-swapped controls too. */
export function installTooltips(): void {
  const w = window as unknown as { __cmTooltipBound?: boolean };
  if (w.__cmTooltipBound) return;
  w.__cmTooltipBound = true;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
  const tip = document.createElement("div");
  tip.className = "cm-tooltip";
  tip.id = "cm-tooltip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.appendChild(tip);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let current: HTMLElement | null = null;
  const hide = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    current?.removeAttribute("aria-describedby");
    current = null;
    tip.hidden = true;
  };
  const show = (el: HTMLElement) => {
    const text = el.dataset.tooltip || el.getAttribute("aria-label") || "";
    if (!text || !el.isConnected) return;
    current = el;
    const host = tooltipHostFor(el) ?? document.body;
    if (tip.parentElement !== host) host.appendChild(tip);
    tip.textContent = text;
    tip.hidden = false;
    // Measure at natural width: a tip left near the right edge by
    // the previous trigger would shrink-to-fit the remaining space.
    tip.style.left = "0px";
    tip.style.top = "0px";
    const pos = tooltipPosition(
      el.getBoundingClientRect(),
      { width: tip.offsetWidth, height: tip.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    tip.style.left = `${pos.left}px`;
    tip.style.top = `${pos.top}px`;
    el.setAttribute("aria-describedby", tip.id);
  };
  const arm = (el: HTMLElement) => {
    if (current === el && !tip.hidden) return;
    hide();
    current = el;
    timer = setTimeout(() => show(el), TOOLTIP_DELAY_MS);
  };
  document.addEventListener("pointerover", (e) => {
    if ((e as PointerEvent).pointerType === "touch") return;
    const el = (e.target as HTMLElement).closest?.<HTMLElement>(SELECTOR);
    if (el) arm(el);
  });
  document.addEventListener("pointerout", (e) => {
    const el = (e.target as HTMLElement).closest?.<HTMLElement>(SELECTOR);
    if (el && el === current
      && !el.contains((e as PointerEvent).relatedTarget as Node | null)) hide();
  });
  document.addEventListener("focusin", (e) => {
    const el = (e.target as HTMLElement).closest?.<HTMLElement>(SELECTOR);
    if (el) arm(el);
  });
  document.addEventListener("focusout", (e) => {
    const el = (e.target as HTMLElement).closest?.<HTMLElement>(SELECTOR);
    if (el && el === current) hide();
  });
  document.addEventListener("click", hide, true);
  document.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Escape") hide();
  }, true);
  document.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
}
