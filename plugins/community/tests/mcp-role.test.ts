// MCP role behavior (Kontrak H §3d): the approval-request system is
// deleted. The agent acts as the person who connected it, inside
// that person's role; outside the role it is rejected, never
// queued. Confirm-token survives only as the destructive-owner
// brake (preview -> single-use token, 10 minutes).
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { can, canRoleNumber } from "../src/capability";
import { CONFIRM_TTL_MS } from "../src/mcp/guard";
import { communityTools } from "../src/mcp/tools";
import {
  MANAGE_ROUTES, handleManageRoute,
} from "../src/manage-routes";

const src = (p: string) => readFileSync(p, "utf8");
const write = () => src("plugins/community/src/mcp/write.ts");
const sensitive = () => src("plugins/community/src/mcp/sensitive.ts");
const guard = () => src("plugins/community/src/mcp/guard.ts");

describe("mcp role: capability table is the permission", () => {
  test("owner-only rows: gate, grant, price; staff rows: ban, broadcast", () => {
    for (const cap of ["business.decide", "gate.free", "tier.grant"] as const) {
      expect(can("owner", cap)).toBe(true);
      for (const role of ["editor", "moderator", "member"] as const)
        expect(can(role, cap), `${role} ${cap}`).toBe(false);
    }
    // Staff act directly in their role; moderators ban/mute but
    // never broadcast; members get none of these.
    expect(can("moderator", "member.ban")).toBe(true);
    expect(can("editor", "broadcast")).toBe(true);
    expect(can("moderator", "member.ban")).toBe(true);
    expect(can("moderator", "member.mute")).toBe(true);
    expect(can("moderator", "broadcast")).toBe(false);
    expect(can("member", "member.ban")).toBe(false);
    expect(can("member", "broadcast")).toBe(false);
    // Numeric bridge agrees; role alone never makes an owner.
    expect(canRoleNumber(50, "business.decide")).toBe(false);
    expect(canRoleNumber(50, "business.decide", { isOwner: true })).toBe(true);
    expect(canRoleNumber(20, "broadcast")).toBe(false); // moderator cannot broadcast
  });

  test("approval system is gone: file, polling tools, Manage route", async () => {
    expect(existsSync("plugins/community/src/mcp/approval.ts")).toBe(false);
    const names = communityTools().map((t) => t.name);
    expect(names).not.toContain("list_approval_requests");
    expect(names).not.toContain("get_approval_request");
    for (const name of names)
      expect(name).not.toMatch(/approve|reject|approval/);
    expect(MANAGE_ROUTES).toHaveLength(14);
    expect(MANAGE_ROUTES).not.toContain("approvals" as never);
    await expect(handleManageRoute("approvals", { action: "list" },
      { id: "owner1", role: 50 })).rejects.toMatchObject({ status: 404 });
    for (const s of [write(), sensitive(),
      src("plugins/community/src/mcp/tools.ts"),
      src("plugins/community/src/manage-routes.ts"),
      src("plugins/community/src/admin/OverviewTab.tsx")]) {
      expect(s).not.toContain("createApprovalRequest");
      expect(s).not.toContain("approval_request_id");
      expect(s).not.toContain('call("approvals"');
    }
  });

  test("outside role = rejected, not queued (gate/grant/price/ban/broadcast)", () => {
    const w = write();
    // Gated create_* and owner-class classroom steps reject staff.
    expect(w).toContain("async function assertGateAuthority");
    expect(w).toContain("async function assertOwnerClass");
    expect(w.match(/await assertGateAuthority\(c, input\)/g)).toHaveLength(4);
    expect(w).toContain("rejected, not queued");
    expect(w).not.toContain("requires_owner_approval");
    const s = sensitive();
    // Grant/revoke/offer owner-only; ban/mute/broadcast in-role
    // execute directly; owner preview issues the confirm token.
    // Security-copy reason: owner-only grant/revoke + no approval
    // queue must be stated to the agent; exact sentence free.
    expect(/only the community owner can grant or revoke tiers/i.test(s)).toBe(true);
    expect(/executed:\s*true/.test(s)).toBe(true);
    expect(/nothing is queued for approval/i.test(s)).toBe(true);
    expect(s.match(/assertOwnerCaller\(c\)/g)).toHaveLength(1);
    // Personal-token door only: no host permission floor exists;
    // the handler capability (per-action row / owner person)
    // decides, and a read-scoped token never reaches these tools.
    const byName = new Map(communityTools().map((t) => [t.name, t]));
    expect(byName.get("preview_sensitive_action")?.readOnly).toBe(false);
    expect(byName.get("confirm_sensitive_action")?.readOnly).toBe(false);
    const plugin = src("plugins/community/src/plugin.ts");
    for (const hostFn of ["writeRoutes", "memberReadTools",
      "writeTools", "memberReadRoutes", "writePermissions"])
      expect(plugin, hostFn).not.toContain(hostFn);
  });

  test("confirm-token: destructive-owner only, single-use, 10 minutes", () => {
    expect(CONFIRM_TTL_MS).toBe(10 * 60 * 1000);
    const w = write();
    // confirmStep is wired to deletes only.
    const confirmCalls = [...w.matchAll(/confirmStep\(c, "(\w+)"/g)]
      .map((m) => m[1]);
    expect(confirmCalls.sort()).toEqual(
      ["delete_course", "delete_lesson", "delete_module"]);
    const step = w.slice(w.indexOf("async function confirmStep"),
      w.indexOf("export const classroomWriteHandlers"));
    // Paid-gated delete by staff rejected before any token; staff
    // free/member delete executes directly (no token); owner token.
    expect(step.indexOf("ownerOnly && !owner"))
      .toBeLessThan(step.indexOf("issueConfirmation("));
    expect(step).toContain("if (!owner) return null;");
    expect(step).toContain("claimClassroomConfirmation(");
    // Atomic single-use claim in the shared store.
    expect(guard()).toContain("used_at IS NULL AND expires_at > ?");
  });

  test("audit via=mcp + rate limit stay; token caller, no host identity", () => {
    const w = write();
    expect(w).toContain('detail = "via=mcp"');
    expect(w).toContain("await rateGate(c)");
    expect(sensitive()).toContain("await rateGate(c)");
    expect(sensitive()).toContain('auditMcp(c, "confirm_sensitive_action"');
    const g = guard();
    // Identity comes only from the personal token: no EmDash host
    // caller resolution, no emdashUserId on Caller, and never an
    // owner default. Role is the membership role of the token's
    // person (access-token.ts resolveTokenCaller).
    expect(g).not.toContain("emdashUserId");
    expect(g).not.toContain("resolveCallerIdentity");
    expect(g).not.toContain("const user = ctx?.user");
    expect(g).not.toContain("role: 50");
    const access = src("plugins/community/src/mcp/access-token.ts");
    expect(access).toContain("export async function resolveTokenCaller");
    expect(access).toContain('door: "community-token"');
    expect(access).toContain("membershipRoleNumber");
  });
});
