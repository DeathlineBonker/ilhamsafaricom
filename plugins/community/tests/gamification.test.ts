// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { levelForPoints, levelTitle, pointsToNextLevel, questInputSchema } from "../src/rules";

describe("levels", () => {
  test("thresholds 1-9", () => {
    expect(levelForPoints(0)).toBe(1);
    expect(levelForPoints(4)).toBe(1);
    expect(levelForPoints(5)).toBe(2);
    expect(levelForPoints(19)).toBe(2);
    expect(levelForPoints(20)).toBe(3);
    expect(levelForPoints(33014)).toBe(8);
    expect(levelForPoints(33015)).toBe(9);
    expect(levelForPoints(100000)).toBe(9);
  });
  test("points to next level", () => {
    expect(pointsToNextLevel(0)).toBe(5);
    expect(pointsToNextLevel(5)).toBe(15);
    expect(pointsToNextLevel(33015)).toBeNull();
  });
  test("level titles", () => {
    expect(levelTitle(1)).toBe("Footnote");
    expect(levelTitle(9)).toBe("Canon");
    expect(levelTitle(99)).toBe("Canon");
  });
  test("quest input validates points bounds", () => {
    expect(questInputSchema.parse({ action: "create", title: "Q", points: 10 }).points).toBe(10);
    expect(() => questInputSchema.parse({ action: "create", title: "Q", points: 0 })).toThrow();
  });
});
