// A2 entitlement grants + community payment adapter (pure parts).
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  effectiveEntitlement, entitlementTimeline, grantExpiry, inviteGrantNeeded, requireExplicitDuration,
} from "../src/rules";
import {
  communityDedupeKey, communityOrderMetadata, communityOrderView,
  parseCommunityOrderGrant, COMMUNITY_RETURN_URL,
} from "../src/payment-adapter";
import { effectiveTierSql } from "../src/schema";
import type { ConfirmedOrder } from "../../payment/src/api";
import type { Order } from "../../payment/src/orders";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const now = new Date("2026-12-14T00:00:00Z");
const grant = (tier: string, expires_at: string | null, revoked_at: string | null = null) =>
  ({ tier, expires_at, revoked_at });

describe("effectiveEntitlement (stacked grants)", () => {
  test("lifetime Premium under timed VIP: VIP now, Premium after VIP expires", () => {
    const grants = [grant("premium", null), grant("vip", "2027-01-13T00:00:00Z")];
    expect(effectiveEntitlement(grants, now)).toEqual({ tier: "vip", expires_at: "2027-01-13T00:00:00Z" });
    expect(effectiveEntitlement(grants, new Date("2027-02-01T00:00:00Z")))
      .toEqual({ tier: "premium", expires_at: null });
  });
  test("timed lower fallback: VIP expiry falls to still-active Premium, then Standard", () => {
    const grants = [grant("vip", "2027-01-13T00:00:00Z"), grant("premium", "2027-06-01T00:00:00Z")];
    expect(effectiveEntitlement(grants, new Date("2027-02-01T00:00:00Z")).tier).toBe("premium");
    expect(effectiveEntitlement(grants, new Date("2027-07-01T00:00:00Z")))
      .toEqual({ tier: "standard", expires_at: null });
  });
  test("lower grant never downgrades higher active; revoked grants ignored", () => {
    const grants = [grant("vip", null), grant("premium", "2027-01-13T00:00:00Z")];
    expect(effectiveEntitlement(grants, now).tier).toBe("vip");
    expect(effectiveEntitlement([grant("vip", null, "2026-12-01T00:00:00Z")], now).tier).toBe("standard");
  });
  test("same tier: lifetime wins over timed, else latest expiry", () => {
    expect(effectiveEntitlement(
      [grant("premium", "2027-01-01T00:00:00Z"), grant("premium", null)], now).expires_at).toBeNull();
    expect(effectiveEntitlement(
      [grant("premium", "2027-01-01T00:00:00Z"), grant("premium", "2027-03-01T00:00:00Z")], now)
      .expires_at).toBe("2027-03-01T00:00:00Z");
  });
});

describe("grantExpiry (stacking)", () => {
  test("same-tier renewal stacks on remaining time", () => {
    expect(grantExpiry([grant("premium", "2027-01-13T00:00:00Z")], "premium", 30, now))
      .toBe("2027-02-12T00:00:00.000Z");
  });
  test("upgrade starts now; lower fallback grant starts now, not deferred", () => {
    expect(grantExpiry([grant("premium", null)], "vip", 30, now)).toBe("2027-01-13T00:00:00.000Z");
    expect(grantExpiry([grant("vip", "2027-06-01T00:00:00Z")], "premium", 365, now))
      .toBe("2027-12-14T00:00:00.000Z");
  });
  test("expired same-tier grant does not stack; lifetime is explicit null", () => {
    expect(grantExpiry([grant("premium", "2026-01-01T00:00:00Z")], "premium", 30, now))
      .toBe("2027-01-13T00:00:00.000Z");
    expect(grantExpiry([], "vip", null, now)).toBeNull();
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

describe("inviteGrantNeeded", () => {
  test("lifetime cover at/above invite tier: do not consume", () => {
    expect(inviteGrantNeeded([grant("premium", null)], "premium", 30, now)).toBe(false);
    expect(inviteGrantNeeded([grant("vip", null)], "premium", null, now)).toBe(false);
  });
  test("timed VIP + lifetime Premium invite: needed (fallback cover)", () => {
    expect(inviteGrantNeeded([grant("vip", "2027-01-13T00:00:00Z")], "premium", null, now)).toBe(true);
  });
  test("higher timed covering whole invite window: not needed; longer invite: needed", () => {
    const vipYear = [grant("vip", "2027-12-14T00:00:00Z")];
    expect(inviteGrantNeeded(vipYear, "premium", 30, now)).toBe(false);
    expect(inviteGrantNeeded([grant("vip", "2027-01-13T00:00:00Z")], "premium", 365, now)).toBe(true);
  });
  test("same-tier timed invite stacks; standard invite never grants", () => {
    expect(inviteGrantNeeded([grant("premium", "2027-01-13T00:00:00Z")], "premium", 30, now)).toBe(true);
    expect(inviteGrantNeeded([], "standard", null, now)).toBe(false);
  });
});

const confirmed = (over: Partial<ConfirmedOrder>): ConfirmedOrder => ({
  id: "order-1", sourcePlugin: "community", productRef: "premium",
  userId: "u1", buyerEmail: "a@b.c", buyerName: "A",
  snapshot: null, metadata: {}, currency: "IDR",
  amountIdr: 100000, total: 100000, method: "manual-bank", ...over,
});

describe("parseCommunityOrderGrant (adapter fulfillment)", () => {
  test("metadata wins: tier + duration from metadata", () => {
    expect(parseCommunityOrderGrant(confirmed({
      metadata: { community_id: "sdq", tier: "vip", offer_id: "o1", duration_days: 365 },
    }))).toEqual({ userId: "u1", slot: "vip", durationDays: 365 });
  });
  test("lifetime offer: explicit null duration grants lifetime", () => {
    expect(parseCommunityOrderGrant(confirmed({
      metadata: { community_id: "sdq", tier: "premium", duration_days: null },
    })).durationDays).toBeNull();
  });
  test("legacy order: snapshot fallback (synthesized from legacy columns)", () => {
    expect(parseCommunityOrderGrant(confirmed({
      snapshot: {
        sourcePlugin: "community", productRef: "premium", title: "Premium membership",
        benefits: [], amountIdr: 100000, offerId: "o1", durationDays: 30,
      },
    }))).toEqual({ userId: "u1", slot: "premium", durationDays: 30 });
  });
  test("missing duration fails fulfillment instead of silent lifetime", () => {
    expect(() => parseCommunityOrderGrant(confirmed({}))).toThrow("missing its access duration");
  });
  test("guest order and foreign community are refused", () => {
    expect(() => parseCommunityOrderGrant(confirmed({
      userId: null, metadata: { tier: "premium", duration_days: 30 },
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
    expect(COMMUNITY_RETURN_URL).toBe("/community/sdq/checkout?order={order_id}");
  });
  test("compat view fills legacy tier fields from metadata", () => {
    const view = communityOrderView({
      id: "o1", community_id: null, tier: null, product_ref: "premium",
      offer_id: null, duration_days: null,
      metadata: JSON.stringify({ community_id: "sdq", tier: "premium", offer_id: "off1", duration_days: 30 }),
    } as unknown as Order);
    expect(view.tier).toBe("premium");
    expect(view.community_id).toBe("sdq");
    expect(view.offer_id).toBe("off1");
    expect(view.duration_days).toBe(30);
  });
});

describe("A2 wiring (source guards)", () => {
  test("handler registered in createPlugin and payment route isolate", () => {
    expect(src("plugins/community/src/plugin.ts")).toContain("registerCommunityPaymentHandler()");
    expect(src("src/pages/api/payment.ts")).toContain("registerCommunityPaymentHandler()");
    expect(src("src/pages/api/payment.ts")).toContain("createCommunityOrder");
    expect(src("src/pages/api/payment.ts")).not.toContain("createOrder(user");
  });
  test("no silent-lifetime grant paths remain (only revoke/leave reset)", () => {
    for (const f of ["invites.ts", "members.ts", "payment-adapter.ts"]) {
      expect(src(`plugins/community/src/${f}`)).not.toContain("tier_expires_at = NULL");
    }
    const tiers = src("plugins/community/src/tiers.ts");
    // The single NULL reset in tiers.ts is revokeTier (explicit reset).
    expect(tiers.match(/tier_expires_at = NULL/g)).toHaveLength(1);
    expect(tiers).toContain("export async function grantEntitlement");
    expect(tiers).not.toContain("grantTier");
  });
  test("effective tier SQL is grants-based with ISO now comparison", () => {
    const sql = effectiveTierSql("m.community_id", "m.user_id");
    expect(sql).toContain("community_entitlement_grants");
    expect(sql).toContain("strftime('%Y-%m-%dT%H:%M:%SZ', 'now')");
    expect(src("plugins/community/src/schema.ts")).toContain("community_entitlement_grants");
    expect(src("plugins/community/src/schema.ts")).toContain("'backfill:' || community_id");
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

test("entitlementTimeline shows fallback after higher tier expires", () => {
  const now = new Date("2026-12-14T00:00:00Z");
  const segs = entitlementTimeline([
    { tier: "vip", expires_at: "2027-01-13T00:00:00Z" },
    { tier: "premium", expires_at: "2027-01-20T00:00:00Z" },
  ], now);
  expect(segs.map((s) => [s.tier, s.expires_at?.slice(0, 10)]))
    .toEqual([["vip", "2027-01-13"], ["premium", "2027-01-20"]]);
});
