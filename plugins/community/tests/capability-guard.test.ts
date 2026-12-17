// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Tahap 2 guard: raw numeric role comparisons live only in the
// capability table / role-threshold definitions (allowlist below).
// Everywhere else they may only SHRINK: per-file counts and the total
// must stay at or below the baseline measured 2026-12-17 on the
// cumulative PR #205 worktree. Migrating a caller to
// can(actor, capability) lowers its count — then lower the baseline
// here in the same PR. Never raise it to make a new raw check pass.
const ROOT = new URL("../../../", import.meta.url).pathname;
const SCAN_DIRS = ["plugins/community/src", "plugins/payment/src", "src"];
const ALLOWLIST = new Set([
  "plugins/community/src/capability.ts", // the one capability table
  "plugins/community/src/constants.ts", // STAFF_ROLE/ADMIN_ROLE thresholds
]);
const RAW_ROLE_CMP =
  /\b\w*[Rr]ole\w*\s*(?:\?\?\s*0\s*\)?\s*)?(?:>=|<=|>|<|===|!==)\s*(?:\d+|[A-Z][A-Z0-9_]*_ROLE\b)/g;

// Baseline 2026-12-17: 21 hits in 10 files (comments mentioning
// "role >= N" count too — deleting the stale comment shrinks it).
const BASELINE_PER_FILE: Record<string, number> = {
  "plugins/community/src/rules.ts": 1,
  "plugins/payment/src/api.ts": 5,
  "plugins/payment/src/orders.ts": 4,
  "plugins/payment/src/plugin.ts": 5,
  "plugins/payment/src/proof.ts": 1,
  "src/components/community/PostCard.astro": 1,
  "src/layouts/Base.astro": 1,
  "src/middleware.ts": 1,
  "src/pages/api/connected-apps.ts": 1,
  "src/pages/api/mailketing-settings.ts": 1,
};
const BASELINE_TOTAL = 21;

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return sourceFiles(rel);
    return /\.(ts|tsx|astro)$/.test(e.name) ? [rel] : [];
  });
}

describe("capability guard (Tahap 2)", () => {
  test("raw role numeric comparisons outside allowlist only shrink", () => {
    const perFile: Record<string, number> = {};
    for (const dir of SCAN_DIRS)
      for (const rel of sourceFiles(dir)) {
        if (ALLOWLIST.has(rel)) continue;
        const hits =
          readFileSync(join(ROOT, rel), "utf8").match(RAW_ROLE_CMP)?.length ?? 0;
        if (hits > 0) perFile[rel] = hits;
      }
    for (const [rel, hits] of Object.entries(perFile))
      expect(
        hits,
        `${rel}: ${hits} raw role comparisons, baseline ${BASELINE_PER_FILE[rel] ?? 0} — use can(actor, capability) instead`,
      ).toBeLessThanOrEqual(BASELINE_PER_FILE[rel] ?? 0);
    const total = Object.values(perFile).reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(BASELINE_TOTAL);
  });

  test("no earliest-admin authority fallback in capability/admin-team", () => {
    for (const rel of [
      "plugins/community/src/capability.ts",
      "plugins/community/src/admin-team.ts",
    ]) {
      const text = readFileSync(join(ROOT, rel), "utf8");
      // ownerUserIdSql() carries the earliest-active-admin fallback
      // (schema.ts, display surfaces only); authority code must use
      // explicit owner_user_id equality (isOwnerPerson/currentOwnerId).
      expect(text, rel).not.toContain("ownerUserIdSql");
      expect(text, rel).not.toMatch(/ORDER BY[^;]*joined_at/i);
      expect(text, rel).not.toMatch(/isOwner\s*[:=][^;\n]*\brole\b\s*>=/);
    }
  });
});
