// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { clampMenuPosition, placeMenu } from "../src/menu-position";
import { TOOLTIP_DELAY_MS, tooltipHostFor, tooltipPosition } from "../src/tooltip";

const vp = { width: 1280, height: 800 };
const menu = { width: 190, height: 300 };

describe("clampMenuPosition", () => {
  test("share trigger at the left edge: menu opens rightward, never clipped left", () => {
    // Post detail / post card share button sits near x=20; the old
    // right:0 anchoring put the 190px menu at x=-100 (clipped).
    const trigger = { left: 20, right: 90, top: 200, bottom: 244 };
    const pos = clampMenuPosition(trigger, menu, vp, "start");
    expect(pos.left).toBe(trigger.left);
    expect(pos.top).toBeGreaterThan(trigger.bottom);
  });

  test("rail share trigger inside the right column stays inside the card/viewport", () => {
    const pos = clampMenuPosition({ left: 940, right: 1080, top: 300, bottom: 344 }, menu, vp, "start");
    expect(pos.left).toBe(940);
    expect(pos.left + menu.width).toBeLessThanOrEqual(vp.width - 12);
  });

  test("post card menu aligns to the trigger's right edge", () => {
    const trigger = { left: 760, right: 800, top: 100, bottom: 140 };
    const pos = clampMenuPosition(trigger, { width: 150, height: 160 }, vp, "end");
    // End-aligned: popover right edge == trigger right edge.
    expect(pos.left + 150).toBe(trigger.right);
  });

  test("trigger near the right edge clamps left instead of overflowing", () => {
    const pos = clampMenuPosition({ left: 1200, right: 1260, top: 100, bottom: 144 }, menu, vp, "start");
    expect(pos.left).toBe(vp.width - menu.width - 12);
  });

  test("trigger partly offscreen left still clamps to the margin", () => {
    const pos = clampMenuPosition({ left: -40, right: 30, top: 100, bottom: 144 }, menu, vp, "end");
    expect(pos.left).toBe(12);
  });

  test("no room below flips the menu above the trigger", () => {
    const trigger = { left: 20, right: 90, top: 700, bottom: 744 };
    const pos = clampMenuPosition(trigger, menu, vp, "start");
    expect(pos.top + menu.height).toBeLessThan(trigger.top);
  });

  test("menu taller than the space either side clamps inside the viewport", () => {
    const pos = clampMenuPosition(
      { left: 20, right: 90, top: 380, bottom: 424 },
      { width: 190, height: 760 },
      vp,
      "start",
    );
    expect(pos.top).toBeGreaterThanOrEqual(12);
    expect(pos.top + 760).toBeLessThanOrEqual(vp.height - 12 + 1);
  });

  test("narrow viewport: menu wider than viewport minus margins pins to margin", () => {
    const pos = clampMenuPosition(
      { left: 14, right: 84, top: 100, bottom: 144 },
      { width: 340, height: 300 },
      { width: 360, height: 640 },
      "start",
    );
    expect(pos.left).toBe(12);
  });
});

describe("tooltipPosition (one tooltip system)", () => {
  const tip = { width: 120, height: 32 };
  test("delay is the short ~400ms hover/focus delay", () => {
    expect(TOOLTIP_DELAY_MS).toBeGreaterThanOrEqual(300);
    expect(TOOLTIP_DELAY_MS).toBeLessThanOrEqual(500);
  });
  test("centred above the trigger, never covering it", () => {
    const trigger = { left: 400, right: 444, top: 300, bottom: 344 };
    const pos = tooltipPosition(trigger, tip, vp);
    expect(pos.left + tip.width / 2).toBe((trigger.left + trigger.right) / 2);
    expect(pos.top + tip.height).toBeLessThan(trigger.top);
  });
  test("no room above flips below the trigger", () => {
    const trigger = { left: 400, right: 444, top: 10, bottom: 54 };
    const pos = tooltipPosition(trigger, tip, vp);
    expect(pos.top).toBeGreaterThan(trigger.bottom);
  });
  test("edge triggers clamp inside the viewport", () => {
    for (const trigger of [
      { left: 0, right: 44, top: 300, bottom: 344 },
      { left: vp.width - 44, right: vp.width, top: 300, bottom: 344 },
    ]) {
      const pos = tooltipPosition(trigger, tip, vp);
      expect(pos.left).toBeGreaterThanOrEqual(0);
      expect(pos.left + tip.width).toBeLessThanOrEqual(vp.width);
    }
  });
});

describe("clampMenuPosition inside a dialog (Batch A fix)", () => {
  // Post dialog on desktop: narrower than the viewport, clips at
  // its own right edge. Viewport-only clamping let labels run past
  // that edge; dialog bounds must win.
  const dialog = { left: 100, right: 700, top: 0, bottom: 800 };

  test("start-aligned menu never crosses the dialog's right edge", () => {
    const trigger = { left: 600, right: 644, top: 100, bottom: 144 };
    const pos = clampMenuPosition(trigger, menu, vp, "start", 6, 12, dialog);
    expect(pos.left + menu.width).toBeLessThanOrEqual(dialog.right - 12);
    // Without bounds the same menu fits the viewport and overflows
    // the dialog — the exact clipped-label bug.
    const unbounded = clampMenuPosition(trigger, menu, vp, "start");
    expect(unbounded.left + menu.width).toBeGreaterThan(dialog.right);
  });

  test("end-aligned menu at the dialog edge shifts left, labels whole", () => {
    const trigger = { left: 652, right: 696, top: 100, bottom: 144 };
    const pos = clampMenuPosition(trigger, menu, vp, "end", 6, 12, dialog);
    expect(pos.left + menu.width).toBe(dialog.right - 12);
  });

  test("menu never crosses the dialog's left edge either", () => {
    const trigger = { left: 104, right: 148, top: 100, bottom: 144 };
    const pos = clampMenuPosition(trigger, menu, vp, "start", 6, 12, dialog);
    expect(pos.left).toBeGreaterThanOrEqual(dialog.left + 12);
  });

  test("full-width phone dialog behaves like the viewport clamp", () => {
    const phone = { left: 0, right: 360, top: 0, bottom: 640 };
    const trigger = { left: 300, right: 344, top: 100, bottom: 144 };
    const pos = clampMenuPosition(
      trigger, { width: 190, height: 160 }, { width: 360, height: 640 },
      "end", 6, 12, phone,
    );
    expect(pos.left + 190).toBe(trigger.right);
  });
});

describe("placeMenu re-measures one frame after opening", () => {
  test("popover that grows after first measure is re-placed inside the dialog", () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const prevWindow = g.window;
    const prevRaf = g.requestAnimationFrame;
    let raf: (() => void) | null = null;
    g.window = { innerWidth: 1280, innerHeight: 800 };
    g.requestAnimationFrame = (cb: () => void) => { raf = cb; return 1; };
    try {
      let width = 150;
      const menuEl = {
        style: {} as Record<string, string>,
        isConnected: true,
        get offsetWidth() { return width; },
        get offsetHeight() { return 160; },
      };
      const dialogEl = {
        getBoundingClientRect: () => ({ left: 100, right: 700, top: 0, bottom: 800 }),
      };
      const trigger = {
        getBoundingClientRect: () => ({ left: 640, right: 684, top: 100, bottom: 144 }),
        closest: (s: string) => (s === "dialog[open]" ? dialogEl : null),
      };
      placeMenu(
        trigger as unknown as HTMLElement,
        menuEl as unknown as HTMLElement,
        "end",
      );
      // First measure: end-aligned to the trigger's right edge.
      expect(menuEl.style.left).toBe("534px");
      // CSS/fonts settle and the popover reaches its real width;
      // the next frame must re-place it, right edge still aligned
      // and inside the dialog, not drifting past it.
      width = 210;
      raf!();
      expect(menuEl.style.left).toBe("474px");
      expect(474 + width).toBeLessThanOrEqual(700 - 12);
    } finally {
      g.window = prevWindow;
      g.requestAnimationFrame = prevRaf;
    }
  });
});

describe("tooltipHostFor (tip joins the dialog top layer)", () => {
  test("trigger inside an open dialog hosts the tip in that dialog", () => {
    const dialog = { tagName: "DIALOG" } as unknown as Element;
    const trigger = {
      closest: (s: string) => (s === "dialog[open]" ? dialog : null),
    };
    expect(tooltipHostFor(trigger)).toBe(dialog);
  });

  test("trigger outside any dialog falls back to body (null host)", () => {
    const trigger = { closest: (_s: string) => null };
    expect(tooltipHostFor(trigger)).toBeNull();
  });

  test("a closed dialog does not host the tip", () => {
    // closest("dialog[open]") skips closed dialogs by selector;
    // the helper must ask for open ones only.
    const asked: string[] = [];
    const trigger = {
      closest: (s: string) => { asked.push(s); return null; },
    };
    expect(tooltipHostFor(trigger)).toBeNull();
    expect(asked).toEqual(["dialog[open]"]);
  });
});
