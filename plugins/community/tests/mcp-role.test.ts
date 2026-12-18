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
import { writePermissions, writeTools } from "../src/mcp/tools";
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
      for (const role of ["admin", "editor", "staff", "moderator", "member"] as const)
        expect(can(role, cap), `${role} ${cap}`).toBe(false);
    }
    // Staff act directly in their role; moderators ban/mute but
    // never broadcast; members get none of these.
    expect(can("staff", "member.ban")).toBe(true);
    expect(can("staff", "broadcast")).toBe(true);
    expect(can("moderator", "member.ban")).toBe(true);
    expect(can("moderator", "member.mute")).toBe(true);
    expect(can("moderator", "broadcast")).toBe(false);
    expect(can("member", "member.ban")).toBe(false);
    expect(can("member", "broadcast")).toBe(false);
    // Numeric bridge agrees; role alone never makes an owner.
    expect(canRoleNumber(50, "business.decide")).toBe(false);
    expect(canRoleNumber(50, "business.decide", { isOwner: true })).toBe(true);
    expect(canRoleNumber(20, "broadcast")).toBe(true);
  });

  test("approval system is gone: file, polling tools, Manage route", async () => {
    expect(existsSync("plugins/community/src/mcp/approval.ts")).toBe(false);
    const tools = writeTools() as Record<string, any>;
    expect(tools.list_approval_requests).toBeUndefined();
    expect(tools.get_approval_request).toBeUndefined();
    for (const name of Object.keys(tools))
      expect(name).not.toMatch(/approve|reject|approval/);
    expect(MANAGE_ROUTES).toHaveLength(15);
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
    expect(s).toContain("Only the community owner can grant or revoke tiers");
    expect(s).toContain("executed: true, result");
    expect(s).toContain("Nothing is queued for approval.");
    expect(s.match(/assertOwnerCaller\(c\)/g)).toHaveLength(1);
    expect(writePermissions.preview_sensitive_action).toBe("content:read");
    // Stage 5: host floor is Subscriber for both; the handler
    // capability (per-action row / owner person) decides, so a
    // moderator and a low-role owner are no longer host-blocked.
    expect(writePermissions.confirm_sensitive_action).toBe("content:read");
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

  test("audit via=mcp + rate limit stay; read-only host gap stated", () => {
    const w = write();
    expect(w).toContain('detail = "via=mcp"');
    expect(w).toContain("await rateGate(c)");
    expect(sensitive()).toContain("await rateGate(c)");
    expect(sensitive()).toContain('auditMcp(c, "confirm_sensitive_action"');
    const g = guard();
    // Host read-only scope not enforced: stated, compensated by the
    // connected person's role, never an owner default.
    expect(g).toContain("host read-only scope is NOT");
    expect(g).toContain("never an owner default");
    expect(g).toContain("const user = ctx?.user");
    expect(g).not.toContain("role: 50");
  });
});
