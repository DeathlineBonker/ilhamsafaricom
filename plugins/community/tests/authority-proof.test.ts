// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isOrphan } from "../src/uploads";
import { handleManageRoute } from "../src/manage-routes";
import type { ActorContext } from "../src/admin-team";
const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("stage1 authority + private proof", () => {
  // Kontrak I: behaviour, not authority strings. Every case below is
  // rejected by the one Manage dispatch BEFORE any DB write (fake
  // actor seam, same as manage-site-routes), so a staff/editor actor
  // proves the owner-only answer at each door the old string locks
  // (override/revoke substring + ">=5 gate messages") only sampled.
  test("billing/override changes are owner-only (staff rejected)", async () => {
    const staff: ActorContext = {
      userId: "u1", role: 20, isOwner: false, moderatorCategories: [],
    };
    for (const input of [
      { action: "override", user_id: "u2", resource_type: "post", resource_id: "p1" },
      { action: "revoke", user_id: "u2", resource_type: "post", resource_id: "p1" },
      { action: "offer-upsert", slot: "premium", duration_days: 30, price_idr: 1 },
    ])
      await expect(handleManageRoute("tiers", input, { id: "u1", role: 20 },
        { resolveActor: async () => staff }))
        .rejects.toThrow("Only the community owner can change billing/plans");
  });

  test("gate changes are owner-only at every Manage door", async () => {
    const actor = (role: number): ActorContext => ({
      userId: "u1", role, isOwner: false, moderatorCategories: [],
    });
    // Classroom needs Editor (40) to reach the gate check; the rest
    // are staff (20) doors. Free gate on category create counts too.
    const cases: [string, Record<string, unknown>, number][] = [
      ["classroom", { action: "create-course", title: "X", gate_tier: "premium" }, 40],
      ["classroom", { action: "gate.set", target: "course", target_id: "c1", gate_tier: "premium" }, 40],
      ["events", { action: "create", title: "X", gate_tier: "premium",
        starts_at: "2027-01-01T00:00:00Z", ends_at: "2027-01-01T01:00:00Z" }, 20],
      ["quests", { action: "create", title: "X", gate_tier: "premium" }, 20],
      ["resources", { action: "set" }, 20],
      ["categories", { action: "create", label: "X", gate_tier: "free" }, 20],
    ];
    for (const [route, input, role] of cases)
      await expect(handleManageRoute(route, input, { id: "u1", role },
        { resolveActor: async () => actor(role) }), route)
        .rejects.toThrow("Only the community owner can set access gates.");
  });

  test("proof is payment-owned; legacy private proof orphan-safe + guarded read", () => {
    // Community no longer accepts or scans proof.
    expect(src("src/pages/api/community/upload.ts")).not.toContain("community/private/proof/");
    expect(src("plugins/community/src/uploads.ts")).not.toContain("payment_orders");
    // Legacy proof under community/private/ stays readable (uploader/
    // staff) during transition and is never orphan-deleted.
    // Kept as a string lock (Kontrak I): the Astro route needs the
    // virtual env to import, and mediaAccessAllowed behaviour does
    // not cover this legacy prefix's uploader/staff rule.
    expect(src("src/pages/api/community/media/[...key].ts")).toContain('key.startsWith("community/private/")');
    const old = new Date(Date.now() - 30 * 86400000);
    expect(isOrphan("community/private/proof/x.png", new Set(), old)).toBe(false);
    expect(isOrphan("community/x.png", new Set(), old)).toBe(true);
  });
});
