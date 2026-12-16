// C2/C3 grep-contract: one purpose, one owner, guarded so bypasses
// cannot quietly regrow (audit sdq-inconsistency-audit-contract.md).
// Scope: plugins/community/src. Site pages under src/ still carry a
// few literals/raw role checks — counted in the C2/C3 report, not
// silently claimed clean here.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { canSetGate, canViewGates, capabilitiesFor } from "../src/admin-team";
import { formatIdr, tierRank } from "../src/constants";
import { eventInputSchema, isSafeUrl } from "../src/rules";

const SRC = new URL("../src/", import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(astro|ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const files = walk(SRC).map((p) => ({
  rel: relative(SRC, p),
  text: readFileSync(p, "utf8"),
}));

describe("inconsistency contract (C2/C3)", () => {
  test("no native alert()/window.confirm() in community src", () => {
    const codeOnly = (t: string) => t
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    const offenders = files
      .filter((f) => /\balert\s*\(|window\.confirm\s*\(/.test(codeOnly(f.text)))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  test("no literal community route outside constants/tests", () => {
    // constants.ts builds COMMUNITY_PATH from the slug; every other
    // file must import it. Zero allowlist — keep it that way.
    const offenders = files
      .filter((f) => f.rel !== "constants.ts" && f.text.includes("/community/sdq"))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  test("raw role>= only in admin-team/rules/guard + shrinking allowlist", () => {
    // Exact remaining counts (2026-12-16, after C2/C3 core). This test
    // fails on growth AND on an unrecorded shrink: fixing a bypass
    // means lowering its number here in the same change. Never raise.
    const ALLOWLIST: Record<string, number> = {
      "admin/MembersTab.tsx": 2,
      "admin/SettingsTab.tsx": 1,
      "email.ts": 1,
      "evasion.ts": 1,
      "feed.ts": 6,
      "gamification.ts": 2,
      "manage-nav.ts": 2,
      "mcp/tools.ts": 1,
      "members.ts": 2,
      "notifications.ts": 1,
      "referral.ts": 1,
      "schema.ts": 1,
      "store.ts": 5,
      "tiers.ts": 1,
    };
    const CANONICAL = new Set(["admin-team.ts", "rules.ts", "mcp/guard.ts"]);
    const pat = /\b(?:role|staff_role|staffRole)\b[^\n]{0,16}?>=\s*(?:10|20|50)\b/g;
    const actual: Record<string, number> = {};
    for (const f of files) {
      if (CANONICAL.has(f.rel)) continue;
      const n = f.text.match(pat)?.length ?? 0;
      if (n > 0) actual[f.rel] = n;
    }
    expect(actual).toEqual(ALLOWLIST);
  });

  test("tier rank + formatIdr defined once (constants), email copy pending", () => {
    const rankDefs = files
      .filter((f) => /TIER_RANK|const RANK =|standard: 0, premium: 1/.test(f.text))
      .map((f) => f.rel);
    // email.ts is another agent's file in this batch; its map equals
    // tierRank (free/unknown = 0) and must be deleted when touched.
    expect(rankDefs).toEqual(["email.ts"]);
    const idrDefs = files
      .filter((f) => /function formatIdr|const formatIdr/.test(f.text))
      .map((f) => f.rel);
    expect(idrDefs).toEqual(["constants.ts"]);
    expect([tierRank("standard"), tierRank("premium"), tierRank("vip"), tierRank("free")])
      .toEqual([0, 1, 2, 0]);
    expect(formatIdr(150123.6)).toBe("Rp150.124");
  });

  test("capability truth: owner sets gates, staff only views", () => {
    const actor = (role: number, isOwner = false) =>
      ({ userId: "u", role, isOwner, moderatorCategories: [] });
    expect(canSetGate(actor(20))).toBe(false);
    expect(canSetGate(actor(50))).toBe(false);
    expect(canSetGate(actor(10, true))).toBe(true);
    expect(canViewGates(actor(20))).toBe(true);
    expect(canViewGates(actor(10))).toBe(false);
    expect(capabilitiesFor(actor(50, true)))
      .toEqual({ canSetGate: true, canViewGates: true, canExportPii: true });
  });

  test("one isSafeUrl: weakest validators now reject protocol-relative/credentials", () => {
    expect(isSafeUrl("//evil.example/x")).toBe(false);
    expect(isSafeUrl("https://user:pass@evil.example/x")).toBe(false);
    expect(isSafeUrl("/api/community/media/a.png")).toBe(true);
    expect(isSafeUrl("https://example.com/x", { httpsOnly: true })).toBe(true);
    expect(isSafeUrl("http://example.com/x", { httpsOnly: true })).toBe(false);
    expect(isSafeUrl("/join", { httpsOnly: true })).toBe(false);
    const base = { action: "create", title: "T", starts_at: "2026-12-20T10:00", ends_at: "2026-12-20T11:00" };
    expect(() => eventInputSchema.parse({ ...base, cover_url: "//evil.example/x.png" })).toThrow();
    expect(() => eventInputSchema.parse({ ...base, join_url: "https://user:pass@evil.example" })).toThrow();
    expect(eventInputSchema.parse({ ...base, cover_url: "/media/x.png" }).cover_url).toBe("/media/x.png");
  });
});
