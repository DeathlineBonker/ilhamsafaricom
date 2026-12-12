// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { movedOrder } from "../src/classroom";

describe("movedOrder", () => {
  test("moves down and up", () => {
    expect(movedOrder(["a", "b", "c"], "a", "down")).toEqual(["b", "a", "c"]);
    expect(movedOrder(["a", "b", "c"], "c", "up")).toEqual(["a", "c", "b"]);
  });
  test("edges stay put", () => {
    expect(movedOrder(["a", "b"], "a", "up")).toEqual(["a", "b"]);
    expect(movedOrder(["a", "b"], "b", "down")).toEqual(["a", "b"]);
    expect(movedOrder(["a"], "missing", "down")).toEqual(["a"]);
  });
});
