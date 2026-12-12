// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { inviteExpiresAt, inviteUsable } from "../src/rules";

const base = { status: "active", uses: 0, max_uses: 1, email: null };
describe("inviteUsable", () => {
  test("active link invite works", () => {
    expect(inviteUsable(base, "a@b.com")).toBe(true);
  });
  test("revoked and exhausted fail", () => {
    expect(inviteUsable({ ...base, status: "revoked" }, "a@b.com")).toBe(false);
    expect(inviteUsable({ ...base, uses: 1 }, "a@b.com")).toBe(false);
  });
  test("email-bound invite only for that email", () => {
    const inv = { ...base, email: "x@y.com" };
    expect(inviteUsable(inv, "X@y.com")).toBe(true);
    expect(inviteUsable(inv, "other@y.com")).toBe(false);
  });
});

describe("inviteExpiresAt", () => {
  const now = new Date("2026-12-12T00:00:00.000Z");
  test("omitted defaults to 30 days", () => {
    expect(inviteExpiresAt(undefined, now)).toBe("2027-01-11T00:00:00.000Z");
  });
  test("explicit 0 means never, explicit days honored", () => {
    expect(inviteExpiresAt(0, now)).toBeNull();
    expect(inviteExpiresAt(7, now)).toBe("2026-12-19T00:00:00.000Z");
  });
});
