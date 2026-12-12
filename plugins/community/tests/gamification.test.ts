// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { directoryRoleLabel, isDirectoryAdmin, levelForPoints, levelTitle, pointsToNextLevel, questInputSchema } from "../src/rules";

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

describe("directory admin label (Skool parity B)", () => {
  test("owner wins over staff role", () => {
    expect(directoryRoleLabel(1, 50)).toBe("(Owner)");
    expect(directoryRoleLabel(1, 0)).toBe("(Owner)");
  });
  test("staff role >= 20 is Admin, member is unlabeled", () => {
    expect(directoryRoleLabel(0, 20)).toBe("(Admin)");
    expect(directoryRoleLabel(0, 50)).toBe("(Admin)");
    expect(directoryRoleLabel(0, 10)).toBeNull();
    expect(directoryRoleLabel(0, 0)).toBeNull();
  });
  test("admins filter membership", () => {
    expect(isDirectoryAdmin(1, 0)).toBe(true);
    expect(isDirectoryAdmin(0, 20)).toBe(true);
    expect(isDirectoryAdmin(0, 10)).toBe(false);
  });
});
