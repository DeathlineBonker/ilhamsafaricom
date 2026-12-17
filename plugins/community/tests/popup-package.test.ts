// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { postCardClickAction } from "../src/postcard-actions";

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
