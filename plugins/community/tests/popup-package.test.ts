// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { postCardClickAction } from "../src/postcard-actions";
import { slashPlacement } from "../src/wysiwyg";

describe("postCardClickAction", () => {
  test("plain card click opens the post", () => {
    expect(postCardClickAction({ interactive: false, hasSelection: false, modifier: false }))
      .toBe("open");
  });

  test("nested interactive elements keep their own action", () => {
    // like / share / author / category / menu are links or buttons.
    expect(postCardClickAction({ interactive: true, hasSelection: false, modifier: false }))
      .toBe("ignore");
    expect(postCardClickAction({ interactive: true, hasSelection: false, modifier: true }))
      .toBe("ignore");
  });

  test("selecting card text does not navigate", () => {
    expect(postCardClickAction({ interactive: false, hasSelection: true, modifier: false }))
      .toBe("ignore");
  });

  test("modifier click opens a new tab", () => {
    expect(postCardClickAction({ interactive: false, hasSelection: false, modifier: true }))
      .toBe("new-tab");
  });
});

describe("slashPlacement", () => {
  test("room above keeps the popup above the input", () => {
    expect(slashPlacement(400, 200, 200)).toBe("above");
  });

  test("composer near the top flips below", () => {
    expect(slashPlacement(80, 600, 200)).toBe("below");
  });

  test("exact fit above stays above", () => {
    expect(slashPlacement(206, 600, 200)).toBe("above");
  });

  test("neither side fits: stays on the roomier side (above)", () => {
    expect(slashPlacement(150, 100, 200)).toBe("above");
    expect(slashPlacement(100, 150, 200)).toBe("below");
  });
});
