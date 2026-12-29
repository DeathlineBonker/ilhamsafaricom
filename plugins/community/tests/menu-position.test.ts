// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";

// O1 overlay behaviour (replaces the old menu-position/tooltip unit
// pins): one popover system for menus + tooltip. Behaviour, not
// source text: popover top-layer attributes, Floating UI flip/shift
// requested and applied at edges, Escape closes exactly one layer
// (tooltip/menu before dialog), outside pointerdown closes, the
// tooltip host is body — never the dialog — and the no-popover
// fallback toggles the same fixed element.

const computeCalls: any[] = [];

mock.module("@floating-ui/dom", () => ({
  offset: (value: number) => ({ name: "offset", options: value }),
  flip: (options: unknown) => ({ name: "flip", options }),
  shift: (options: unknown) => ({ name: "shift", options }),
  // Minimal stand-in for Floating UI geometry in a 1280x800
  // viewport: end/start alignment, flip when the preferred side
  // has no room, shift-clamp inside a 12px margin.
  computePosition: async (trigger: any, menu: any, opts: any) => {
    computeCalls.push(opts);
    const t = trigger.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    const gap = opts.middleware[0].options;
    let placement = opts.placement as string;
    let x = placement.endsWith("end")
      ? t.right - mw
      : placement.endsWith("start")
        ? t.left
        : t.left + t.width / 2 - mw / 2;
    let y = placement.startsWith("bottom") ? t.bottom + gap : t.top - gap - mh;
    if (placement.startsWith("bottom") && y + mh > 800) {
      placement = placement.replace("bottom", "top");
      y = t.top - gap - mh;
    }
    if (placement.startsWith("top") && y < 0) {
      placement = placement.replace("top", "bottom");
      y = t.bottom + gap;
    }
    x = Math.min(Math.max(x, 12), 1280 - mw - 12);
    y = Math.min(Math.max(y, 12), 800 - mh - 12);
    return { x, y, placement };
  },
  autoUpdate: (_t: unknown, _m: unknown, update: () => void) => {
    update();
    return () => {};
  },
}));

type Handler = (e: any) => void;

class FakeEl {
  tagName: string;
  children: FakeEl[] = [];
  parentElement: FakeEl | null = null;
  listeners = new Map<string, Set<Handler>>();
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  className = "";
  id = "";
  hidden = false;
  isConnected = true;
  focused = false;
  textContent = "";
  rect = { left: 0, right: 44, top: 0, bottom: 44, width: 44, height: 44 };
  offsetWidth = 190;
  offsetHeight = 160;
  popoverOpen = false;
  showPopoverCalls = 0;
  constructor(tag = "div", popoverSupported = true) {
    this.tagName = tag.toUpperCase();
    if (!popoverSupported) {
      (this as any).showPopover = undefined;
      (this as any).hidePopover = undefined;
    }
  }
  showPopover() {
    this.showPopoverCalls++;
    this.popoverOpen = true;
    this.dispatch("toggle", { newState: "open" });
  }
  hidePopover() {
    this.popoverOpen = false;
    this.dispatch("toggle", { newState: "closed" });
  }
  get classList() {
    const self = this;
    return {
      contains: (c: string) => self.className.split(/\s+/).includes(c),
      add: (c: string) => { self.className = `${self.className} ${c}`.trim(); },
      remove: (c: string) => {
        self.className = self.className.split(/\s+/).filter((x) => x !== c).join(" ");
      },
    };
  }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  removeAttribute(name: string) { this.attrs.delete(name); }
  appendChild(child: FakeEl) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (this.parentElement) {
      this.parentElement.children =
        this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
    this.isConnected = false;
  }
  contains(node: any): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  matchesOne(sel: string): boolean {
    sel = sel.trim();
    const attr = sel.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (attr) {
      if (attr[1] === "data-tooltip") return !!this.dataset.tooltip;
      if (attr[1] === "data-share-btn") return "shareBtn" in this.dataset;
      const v = this.getAttribute(attr[1]);
      return attr[2] === undefined ? v !== null : v === attr[2];
    }
    if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }
  closest(sel: string): FakeEl | null {
    let el: FakeEl | null = this;
    while (el) {
      if (sel.split(",").some((part) => el!.matchesOne(part))) return el;
      el = el.parentElement;
    }
    return null;
  }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (el: FakeEl) => {
      for (const child of el.children) {
        if (sel.split(",").some((part) => child.matchesOne(part))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): FakeEl | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  addEventListener(type: string, fn: Handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Handler) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, e: any = {}) {
    if (!e.type) e.type = type;
    if (!e.target) { try { e.target = this; } catch { /* real Event */ } }
    e.preventDefault ??= () => { e.defaultPrevented = true; };
    e.stopPropagation ??= () => { e.propagationStopped = true; };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e);
    // Bubble to document (capture listeners live there too in this
    // fake; overlay handlers check target, so order is safe).
    if (this !== (globalThis as any).document && !e.propagationStopped) {
      (globalThis as any).document.dispatch(type, e);
    }
    return e;
  }
  dispatchEvent(e: any) {
    return this.dispatch(e.type, {
      type: e.type, target: this,
      newState: e.newState, __cmOverlaySynced: e.__cmOverlaySynced,
    });
  }
  focus() {
    this.focused = true;
    const doc = (globalThis as any).document;
    if (doc) doc.activeElement = this;
  }
  getBoundingClientRect() { return this.rect; }
}

const head = new FakeEl("head");
const body = new FakeEl("body");
const doc = new FakeEl("#document") as any;
doc.head = head;
doc.body = body;
doc.activeElement = null;
doc.createElement = (tag: string) => new FakeEl(tag);
doc.getElementById = (id: string) =>
  [...body.querySelectorAll("div"), ...body.querySelectorAll("button"),
   ...body.querySelectorAll("span")].find((el) => el.id === id) ?? null;
doc.querySelectorAll = (sel: string) => body.querySelectorAll(sel);
const win = new FakeEl("#window") as any;
win.innerWidth = 1280;
win.innerHeight = 800;
win.matchMedia = () => ({ matches: false });
(globalThis as any).document = doc;
(globalThis as any).window = win;

const {
  attachMenu, installOverlay, isMenuOpen, registerOverlayLayer, TOOLTIP_DELAY_MS,
} = await import("../src/overlay");

const escape = () => doc.dispatch("keydown", { key: "Escape" });
const tick = () => new Promise((r) => setTimeout(r, 0));

function makePair(opts: { popover?: boolean; rect?: Partial<FakeEl["rect"]> } = {}) {
  const wrap = new FakeEl("span");
  const trigger = new FakeEl("button");
  trigger.rect = { ...trigger.rect, ...opts.rect };
  trigger.rect.width = trigger.rect.right - trigger.rect.left;
  trigger.rect.height = trigger.rect.bottom - trigger.rect.top;
  const menu = new FakeEl("div", opts.popover ?? true);
  menu.hidden = true;
  wrap.appendChild(trigger);
  wrap.appendChild(menu);
  body.appendChild(wrap);
  return { wrap, trigger, menu };
}

describe("overlay menus (popover top layer)", () => {
  test("attach wires invoker + popover=auto, open syncs aria and positions end-aligned", async () => {
    installOverlay();
    const { trigger, menu } = makePair({ rect: { left: 600, right: 644, top: 100, bottom: 144 } });
    const seen: boolean[] = [];
    const ctl = attachMenu(trigger as any, menu as any, {
      align: "end", onToggle: (open) => seen.push(open),
    });
    expect(menu.getAttribute("popover")).toBe("auto");
    expect(trigger.getAttribute("popovertarget")).toBe(menu.id);
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    ctl.open();
    await tick();
    expect(menu.showPopoverCalls).toBe(1);
    expect(menu.hidden).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(isMenuOpen(menu as any)).toBe(true);
    // End-aligned: menu right edge == trigger right edge, below it.
    expect(menu.style.left).toBe(`${644 - 190}px`);
    expect(menu.style.top).toBe(`${144 + 6}px`);
    expect(menu.style.position).toBe("fixed");
    // Floating UI was asked for offset + flip + shift.
    const call = computeCalls[computeCalls.length - 1];
    expect(call.placement).toBe("bottom-end");
    expect(call.middleware.map((m: any) => m.name)).toEqual(["offset", "flip", "shift"]);

    ctl.close();
    expect(menu.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(seen).toEqual([true, false]);
    ctl.destroy();
  });

  test("edge trigger: flip above + shift inside viewport, labels whole", async () => {
    const { trigger, menu } = makePair({
      rect: { left: 1236, right: 1280, top: 700, bottom: 744 },
    });
    const ctl = attachMenu(trigger as any, menu as any, { align: "start" });
    ctl.open();
    await tick();
    // No room below -> above the trigger; start alignment shifted
    // left so the whole menu stays inside the viewport.
    expect(Number.parseInt(menu.style.top)).toBeLessThan(700);
    expect(Number.parseInt(menu.style.left) + 190).toBeLessThanOrEqual(1280 - 12);
    expect(Number.parseInt(menu.style.left)).toBeGreaterThanOrEqual(12);
    ctl.destroy();
  });

  test("Escape closes the menu only; the dialog layer keeps its press; focus returns", async () => {
    const { trigger, menu } = makePair();
    let dialogEscapes = 0;
    const popDialog = registerOverlayLayer(() => { dialogEscapes++; });
    const ctl = attachMenu(trigger as any, menu as any, { align: "end" });
    ctl.open();
    await tick();
    escape();
    expect(ctl.isOpen()).toBe(false);
    expect(dialogEscapes).toBe(0);
    expect(trigger.focused).toBe(true);
    escape();
    expect(dialogEscapes).toBe(1);
    popDialog();
    ctl.destroy();
  });

  test("outside pointerdown closes; inside and trigger pointerdown do not", async () => {
    const { trigger, menu } = makePair();
    const ctl = attachMenu(trigger as any, menu as any, {});
    ctl.open();
    await tick();
    doc.dispatch("pointerdown", { target: menu });
    expect(ctl.isOpen()).toBe(true);
    doc.dispatch("pointerdown", { target: trigger });
    expect(ctl.isOpen()).toBe(true);
    doc.dispatch("pointerdown", { target: body });
    expect(ctl.isOpen()).toBe(false);
    ctl.destroy();
  });

  test("opening a second menu closes the first (auto parity)", async () => {
    const a = makePair();
    const b = makePair();
    const ctlA = attachMenu(a.trigger as any, a.menu as any, {});
    const ctlB = attachMenu(b.trigger as any, b.menu as any, {});
    ctlA.open();
    await tick();
    ctlB.open();
    await tick();
    expect(ctlA.isOpen()).toBe(false);
    expect(ctlB.isOpen()).toBe(true);
    ctlA.destroy();
    ctlB.destroy();
  });

  test("no-popover fallback: same fixed element toggles via hidden + trigger click", async () => {
    const { trigger, menu } = makePair({ popover: false });
    const ctl = attachMenu(trigger as any, menu as any, { align: "end" });
    expect(menu.getAttribute("popover")).toBeNull();
    expect(trigger.getAttribute("popovertarget")).toBeNull();
    trigger.dispatch("click");
    await tick();
    expect(ctl.isOpen()).toBe(true);
    expect(menu.hidden).toBe(false);
    expect(menu.style.position).toBe("fixed");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    doc.dispatch("pointerdown", { target: body });
    expect(ctl.isOpen()).toBe(false);
    expect(menu.hidden).toBe(true);
    ctl.destroy();
  });
});

describe("overlay menu keyboard (Fase 3A)", () => {
  function makeMenu() {
    installOverlay();
    const { trigger, menu } = makePair();
    const items = ["One", "Two", "Three"].map((label) => {
      const item = new FakeEl("button");
      item.textContent = label;
      menu.appendChild(item);
      return item;
    });
    const hiddenItem = new FakeEl("button");
    hiddenItem.hidden = true;
    menu.appendChild(hiddenItem);
    const disabledItem = new FakeEl("button");
    (disabledItem as any).disabled = true;
    menu.appendChild(disabledItem);
    const ctl = attachMenu(trigger as any, menu as any, { align: "end" });
    return { trigger, menu, items, ctl };
  }
  const key = (el: FakeEl, k: string) => el.dispatch("keydown", { key: k });

  test("trigger ArrowDown opens + focuses first; arrows wrap; Home/End jump", async () => {
    const { trigger, items, ctl } = makeMenu();
    key(trigger, "ArrowDown");
    await tick();
    expect(ctl.isOpen()).toBe(true);
    expect(doc.activeElement).toBe(items[0]);
    key(items[0], "ArrowDown");
    expect(doc.activeElement).toBe(items[1]);
    key(items[1], "ArrowDown");
    expect(doc.activeElement).toBe(items[2]);
    key(items[2], "ArrowDown"); // wraps, skipping hidden/disabled
    expect(doc.activeElement).toBe(items[0]);
    key(items[0], "ArrowUp"); // wraps backwards
    expect(doc.activeElement).toBe(items[2]);
    key(items[2], "Home");
    expect(doc.activeElement).toBe(items[0]);
    key(items[0], "End");
    expect(doc.activeElement).toBe(items[2]);
    ctl.destroy();
  });

  test("trigger ArrowUp opens + focuses last item", async () => {
    const { trigger, items, ctl } = makeMenu();
    key(trigger, "ArrowUp");
    await tick();
    expect(ctl.isOpen()).toBe(true);
    expect(doc.activeElement).toBe(items[2]);
    ctl.destroy();
  });

  test("Tab closes without preventDefault; Escape closes one layer only", async () => {
    const { trigger, items, ctl } = makeMenu();
    let dialogEscapes = 0;
    const popDialog = registerOverlayLayer(() => { dialogEscapes++; });
    key(trigger, "ArrowDown");
    await tick();
    const tabEvent = key(items[0], "Tab");
    expect(tabEvent.defaultPrevented).toBeFalsy();
    expect(ctl.isOpen()).toBe(false);
    key(trigger, "ArrowDown");
    await tick();
    expect(ctl.isOpen()).toBe(true);
    escape();
    expect(ctl.isOpen()).toBe(false);
    expect(dialogEscapes).toBe(0);
    escape();
    expect(dialogEscapes).toBe(1);
    popDialog();
    ctl.destroy();
  });
});

describe("overlay tooltip (manual popover, body host)", () => {
  test("hover shows tip in body (never the dialog), Escape hides tip only", async () => {
    expect(TOOLTIP_DELAY_MS).toBeGreaterThanOrEqual(300);
    expect(TOOLTIP_DELAY_MS).toBeLessThanOrEqual(500);
    const dialog = new FakeEl("dialog");
    const trigger = new FakeEl("button");
    trigger.dataset.tooltip = "Attach";
    trigger.rect = { left: 400, right: 444, top: 300, bottom: 344, width: 44, height: 44 };
    dialog.appendChild(trigger);
    body.appendChild(dialog);
    let dialogEscapes = 0;
    const popDialog = registerOverlayLayer(() => { dialogEscapes++; });

    doc.dispatch("pointerover", { target: trigger, pointerType: "mouse" });
    await new Promise((r) => setTimeout(r, TOOLTIP_DELAY_MS + 60));
    const tip = body.children.find((c) => c.className === "cm-tooltip")!;
    expect(tip).toBeDefined();
    expect(tip.parentElement).toBe(body);
    expect(dialog.children.includes(tip)).toBe(false);
    expect(tip.getAttribute("popover")).toBe("manual");
    expect(tip.textContent).toBe("Attach");
    expect(tip.hidden).toBe(false);
    expect(trigger.getAttribute("aria-describedby")).toBe("cm-tooltip");
    // Above the trigger, centred, never covering it.
    expect(Number.parseInt(tip.style.top) + tip.offsetHeight).toBeLessThan(300);

    escape();
    expect(tip.hidden).toBe(true);
    expect(dialogEscapes).toBe(0);
    escape();
    expect(dialogEscapes).toBe(1);
    popDialog();
    dialog.remove();
  });

  test("focus shows, focusout hides; touch hover is ignored", async () => {
    const trigger = new FakeEl("button");
    trigger.dataset.tooltip = "Send";
    trigger.rect = { left: 100, right: 144, top: 100, bottom: 144, width: 44, height: 44 };
    body.appendChild(trigger);
    doc.dispatch("pointerover", { target: trigger, pointerType: "touch" });
    await new Promise((r) => setTimeout(r, TOOLTIP_DELAY_MS + 60));
    const tip = body.children.find((c) => c.className === "cm-tooltip")!;
    expect(tip.hidden).toBe(true);
    doc.dispatch("focusin", { target: trigger });
    await new Promise((r) => setTimeout(r, TOOLTIP_DELAY_MS + 60));
    expect(tip.hidden).toBe(false);
    doc.dispatch("focusout", { target: trigger });
    expect(tip.hidden).toBe(true);
    trigger.remove();
  });
});

describe("old systems deleted", () => {
  test("menu-position.ts and tooltip.ts no longer exist", () => {
    expect(existsSync(new URL("../src/menu-position.ts", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../src/tooltip.ts", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../src/overlay.ts", import.meta.url))).toBe(true);
  });
});
