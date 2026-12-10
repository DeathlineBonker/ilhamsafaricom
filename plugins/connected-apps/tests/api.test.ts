// Owner-run in CI (bun test). Connected apps API input validation.
// @ts-ignore - bun:test types are provided by the Bun runtime in CI.
import { describe, expect, test } from "bun:test";
import {
  asLabels,
  validateRenameInput,
  validateRevokeAllInput,
  validateRevokeInput,
} from "../src/api";

const id = "n4bQgYhMfWWaL-gx";

describe("asLabels", () => {
  test("keeps only string values", () => {
    expect(asLabels({ [id]: "Lovable, workspace LeadHunt", bad: 42 })).toEqual({
      [id]: "Lovable, workspace LeadHunt",
    });
  });
  test("unknown shapes become empty", () => {
    expect(asLabels(null)).toEqual({});
    expect(asLabels("labels")).toEqual({});
    expect(asLabels([id])).toEqual({});
  });
});

describe("validateRenameInput", () => {
  test("accepts a trimmed label", () => {
    expect(validateRenameInput({ id, label: "  Lovable  " })).toEqual({
      ok: true,
      value: { id, label: "Lovable" },
    });
  });
  test("rejects a bad id, an empty label and a non-object body", () => {
    expect(validateRenameInput({ id: "short", label: "Lovable" }).ok).toBe(false);
    expect(validateRenameInput({ id, label: "   " }).ok).toBe(false);
    expect(validateRenameInput({ id, label: "x".repeat(81) }).ok).toBe(false);
    expect(validateRenameInput(null).ok).toBe(false);
    expect(validateRenameInput("rename").ok).toBe(false);
  });
});

describe("validateRevokeInput", () => {
  test("accepts a client connection and an EmDash CLI connection", () => {
    expect(validateRevokeInput({ id, userId: "u1", clientId: "lovable" })).toEqual({
      ok: true,
      value: { id, userId: "u1", clientId: "lovable" },
    });
    expect(validateRevokeInput({ id, userId: "u1", clientId: null })).toEqual({
      ok: true,
      value: { id, userId: "u1", clientId: null },
    });
  });
  test("rejects a bad id, a missing user and a bad client id", () => {
    expect(validateRevokeInput({ id: "short", userId: "u1", clientId: "lovable" }).ok).toBe(false);
    expect(validateRevokeInput({ id, userId: "  ", clientId: "lovable" }).ok).toBe(false);
    expect(validateRevokeInput({ id, userId: "u1" }).ok).toBe(false);
    expect(validateRevokeInput({ id, userId: "u1", clientId: 42 }).ok).toBe(false);
    expect(validateRevokeInput({ id, userId: "u1", clientId: "x".repeat(201) }).ok).toBe(false);
    expect(validateRevokeInput(null).ok).toBe(false);
  });
});

describe("validateRevokeAllInput", () => {
  test("accepts client ids and de-duplicates them", () => {
    expect(validateRevokeAllInput({ clientIds: ["ws-a", null, "ws-a"] })).toEqual({
      ok: true,
      value: { clientIds: ["ws-a", null] },
    });
  });
  test("rejects an empty list and non-list bodies", () => {
    expect(validateRevokeAllInput({ clientIds: [] }).ok).toBe(false);
    expect(validateRevokeAllInput({ clientIds: "ws-a" }).ok).toBe(false);
    expect(validateRevokeAllInput({}).ok).toBe(false);
    expect(validateRevokeAllInput(null).ok).toBe(false);
  });
});
