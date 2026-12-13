// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { clampMenuPosition } from "../src/menu-position";

const vp = { width: 1280, height: 800 };
const menu = { width: 190, height: 300 };

describe("clampMenuPosition", () => {
  test("share trigger at the left edge: menu opens rightward, never clipped left", () => {
    // Post detail / post card share button sits near x=20; the old
    // right:0 anchoring put the 190px menu at x=-100 (clipped).
    const pos = clampMenuPosition({ left: 20, right: 90, top: 200, bottom: 244 }, menu, vp, "start");
    expect(pos.left).toBe(20);
    expect(pos.top).toBe(250);
  });

  test("rail share trigger inside the right column stays inside the card/viewport", () => {
    const pos = clampMenuPosition({ left: 940, right: 1080, top: 300, bottom: 344 }, menu, vp, "start");
    expect(pos.left).toBe(940);
    expect(pos.left + menu.width).toBeLessThanOrEqual(vp.width - 12);
  });

  test("post card menu aligns to the trigger's right edge", () => {
    const pos = clampMenuPosition({ left: 760, right: 800, top: 100, bottom: 140 }, { width: 150, height: 160 }, vp, "end");
    expect(pos.left).toBe(650);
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
    const pos = clampMenuPosition({ left: 20, right: 90, top: 700, bottom: 744 }, menu, vp, "start");
    expect(pos.top).toBe(700 - 6 - menu.height);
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
