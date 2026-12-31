// One active plan + community payment adapter (pure parts).
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  inviteGrantNeeded, planTransition, replayPlanGrants,
  requireExplicitDuration, resolvePlan,
} from "../src/rules";
import {
  communityDedupeKey, communityOrderMetadata,
  parseCommunityOrderGrant, COMMUNITY_RETURN_URL,
} from "../src/payment-adapter";
import { effectiveTierSql } from "../src/schema";
import { grantEntitlement } from "../src/tiers";
import type { ConfirmedOrder } from "../../payment/src/public";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const now = new Date("2026-12-14T00:00:00Z");

describe("one active plan (no fallback/timeline)", () => {
  test("timed plan: active, then 3-day read-only grace, then Standard", () => {
    const plan = { tier: "vip", expires_at: "2027-01-13T00:00:00Z" };
    expect(resolvePlan(plan, now)).toMatchObject({ tier: "vip", read_only: false });
    expect(resolvePlan(plan, new Date("2027-01-15T00:00:00Z")))
      .toMatchObject({ tier: "vip", read_only: true, grace_until: "2027-01-16T00:00:00.000Z" });
    expect(resolvePlan(plan, new Date("2027-01-17T00:00:00Z")))
      .toMatchObject({ tier: "standard", expires_at: null, read_only: false });
  });
  test("scheduled downgrade activates at expiry, then grace, then Standard", () => {
    const plan = { tier: "vip", expires_at: "2027-01-13T00:00:00Z",
      pending_tier: "premium", pending_duration_days: 30,
      pending_starts_at: "2027-01-13T00:00:00Z", pending_price_idr: 100000 };
    expect(resolvePlan(plan, now)).toMatchObject({ tier: "vip", pending_tier: "premium" });
    expect(resolvePlan(plan, new Date("2027-01-20T00:00:00Z")))
      .toMatchObject({ tier: "premium", expires_at: "2027-02-12T00:00:00.000Z", pending_tier: null });
    expect(resolvePlan(plan, new Date("2027-03-01T00:00:00Z")).tier).toBe("standard");
  });
  test("same-plan purchase extends from expiry; grace renews from now", () => {
    const t = planTransition({ tier: "premium", expires_at: "2027-01-13T00:00:00Z" },
      { tier: "premium", duration_days: 30, price_idr: 100000 }, now);
    expect(t).toMatchObject({ action: "extend", expires_at: "2027-02-12T00:00:00.000Z" });
    const grace = planTransition({ tier: "premium", expires_at: "2026-12-13T00:00:00Z" },
      { tier: "premium", duration_days: 30, price_idr: 100000 }, now);
    expect(grace.expires_at).toBe("2027-01-13T00:00:00.000Z");
  });
});

describe("requireExplicitDuration (no silent lifetime)", () => {
  test("days and explicit null pass; undefined/invalid throw", () => {
    expect(requireExplicitDuration(30)).toBe(30);
    expect(requireExplicitDuration(null)).toBeNull();
    expect(() => requireExplicitDuration(undefined)).toThrow("Choose an access duration");
    expect(() => requireExplicitDuration(0)).toThrow("Choose an access duration");
    expect(() => requireExplicitDuration("lifetime")).toThrow("Choose an access duration");
  });
});

describe("inviteGrantNeeded (one plan)", () => {
  test("lifetime cover at/above invite tier: do not consume", () => {
    expect(inviteGrantNeeded({ tier: "premium", expires_at: null }, "premium", 30, now)).toBe(false);
    expect(inviteGrantNeeded({ tier: "vip", expires_at: null }, "premium", null, now)).toBe(false);
  });
  test("timed VIP + lifetime Premium invite: needed (scheduled pending)", () => {
    expect(inviteGrantNeeded({ tier: "vip", expires_at: "2027-01-13T00:00:00Z" }, "premium", null, now)).toBe(true);
  });
  test("lifetime Premium + timed VIP invite: not consumed (would destroy lifetime)", () => {
    expect(inviteGrantNeeded({ tier: "premium", expires_at: null }, "vip", 30, now)).toBe(false);
    expect(inviteGrantNeeded({ tier: "premium", expires_at: null }, "vip", null, now)).toBe(true);
  });
  test("same downgrade already scheduled: not needed; standard invite never grants", () => {
    const plan = { tier: "vip", expires_at: "2027-01-13T00:00:00Z",
      pending_tier: "premium", pending_duration_days: 30, pending_starts_at: "2027-01-13T00:00:00Z" };
    expect(inviteGrantNeeded(plan, "premium", 30, now)).toBe(false);
    expect(inviteGrantNeeded({ tier: "standard", expires_at: null }, "standard", null, now)).toBe(false);
  });
});

const confirmed = (over: Partial<ConfirmedOrder>): ConfirmedOrder => ({
  id: "order-1", orderId: "order-1", sourcePlugin: "community", seller: "community",
  productRef: "premium", userId: "u1", buyerEmail: "a@b.c", email: "a@b.c", buyerName: "A",
  product: null, snapshot: null,
  buyer: { userId: "u1", email: "a@b.c", name: "A" },
  metadata: {}, currency: "IDR", amountIdr: 100000, amount: 100000, total: 100000, method: "bank-transfer", provider: "manual",
  status: "paid", createdAt: "2026-12-16T00:00:00Z",
  paidAt: "2026-12-16T00:00:00Z", proof: null,
  expiresAt: "2026-12-17T00:00:00Z", ...over,
});

describe("parseCommunityOrderGrant (adapter fulfillment)", () => {
  test("metadata wins: tier + duration from metadata", () => {
    expect(parseCommunityOrderGrant(confirmed({
      metadata: { community_id: "sdq", tier: "vip", offer_id: "o1", duration_days: 365 },
    }))).toMatchObject({ userId: "u1", slot: "vip", durationDays: 365, mode: "scheduled" });
  });
  test("lifetime offer: explicit null duration grants lifetime", () => {
    expect(parseCommunityOrderGrant(confirmed({
      metadata: { community_id: "sdq", tier: "premium", duration_days: null },
    })).durationDays).toBeNull();
  });
  test("tier falls back to product ref when metadata has no tier", () => {
    expect(parseCommunityOrderGrant(confirmed({
      metadata: { community_id: "sdq", offer_id: "o1", duration_days: 30 },
    }))).toMatchObject({ userId: "u1", slot: "premium", durationDays: 30 });
  });
  test("missing duration fails fulfillment instead of silent lifetime", () => {
    expect(() => parseCommunityOrderGrant(confirmed({}))).toThrow("missing its access duration");
  });
  test("guest order and foreign community are refused", () => {
    expect(() => parseCommunityOrderGrant(confirmed({
      buyer: { userId: null, email: "guest@b.c", name: "" }, metadata: { tier: "premium", duration_days: 30 },
    }))).toThrow("no member");
    expect(() => parseCommunityOrderGrant(confirmed({
      metadata: { community_id: "other", tier: "premium", duration_days: 30 },
    }))).toThrow("belongs to community");
  });
});

describe("adapter order building helpers", () => {
  test("metadata + dedupe key + return url template", () => {
    const offer = { id: "off1", tier: "vip" as const, duration_days: 365, price_idr: 500000, active: 1, sort_order: 0 };
    expect(communityOrderMetadata("vip", offer)).toEqual({
      community_id: "sdq", tier: "vip", offer_id: "off1", duration_days: 365,
    });
    expect(communityDedupeKey("u1", "vip", "off1")).toBe("community:u1:vip:off1");
    expect(COMMUNITY_RETURN_URL).toBe("/community/sdq/plans");
  });
  test("adapter uses only the payment public door, no cashier email/table", () => {
    const a = src("plugins/community/src/payment-adapter.ts");
    expect(a).toContain('from "../../payment/src/public"');
    expect(a).not.toContain("payment/src/api");
    expect(a).not.toContain("payment/src/orders");
    expect(a).not.toContain("payment_orders");
    expect(a).not.toContain("as any");
    expect(a).toContain("registerSeller(COMMUNITY_SOURCE_PLUGIN");
    expect(a).toContain("onPaid: fulfillCommunityOrder");
    expect(a).toContain("onRefund: refundCommunityOrder");
    expect(a).toContain("onProofRejected: rejectCommunityProof");
    // Cashier emails are payment's; only product plan-active remains.
    expect(a).not.toContain("order_created");
    expect(a).not.toContain("notifyRefund");
    expect(a).not.toContain("notifyProofRejected");
    // One-door wiring (outcome line + bell, no community money
    // email) stays locked in manual-loop + notifications-complete.
  });
});

describe("one-plan wiring (source guards)", () => {
  test("ONE declarative registration at plugin activation, nowhere else", () => {
    expect(src("plugins/community/src/plugin.ts")).toContain("registerCommunityPaymentHandler()");
    // No other registration points in community/site seller files.
    for (const f of ["src/pages/api/community/plan.ts",
      "src/pages/community/[slug]/checkout.astro",
      "plugins/community/src/email.ts", "plugins/community/src/uploads.ts"])
      expect(src(f)).not.toContain("registerCommunityPaymentHandler");
    expect(src("src/pages/api/community/plan.ts")).toContain("createCommunityOrder");
    expect(src("src/pages/api/community/plan.ts")).toContain("order.payPath");
    expect(src("src/pages/api/community/plan.ts")).not.toContain("payment/src/");
    expect(src("src/pages/community/[slug]/checkout.astro")).toContain("payPath(orderId)");
  });
  test("no silent-lifetime grant paths remain (only revoke/leave reset)", () => {
    for (const f of ["invites.ts", "members.ts", "payment-adapter.ts"]) {
      expect(src(`plugins/community/src/${f}`)).not.toContain("tier_expires_at = NULL");
    }
    const tiers = src("plugins/community/src/tiers.ts");
    // The single NULL reset in tiers.ts is revokeTier (explicit reset).
    expect(tiers.match(/tier_expires_at = NULL/g)).toHaveLength(1);
    // Kontrak I: grant door by import binding, not source string.
    expect(typeof grantEntitlement).toBe("function");
    expect(tiers).not.toContain("grantTier");
  });
  test("effective tier SQL is one-plan based, never grants/fallback", () => {
    const sql = effectiveTierSql("m.community_id", "m.user_id");
    expect(sql).toContain("community_memberships plan_m");
    expect(sql).toContain("plan_m.pending_tier");
    expect(sql).not.toContain("community_entitlement_grants");
    expect(sql).toContain("strftime('%Y-%m-%dT%H:%M:%SZ', 'now')");
    const schema = src("plugins/community/src/schema.ts");
    expect(schema).toContain("migration-one-plan");
    expect(schema).toContain("duration_days NOT IN (30, 365)");
    // No fallback/timeline display remains on Plans. (Grace itself
    // is resolvePlan behaviour above; copy is live acceptance.)
    const plans = src("src/pages/community/[slug]/plans.astro");
    expect(plans).not.toContain("timeline");
  });
  test("admin UI duration selectors default 30d with lifetime option", () => {
    const members = src("plugins/community/src/admin/MembersTab.tsx");
    expect(members).toContain('useState("30")');
    expect(members).toContain("duration_days: grantDurationDays");
    const plans = src("plugins/community/src/admin/PlansTab.tsx");
    expect(plans).toContain('useState("30")');
    expect(plans).toContain("Invite access duration");
  });
});

describe("Fase 1 satu pintu: Members tier only in sidebar (ratchet)", () => {
  const fase1MembersTab = () => src("plugins/community/src/admin/MembersTab.tsx");
  // Kontrak I: absence + counts + ordering, no new positive locks.
  const fase1HasAll = (s: string, parts: string[]) => parts.every((x) => s.includes(x));
  test("table tier column is a badge, zero tier dropdown in the table", () => {
    const fase1Tab = fase1MembersTab();
    expect(fase1HasAll(fase1Tab, ['<TableCell data-label="Tier">',
      "<Badge variant={tierVariant(m.tier)}>"])).toBe(true);
    // The old inline table select (aria-label "Tier for …") is dead.
    expect(fase1Tab).not.toContain("Tier for ${m.");
    // Exactly one single-member tier select remains: the sidebar.
    expect(fase1Tab.match(/id="members-tier"/g)).toHaveLength(1);
    expect(fase1Tab).not.toContain("Revoke plan");
    expect(fase1Tab).not.toContain('action:"revoke-tier"');
    expect(fase1Tab).not.toContain('action: "revoke-tier"');
  });
  test("Standard choice is explicit scheduled/immediate, mode always sent", () => {
    const fase1Tab = fase1MembersTab();
    expect(fase1HasAll(fase1Tab, ["choiceDialog({", "Standard at expiry (${expiry})",
      'altLabel: "End paid access now"',
      'mode = choice === "alt" ? "immediate" : "scheduled"',
      "duration_days: grantDurationDays, mode,",
      "reason: tierReason || undefined"])).toBe(true);
    // The lying modal copy is dead: "now" only with immediate.
    expect(fase1Tab).not.toContain("Paid access ends now.");
  });
  test("toast is server state; reason per action; duration visible in sidebar", () => {
    const fase1Tab = fase1MembersTab();
    expect(fase1HasAll(fase1Tab, ["notify(out.explanation)",
      'id="members-tier-reason"', 'id="members-profile-reason"',
      'id="members-bulk-reason"', 'id="members-export-reason"'])).toBe(true);
    expect(fase1Tab).not.toContain("Tier reset to Standard.");
    // Duration select sits in the sidebar tier block, after the
    // tier select and before the tier reason — visible where used.
    const tierAt = fase1Tab.indexOf('id="members-tier"');
    const durAt = fase1Tab.indexOf('id="members-grant-duration"');
    const reasonAt = fase1Tab.indexOf('id="members-tier-reason"');
    expect(tierAt).toBeGreaterThan(-1);
    expect(durAt).toBeGreaterThan(tierAt);
    expect(reasonAt).toBeGreaterThan(durAt);
  });
  test("one-plan guard extended to MembersTab: no direct plan writes", () => {
    const fase1Tab = fase1MembersTab();
    for (const banned of ["tier_expires_at =", "community_memberships",
      "grantEntitlement", "writePlan", "pending_tier ="])
      expect(fase1Tab, banned).not.toContain(banned);
    // The one door it may call is the tiers assign action.
    expect(fase1Tab.indexOf('call<{ explanation: string }>("tiers"')).toBeGreaterThan(-1);
  });
  test("assignTier returns before/after/action/explanation", () => {
    const fase1Tiers = src("plugins/community/src/tiers.ts");
    expect(fase1HasAll(fase1Tiers, ["export interface AssignTierResult",
      "before: ResolvedPlan", "after: ResolvedPlan",
      "action: PlanAction", "explanation: string",
      'action: "downgrade-immediate"', "then Standard."])).toBe(true);
  });
});

describe("Fase 2 satu pintu: panel parkir, bulk/MCP/self-service/leave, trust, override, reason", () => {
  const hasAll = (s: string, parts: string[]) => parts.every((x) => s.includes(x));
  test("panel mati saat tab berganti: satu overlay parkir di window owner", () => {
    const win = src("plugins/community/src/admin/window.tsx");
    const shell = src("plugins/community/src/admin.tsx");
    // Shell announces accepted tab changes; window owner parks.
    expect(hasAll(shell, ['new CustomEvent("manage:tab-change", { detail: route.tab })'])).toBe(true);
    expect(shell).not.toContain("./admin/window"); // bundle: no Radix in shell
    expect(hasAll(win, ['export const MANAGE_TAB_EVENT = "manage:tab-change"',
      "function useParkedOverlay()", "data-parked={parked || undefined}",
      "guardEscape(parked)", "guardOutside(parked)",
      "useScrollLock(parked)"])).toBe(true);
    // All three windows + overflow menu park through the one hook:
    // definition + EditorWindow + SidePanel + DecisionDialog + menu.
    expect(win.match(/useParkedOverlay\(\)/g)).toHaveLength(5);
    expect(win.match(/<WindowOverlay onClick=\{(?:leave|onClose)\} parked=\{parked\} \/>/g))
      .toHaveLength(3);
  });
  test("bulk tier lewat assignTier per id, standard wajib mode, hasil per-id", () => {
    const members = src("plugins/community/src/members.ts");
    const bulk = members.slice(members.indexOf("export async function bulkMembers"));
    expect(hasAll(bulk, ["await assignTier(id, slot, duration, actor,",
      'slot === "standard" && opts.mode === undefined',
      "results.push({ user_id: id, ok: true, action: out.action, explanation: out.explanation })",
      "error: refused.get(id)", '"Member not found."'])).toBe(true);
    // Old silent immediate revoke bulk path is dead.
    expect(bulk).not.toContain("revokeTier(");
    expect(bulk).not.toContain("grantEntitlement(");
    const tab = src("plugins/community/src/admin/MembersTab.tsx");
    expect(hasAll(tab, ['confirmLabel: "Standard at expiry"',
      'altLabel: "End paid access now"', "mode: bulkMode,",
      "out.failed"])).toBe(true);
  });
  test("revoke-tier route + MCP revoke_tier disatukan ke assign standard immediate", () => {
    const routes = src("plugins/community/src/manage-routes.ts");
    expect(hasAll(routes, ['t.assignTier(i.user_id, "standard", null, actorId, "immediate"'])).toBe(true);
    expect(routes).not.toContain("t.revokeTier(");
    const sensitive = src("plugins/community/src/mcp/sensitive.ts");
    expect(sensitive).not.toContain("revokeTier(");
    expect(hasAll(sensitive, ['assignTier(p.user_id, "standard", null,'])).toBe(true);
  });
  test("self-service immediate + leave lewat pintu reset yang sama", () => {
    const tiers = src("plugins/community/src/tiers.ts");
    expect(hasAll(tiers, ["await revokeTier(userId, actor, { reason, replace_pending: true, notify: false })"])).toBe(true);
    const store = src("plugins/community/src/store.ts");
    expect(hasAll(store, ['await revokeTier(userId, userId, { reason: "leave", replace_pending: true, notify: false })'])).toBe(true);
    // No second copy of the reset SQL in store.
    expect(store).not.toContain("tier_expires_at = NULL");
    expect(store).not.toContain("UPDATE community_entitlement_grants SET revoked_at");
  });
  test("trust satu fungsi: feed setMemberTrust, semua pintu delegasi", () => {
    const feed = src("plugins/community/src/feed.ts");
    expect(feed.match(/export async function setMemberTrust\(/g)).toHaveLength(1);
    expect(hasAll(feed, ["await setMemberTrust(actor, targetId, true, opts)"])).toBe(true);
    const members = src("plugins/community/src/members.ts");
    expect(members).not.toContain("export async function setTrusted");
    expect(hasAll(members, ["await setMemberTrust(actor, id, opts.action === \"trust\""])).toBe(true);
    const routes = src("plugins/community/src/manage-routes.ts");
    expect(hasAll(routes, ["setMemberTrust(actorId, i.user_id, i.trusted === true"])).toBe(true);
    expect(routes).not.toContain("m.setTrusted(");
  });
  test("override validasi di domain, reason masuk kolom reason", () => {
    const tiers = src("plugins/community/src/tiers.ts");
    expect(hasAll(tiers, ["Unknown override resource type",
      "does not exist in this community. Nothing was granted.",
      "That member is not active. Nothing was granted."])).toBe(true);
    // Reason column: target=userId, detail=facts, reason=reason.
    expect(hasAll(tiers, ["await logAdmin(actor, `member.plan.${transition.action}`, userId,"])).toBe(true);
    expect(tiers).not.toContain("`${userId} ${slot}");
    expect(tiers).not.toContain("`${userId}: ${transition.explanation}`, reason");
    const members = src("plugins/community/src/members.ts");
    expect(hasAll(members, ['await logAdmin(actor, "member.role", userId, next, reason)'])).toBe(true);
    expect(members).not.toContain("reason || next");
    expect(members).not.toContain("`${count} members ${duration");
  });
});

describe("Fase 3 ledger event replay (refund never resurrects)", () => {
  const ev = (seq: number, kind: string, tier: string | null,
    days: number | null, at: string, extra: object = {}) =>
    ({ seq, kind, tier: tier ?? "standard", duration_days: days, amount_idr: 100000,
       created_at: at, source: "payment", source_ref: `o${seq}`, ...extra });
  test("cancelled pending paid plan stays cancelled after refund replay", () => {
    // VIP now, Premium scheduled, member cancels it, then the VIP
    // order is refunded: replay must NOT bring Premium back.
    const plan = replayPlanGrants([
      ev(1, "grant", "vip", 30, "2026-12-01T00:00:00Z", { revoked_at: "2026-12-10T00:00:00Z" }),
      ev(2, "grant", "premium", 30, "2026-12-02T00:00:00Z", { action: "downgrade-scheduled" }),
      ev(3, "cancel", "premium", null, "2026-12-03T00:00:00Z"),
      ev(4, "refund", "vip", null, "2026-12-10T00:00:00Z", { source_ref: "o1" }),
    ], [], new Date("2026-12-11T00:00:00Z"));
    expect(plan.tier).toBe("premium"); // surviving grant, active now
    expect(plan.pending_tier).toBeNull(); // cancelled stays cancelled
  });
  test("scheduled Standard survives refund of an earlier order", () => {
    const plan = replayPlanGrants([
      ev(1, "grant", "premium", 30, "2026-12-01T00:00:00Z"),
      ev(2, "grant", "premium", 30, "2026-12-05T00:00:00Z", { revoked_at: "2026-12-10T00:00:00Z" }),
      ev(3, "schedule", "standard", null, "2026-12-06T00:00:00Z"),
    ], [], new Date("2026-12-11T00:00:00Z"));
    expect(plan.tier).toBe("premium");
    expect(plan.pending_tier).toBe("standard");
    expect(plan.pending_starts_at).toBe(plan.expires_at);
  });
  test("revoke resets in ledger order; later grant survives, earlier dies", () => {
    const plan = replayPlanGrants([
      ev(1, "grant", "vip", 365, "2026-12-01T00:00:00Z"),
      ev(2, "revoke", "standard", null, "2026-12-05T00:00:00Z"),
      ev(3, "grant", "premium", 30, "2026-12-06T00:00:00Z"),
      ev(4, "refund", "premium", null, "2026-12-10T00:00:00Z", { source_ref: "o3" }),
    ], [], new Date("2026-12-11T00:00:00Z"));
    expect(plan.tier).toBe("standard"); // VIP never resurrects
  });
  test("stored credit days honored verbatim, never repriced from offers", () => {
    const offers = [{ id: "v30", tier: "vip" as const, duration_days: 30,
      price_idr: 999999999, active: 1, sort_order: 0 }];
    const plan = replayPlanGrants([
      ev(1, "grant", "premium", 30, "2026-12-01T00:00:00Z"),
      ev(2, "grant", "vip", 30, "2026-12-11T00:00:00Z",
        { action: "upgrade", credit_days: 10 }),
    ], offers, new Date("2026-12-12T00:00:00Z"));
    // 30d + stored 10 credit days from Dec 11, whatever offers say.
    expect(plan.expires_at).toBe("2027-01-20T00:00:00.000Z");
  });
  test("ledger writes are atomic batches with actor+reason events", () => {
    const tiers = src("plugins/community/src/tiers.ts");
    const hasAll = (parts: string[]) => parts.every((x) => tiers.includes(x));
    expect(hasAll(['eventStatement(db, userId, "grant"',
      'eventStatement(db, userId, "schedule"',
      'eventStatement(db, userId, "cancel"',
      'eventStatement(db, userId, "refund"',
      'eventStatement(db, userId, "revoke"',
      "runAtomic(db, [", "guardGrantId: grantId",
      // Audit reason column: refund/cancel pass reason as reason.
      '"member.plan.pending-cancelled", userId,'])).toBe(true);
    expect(tiers).not.toContain("logAdmin(actor, \"member.plan.pending-cancelled\", userId);");
  });
});
