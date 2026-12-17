// Grep-contract: one purpose, one owner, guarded so bypasses cannot
// quietly regrow (audit sdq-inconsistency-audit-contract.md).
// D2 closed the allowlists: scope is plugins/community/src + site
// src/, zero raw role checks, zero slug literals, zero hardcoded
// member fetch outside member-api.ts. D6: dead columns stay dead.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { canModerateCategory, canSetGate, canViewGates, capabilitiesFor, isAdminActor, isModeratorActor, isStaffActor } from "../src/admin-team";
import { adminRoleSql, formatIdr, isAdminRole, isStaffRole, staffRoleSql, tierRank } from "../src/constants";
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
const SITE = new URL("../../../src/", import.meta.url).pathname;
const siteFiles = walk(SITE).map((p) => ({
  rel: relative(SITE, p),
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
    const offenders = [
      ...files.filter((f) => f.rel !== "constants.ts" && f.text.includes("/community/sdq"))
        .map((f) => f.rel),
      ...siteFiles.filter((f) => f.text.includes("/community/sdq"))
        .map((f) => `src/${f.rel}`),
    ];
    expect(offenders).toEqual([]);
  });

  test("zero raw role comparisons outside constants predicates (D2)", () => {
    // isStaffRole/isAdminRole (constants) + ActorContext predicates
    // (admin-team) + staffRoleSql/adminRoleSql are the only owners.
    // Two site API routes keep a local EmDash-admin constant (not a
    // community role): connected-apps/mailketing-settings.
    const pat = /\b(?:role|staff_role|staffRole)\b[^\n]{0,16}?(?:>=|<)\s*(?:10|20|50)\b/;
    const offenders = [
      ...files.filter((f) => f.rel !== "constants.ts" && pat.test(f.text)).map((f) => f.rel),
      ...siteFiles
        .filter((f) => !["pages/api/connected-apps.ts", "pages/api/mailketing-settings.ts"].includes(f.rel))
        .filter((f) => pat.test(f.text)).map((f) => `src/${f.rel}`),
    ];
    expect(offenders).toEqual([]);
    expect([isStaffRole(10), isStaffRole(20), isStaffRole(null), isAdminRole(20), isAdminRole(50)])
      .toEqual([false, true, false, false, true]);
    expect(staffRoleSql("m.staff_role")).toBe("m.staff_role >= 20");
    expect(adminRoleSql("m.staff_role")).toBe("m.staff_role >= 50");
  });

  test("permission matrix: owner/admin/staff/moderator/member/visitor", () => {
    const actor = (role: number, isOwner = false, moderatorCategories: string[] = []) =>
      ({ userId: "u", role, isOwner, moderatorCategories });
    const matrix = [
      actor(50, true),        // owner
      actor(50),              // admin
      actor(20),              // staff
      actor(10, false, [""]), // global moderator
      actor(10, false, ["c1"]), // category moderator
      actor(10),              // member
      actor(0),               // visitor
    ].map((a) => [isAdminActor(a), isStaffActor(a), isModeratorActor(a), canSetGate(a)]);
    expect(matrix).toEqual([
      [true, true, true, true],
      [true, true, true, false],
      [false, true, true, false],
      [false, false, true, false],
      [false, false, true, false],
      [false, false, false, false],
      [false, false, false, false],
    ]);
    expect(canModerateCategory(actor(10, false, ["c1"]), "c1")).toBe(true);
    expect(canModerateCategory(actor(10, false, ["c1"]), "c2")).toBe(false);
    expect(canModerateCategory(actor(10), "c1")).toBe(false);
  });

  test("zero hardcoded member fetch outside member-api (D2)", () => {
    const pat = /fetch\(\s*["'`]\/(?:api\/community|_emdash\/api\/plugins\/community)\//;
    const offenders = [
      ...files.filter((f) => f.rel !== "member-api.ts" && pat.test(f.text)).map((f) => f.rel),
      ...siteFiles.filter((f) => pat.test(f.text)).map((f) => `src/${f.rel}`),
    ];
    expect(offenders).toEqual([]);
  });

  test("dead columns stay dead outside the v33 migration (D6)", () => {
    // schema.ts alone may name them (guarded backfill + DROP COLUMN).
    // Offer/membership price_idr is canonical money, not the dead
    // per-tier column: tiers.ts must not read t.price_idr.
    const offenders = [
      ...files.filter((f) => f.rel !== "schema.ts" && /required_tier|body_json/.test(f.text))
        .map((f) => f.rel),
      ...siteFiles.filter((f) => /required_tier|body_json/.test(f.text))
        .map((f) => `src/${f.rel}`),
    ];
    expect(offenders).toEqual([]);
    const tiers = files.find((f) => f.rel === "tiers.ts")!.text;
    expect(tiers).not.toContain("t.slot, t.price_label, t.price_idr");
    const schema = files.find((f) => f.rel === "schema.ts")!.text;
    for (const drop of [
      "DROP TABLE IF EXISTS community_comments_fts",
      '["community_courses", "required_tier"]',
      '["community_lessons", "body_json"]',
      '["community_tiers", "price_idr"]',
    ]) expect(schema).toContain(drop);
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
      .toEqual({ canSetGate: true, canViewGates: true, canExportPii: true, canManageClassroom: true, canPaymentDesk: true, canPaymentRefund: true, canCashierSettings: true, canBroadcast: true, canBanPermanent: true });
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
