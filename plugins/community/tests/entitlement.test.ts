// One active plan + community payment adapter (pure parts).
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  inviteGrantNeeded, planTransition, requireExplicitDuration, resolvePlan,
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
    // notifyPlanActive wiring stays locked in manual-loop.test.ts +
    // notifications-complete.test.ts (Kontrak I: no duplicate lock).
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
