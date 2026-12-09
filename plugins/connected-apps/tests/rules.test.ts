// Owner-run in CI (bun test). Connected apps rules.
// @ts-ignore - bun:test types are provided by the Bun runtime in CI.
import { describe, expect, test } from "bun:test";
import {
  appGroups, bulkRevokeGroups, buildConnections, CLI_NAME, defaultLabel, findRefreshHash, groupByAccount,
  isValidConnectionId, mergeLabels, normalizeLabel, parseClientIds, refreshHashesForClient, revokeBody,
  type Connection, type TokenRow,
} from "../src/rules";

const now = new Date("2026-10-22T00:00:00Z");
const tok = (over: Partial<TokenRow>): TokenRow => ({
  token_hash: "h".repeat(64), token_type: "refresh", user_id: "u1", scopes: '["content:read"]', client_type: "mcp",
  client_id: "lovable", expires_at: "2026-11-22T00:00:00Z", refresh_token_hash: null, created_at: "2026-10-20T00:00:00Z", ...over,
});
const clients = [{ id: "lovable", name: "Lovable" }];
const users = [{ id: "u1", email: "owner@example.com" }];
const fiveWorkspaces = [1, 2, 3, 4, 5].map((n) => tok({ token_hash: `${n}`.repeat(64) }));
const conn = (over: Partial<Connection>): Connection => ({
  id: "1".repeat(16), userId: "u1", userEmail: "owner@example.com", clientId: "lovable", appName: "Lovable",
  scopes: ["content:read"], createdAt: "2026-10-20T00:00:00Z", lastRenewedAt: null,
  expiresAt: "2026-11-22T00:00:00Z", expired: false, ...over,
});

describe("connections", () => {
  test("five Lovable workspaces for one account are five connections", () =>
    expect(groupByAccount(buildConnections(fiveWorkspaces, clients, users, now))[0].connections.length).toBe(5));
  test("access rows are not connections", () =>
    expect(buildConnections([tok({}), tok({ token_hash: "a".repeat(64), token_type: "access", refresh_token_hash: "h".repeat(64) })], clients, users, now).length).toBe(1));
  test("sign-in without app is EmDash CLI", () => expect(buildConnections([tok({ client_id: null })], clients, users, now)[0].appName).toBe(CLI_NAME));
  test("past expiry is expired", () => expect(buildConnections([tok({ expires_at: "2026-10-01T00:00:00Z" })], clients, users, now)[0].expired).toBe(true));
});

describe("revoke matching", () => {
  test("revoke needs matching id, account and app", () => {
    expect(findRefreshHash(fiveWorkspaces, "1".repeat(16), "u1", "lovable")).toBe("1".repeat(64));
    expect(findRefreshHash(fiveWorkspaces, "1".repeat(16), "u2", "lovable")).toBeNull();
  });
  test("revoke all for app covers every connection of that app", () =>
    expect(refreshHashesForClient([...fiveWorkspaces, tok({ token_hash: "z".repeat(64), client_id: null })], "lovable").length).toBe(5));
});

describe("labels", () => {
  test("label id must be 16 base64url characters, like a real token-hash prefix", () => {
    expect(isValidConnectionId("n4bQgYhMfWWaL-gx")).toBe(true); // real hash shape: uppercase, "-"
    expect(isValidConnectionId("A_b9xZ2kQ7mWpL-1")).toBe(true);
    expect(isValidConnectionId("short")).toBe(false);
    expect(isValidConnectionId("x".repeat(17))).toBe(false);
    expect(isValidConnectionId("n4bQgYhMfWWaL-g+")).toBe(false); // "+" is not base64url
    expect(isValidConnectionId(undefined)).toBe(false);
  });
  test("label is trimmed, 1 to 80 characters", () => {
    expect(normalizeLabel("  Lovable, workspace LeadHunt ")).toBe("Lovable, workspace LeadHunt");
    expect(normalizeLabel("   ")).toBeNull();
    expect(normalizeLabel("x".repeat(81))).toBeNull();
    expect(normalizeLabel("x".repeat(80))).toBe("x".repeat(80));
    expect(normalizeLabel(42)).toBeNull();
  });
  test("merge attaches saved labels and ignores unknown ids", () => {
    const merged = mergeLabels([conn({}), conn({ id: "2".repeat(16) })], { [ "1".repeat(16) ]: "Lovable, workspace LeadHunt" });
    expect(merged[0].label).toBe("Lovable, workspace LeadHunt");
    expect(merged[1].label).toBeUndefined();
  });
  test("default label is human-readable from the connect date", () => {
    expect(defaultLabel(conn({}))).toBe("Connected 20 Oct 2026");
    expect(defaultLabel(conn({ createdAt: null }))).toBe("Connected unknown date");
  });
  test("revoke body uses the saved name and always the connect date", () => {
    const body = revokeBody({ ...conn({}), label: "Lovable, workspace LeadHunt" });
    expect(body).toContain("Lovable, workspace LeadHunt");
    expect(body).toContain("Connected 20 Oct 2026");
    expect(body).toContain("owner@example.com");
    expect(body).not.toContain("—");
  });
  test("revoke body falls back to the connect date when unnamed", () => {
    expect(revokeBody({ ...conn({}) })).toContain("Connected 20 Oct 2026");
    expect(revokeBody({ ...conn({ createdAt: null }) })).toContain("Connected unknown date");
  });
  test("apps group by name, so one workspace per client still gives one group", () => {
    const groups = appGroups([
      conn({ clientId: "ws-a" }), conn({ id: "3".repeat(16), clientId: "ws-b" }), conn({ id: "4".repeat(16), clientId: "ws-c" }),
      conn({ id: "2".repeat(16), clientId: null, appName: CLI_NAME }),
    ]);
    expect(groups).toEqual([
      { appName: CLI_NAME, clientIds: [null], count: 1 },
      { appName: "Lovable", clientIds: ["ws-a", "ws-b", "ws-c"], count: 3 },
    ]);
  });
  test("revoke all appears only for apps with two or more connections", () => {
    expect(bulkRevokeGroups([conn({ clientId: "ws-a" })])).toEqual([]);
    expect(bulkRevokeGroups([conn({ clientId: "ws-a" }), conn({ id: "3".repeat(16), clientId: "ws-b" })]).map((g) => g.count)).toEqual([2]);
  });
  test("client id lists are validated", () => {
    expect(parseClientIds(["a", null, "a"])).toEqual(["a", null]);
    expect(parseClientIds([])).toBeNull();
    expect(parseClientIds("a")).toBeNull();
    expect(parseClientIds([5])).toBeNull();
  });
});
