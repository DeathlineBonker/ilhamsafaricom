// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  autoJoinAllowed, canReadInside, canReadPublic, checkoutAllowed, writeAllowed,
} from "../src/rules";

// P0 security authz: the pure gate decisions every page/write relies on.
const pub = { visibility: "public", join_mode: "open" };
const priv = { visibility: "private", join_mode: "open" };
const invite = { visibility: "public", join_mode: "invite" };
const member = { role: 10 };
const staff = { role: 50 };

describe("P0-1 private/invite gate", () => {
  test("auto-join only for public+open", () => {
    expect(autoJoinAllowed(pub)).toBe(true);
    expect(autoJoinAllowed(priv)).toBe(false);
    expect(autoJoinAllowed(invite)).toBe(false);
    expect(autoJoinAllowed({ visibility: "private", join_mode: "invite" })).toBe(false);
  });
  test("private read needs active membership, not just login", () => {
    expect(canReadPublic(priv, member, null)).toBe(false);
    expect(canReadInside(priv, member, null)).toBe(false);
    expect(canReadPublic(priv, member, "active")).toBe(true);
    expect(canReadInside(priv, null, null)).toBe(false);
    expect(canReadInside(priv, staff, null)).toBe(true);
  });
  test("invite-only inside tabs need active membership", () => {
    expect(canReadInside(invite, member, null)).toBe(false);
    expect(canReadInside(invite, member, "active")).toBe(true);
    // Public feed/about of an invite-join community stays readable.
    expect(canReadPublic(invite, null, null)).toBe(true);
  });
  test("banned/left read nothing, even public", () => {
    for (const status of ["banned", "left"]) {
      expect(canReadPublic(pub, member, status)).toBe(false);
      expect(canReadInside(pub, member, status)).toBe(false);
      expect(canReadInside(priv, member, status)).toBe(false);
    }
  });
  test("public+open unchanged for visitor and member", () => {
    expect(canReadPublic(pub, null, null)).toBe(true);
    expect(canReadInside(pub, null, null)).toBe(true);
    expect(canReadInside(pub, member, "active")).toBe(true);
  });
});

describe("P0-3 write gate", () => {
  test("only active members (or staff) write", () => {
    expect(writeAllowed(10, "active")).toBe(true);
    expect(writeAllowed(10, "banned")).toBe(false);
    expect(writeAllowed(10, "left")).toBe(false);
    expect(writeAllowed(10, null)).toBe(false);
    expect(writeAllowed(20, null)).toBe(true);
  });
});

describe("checkout plan changes", () => {
  test("renew, upgrade, and scheduled downgrade allowed; standard is free", () => {
    expect(checkoutAllowed("standard", "premium")).toBe(true);
    expect(checkoutAllowed("standard", "vip")).toBe(true);
    expect(checkoutAllowed("premium", "vip")).toBe(true);
    expect(checkoutAllowed("premium", "premium")).toBe(true); // renewal stacks
    expect(checkoutAllowed("vip", "premium")).toBe(true); // scheduled downgrade
    expect(checkoutAllowed("vip", "standard")).toBe(false);
    expect(checkoutAllowed("vip", "vip")).toBe(true);
  });
});
