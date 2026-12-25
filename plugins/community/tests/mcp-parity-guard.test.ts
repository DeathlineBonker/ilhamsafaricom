// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MANAGE_ACTIONS } from "../src/rules";
import { communityTools, TOOL_PARITY } from "../src/mcp/tools";

/** Operator parity guard (contract 2026-12-25 Fase 1): the
 *  system serves humans plus AI agents, so every Manage action
 *  and every PaymentDeskAction must have an MCP tool declaring
 *  it in TOOL_PARITY, or a written exception below. Exceptions
 *  are a ratchet: this exact set may only shrink (each operator
 *  phase deletes its entries); a new Manage action without a
 *  tool fails here before merge instead of becoming a gap
 *  Henry discovers live. */
const EXCEPTIONS: Record<string, string> = {
  // Fase 5 overview/moderation
  "manage:overview:email-status": "Fase 5",
  "manage:overview:email-requeue": "Fase 5",
  "manage:overview:cleanup-orphans": "Fase 5",
  "manage:overview:review-status": "Fase 5",
  "manage:overview:log": "Fase 5",
  "manage:moderation:hidden": "Fase 5",
  "manage:moderate:bulk-approve": "Fase 5",
  "manage:moderate:bulk-hide": "Fase 5",
  "manage:moderate:hidden": "Fase 5",
  "manage:moderate:signal-dismiss": "Fase 5",
  "manage:categories:delete": "Fase 2/5",
  "manage:categories:rename": "Fase 2/5",
  "manage:categories:reorder": "Fase 2/5",
  "manage:categories:slowmode": "Fase 5",
  // Fase 2 classroom remainder
  "manage:classroom:bulk-courses": "Fase 2",
  "manage:classroom:resource-search": "Fase 2",
  // Fase 6 members
  "manage:members:list": "Fase 6",
  "manage:members:admin-list": "Fase 6",
  "manage:members:detail": "Fase 6",
  "manage:members:trusted": "Fase 6",
  "manage:members:bulk": "Fase 6",
  "manage:members:transfer-owner": "Fase 6",
  "manage:members:sanction": "Fase 6",
  "manage:members:sanction-lift": "Fase 6",
  "manage:members:moderator": "Fase 6",
  "manage:members:moderators": "Fase 6",
  // Fase 4 events/quests (get also needs admin-draft read)
  "manage:events:update": "Fase 4",
  "manage:events:delete": "Fase 4",
  "manage:quests:get": "Fase 4 admin draft read",
  "manage:quests:update": "Fase 4",
  "manage:quests:delete": "Fase 4",
  "manage:quests:review": "Fase 4",
  // Fase 7 tiers/invites/resources
  "manage:tiers:update": "Fase 7",
  "manage:tiers:override": "Fase 7",
  "manage:tiers:offer-delete": "Fase 7",
  "manage:invites:list": "Fase 7",
  "manage:invites:create": "Fase 7",
  "manage:invites:revoke": "Fase 7",
  "manage:invites:email": "Fase 7",
  "manage:invites:bulk-revoke": "Fase 7",
  "manage:invites:resend": "Fase 7",
  "manage:resources:list": "Fase 7",
  "manage:resources:set": "Fase 7",
  "manage:resources:bulk-set": "Fase 7",
  // Fase 8 analytics
  "manage:analytics:report": "Fase 8",
  "manage:analytics:test": "Fase 8",
};

function paymentActions(): string[] {
  const pub = readFileSync(
    new URL("../../payment/src/public.ts", import.meta.url), "utf8");
  const union = pub.match(/export type PaymentDeskAction =([^;]+);/)?.[1] ?? "";
  return [...union.matchAll(/"([a-z-]+)"/g)].map((m) => `payment:${m[1]}`);
}

describe("mcp operator parity guard", () => {
  test("every tool declares its human door, no orphan declarations", () => {
    const names = communityTools().map((t) => t.name).sort();
    expect(Object.keys(TOOL_PARITY).sort()).toEqual(names);
    for (const doors of Object.values(TOOL_PARITY))
      expect(doors.length).toBeGreaterThan(0);
  });

  test("every Manage + payment action has a tool or a written exception", () => {
    const covered = new Set(Object.values(TOOL_PARITY).flat());
    const required: string[] = [];
    for (const [route, actions] of Object.entries(MANAGE_ACTIONS))
      for (const action of actions)
        required.push(`manage:${route}:${action}`);
    required.push(...paymentActions());
    const missing = required.filter(
      (key) => !covered.has(key) && !(key in EXCEPTIONS));
    expect(missing).toEqual([]);
    // Exceptions must still be real uncovered actions: a covered
    // or vanished action left here would hide the ratchet.
    for (const key of Object.keys(EXCEPTIONS)) {
      expect(required).toContain(key);
      expect(covered.has(key)).toBe(false);
    }
    // Ratchet ceiling: Fase 1 starts here, only shrinks to 0.
    expect(Object.keys(EXCEPTIONS).length).toBeLessThanOrEqual(47);
  });

  test("honest names: no draft that publishes, no banner alias", () => {
    const names = communityTools().map((t) => t.name);
    expect(names).toContain("publish_announcement");
    expect(names).not.toContain("create_announcement_draft");
    for (const file of ["tools.ts", "write.ts", "member-read.ts"]) {
      const src = readFileSync(
        new URL(`../src/mcp/${file}`, import.meta.url), "utf8");
      expect(src).not.toContain("banner_url");
      expect(src).not.toContain("create_announcement_draft");
    }
  });
});
