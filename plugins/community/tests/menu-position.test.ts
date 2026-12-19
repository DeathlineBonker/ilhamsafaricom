// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { clampMenuPosition } from "../src/menu-position";
import { TOOLTIP_DELAY_MS, tooltipPosition } from "../src/tooltip";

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
