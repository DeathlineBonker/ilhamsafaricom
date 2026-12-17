// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isOrphan } from "../src/uploads";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("stage1 authority + private proof", () => {
  test("gate and override changes are owner-only in API", () => {
    // One Manage dispatch (Tahap 4 §3.1): authority strings live there.
    const plugin = src("plugins/community/src/manage-routes.ts");
    expect(plugin).toContain('i.action === "override" || i.action === "revoke") && !isOwner');
    expect(plugin.match(/Only the community owner can set access gates/g)?.length).toBeGreaterThanOrEqual(5);
  });
  test("proof is payment-owned; legacy private proof orphan-safe + guarded read", () => {
    // Community no longer accepts or scans proof.
    expect(src("src/pages/api/community/upload.ts")).not.toContain("community/private/proof/");
    expect(src("plugins/community/src/uploads.ts")).not.toContain("payment_orders");
    // Legacy proof under community/private/ stays readable (uploader/
    // staff) during transition and is never orphan-deleted.
    expect(src("src/pages/api/community/media/[...key].ts")).toContain('key.startsWith("community/private/")');
    const old = new Date(Date.now() - 30 * 86400000);
    expect(isOrphan("community/private/proof/x.png", new Set(), old)).toBe(false);
    expect(isOrphan("community/x.png", new Set(), old)).toBe(true);
  });
});
