// Architecture reason (mega P2): money/notification dedupe invariants (refund replay, price promise, outbox reclaim); behaviour asserted on DB where possible, retained locks pin the dedupe wiring.
// Stages 4-6 + 11 core (inconsistency audit 2): refund replay,
// price_label single promise, notification/email
// dedupe + stable unsubscribe + outbox reclaim, search audience
// accuracy + email oracle, cache stale stacking, payment method
// required + money audit log.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  joinPricePromise, replayPlanGrants, type OfferRow,
} from "../src/rules";
import { searchCacheKey } from "../src/search-cache";
import { memberWhere } from "../src/members";
import { clearSharedMemo, parseShared, sharedCached } from "../src/shared-cache";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const offer = (tier: OfferRow["tier"], duration_days: number | null, price_idr: number): OfferRow =>
  ({ id: `${tier}:${duration_days}`, tier, duration_days, price_idr, active: 1, sort_order: 0 });
const offers = [offer("premium", 30, 100000), offer("vip", 30, 250000)];
const tiers = (standard: number, premium = 1, vip = 1) => [
  { slot: "standard" as const, active: standard },
  { slot: "premium" as const, active: premium },
  { slot: "vip" as const, active: vip },
];

describe("stage 4 refund replay", () => {
  const g = (tier: string, days: number | null, at: string, revoked = false) =>
    ({ tier, duration_days: days, amount_idr: 100000, created_at: at,
       revoked_at: revoked ? "2026-12-20T00:00:00Z" : null });
  test("refunding the latest extend keeps earlier paid time", () => {
    const plan = replayPlanGrants([
      g("premium", 30, "2026-12-01T00:00:00Z"),
      g("premium", 30, "2026-12-10T00:00:00Z", true), // refunded order
    ], offers, new Date("2026-12-15T00:00:00Z"));
    expect(plan.tier).toBe("premium");
    expect(plan.expires_at).toBe("2026-12-31T00:00:00.000Z"); // first grant only
  });
  test("refunding a superseded grant removes its time from the stack", () => {
    const plan = replayPlanGrants([
      g("premium", 30, "2026-12-01T00:00:00Z", true), // refunded, not latest
      g("premium", 30, "2026-12-05T00:00:00Z"),
    ], offers, new Date("2026-12-15T00:00:00Z"));
    expect(plan.expires_at).toBe("2027-01-04T00:00:00.000Z"); // second grant from its date
  });
  test("timed/referral grants survive a payment refund; all revoked = standard", () => {
    const plan = replayPlanGrants([
      g("premium", 7, "2026-12-10T00:00:00Z"), // timed grant
      g("vip", 30, "2026-12-11T00:00:00Z", true), // refunded payment
    ], offers, new Date("2026-12-12T00:00:00Z"));
    expect(plan.tier).toBe("premium");
    expect(replayPlanGrants([g("vip", 30, "2026-12-11T00:00:00Z", true)],
      offers, new Date("2026-12-12T00:00:00Z")).tier).toBe("standard");
  });
  test("refund door replays, never resets the whole plan", () => {
    const adapter = src("plugins/community/src/payment-adapter.ts");
    expect(adapter).toContain("refundGrant(grant.userId, \"payment\", order.orderId, actor)");
    expect(adapter).not.toContain("revokeTier(grant.userId");
    expect(src("plugins/community/src/referral.ts")).toContain("refundGrant(row.referrer_id, \"referral\"");
    // grant idempotency scoped per member
    expect(src("plugins/community/src/tiers.ts"))
      .toContain("WHERE community_id = ? AND user_id = ? AND source = ? AND source_ref = ?");
    expect(src("plugins/community/src/schema.ts"))
      .toContain("ON community_entitlement_grants (community_id, user_id, source, source_ref)");
  });
});

describe("stage 4 price promise", () => {
  test("standard sold = Free regardless of any label; paid-only = cheapest offer", () => {
    expect(joinPricePromise(tiers(1), offers)).toBe("Free");
    expect(joinPricePromise(tiers(0), offers)).toContain("/month");
    expect(joinPricePromise(tiers(0), [])).toBe("Paid");
    expect(joinPricePromise(tiers(0, 0, 1), offers)).toContain("250");
  });
  test("price_label deleted fully (Henry decision)", () => {
    for (const f of ["src/layouts/CommunityLayout.astro",
      "src/pages/community/[slug]/about.astro",
      "src/pages/community/[slug]/plans.astro",
      "plugins/community/src/tiers.ts",
      "plugins/community/src/admin/PlansTab.tsx"])
      expect(src(f)).not.toContain("price_label:");
    expect(src("plugins/community/src/rules.ts")).not.toContain("price_label:");
    expect(src("plugins/community/src/schema.ts"))
      .toContain("ALTER TABLE community_tiers DROP COLUMN price_label");
    expect(src("src/layouts/CommunityLayout.astro")).toContain("joinPricePromise");
    expect(src("src/pages/community/[slug]/about.astro")).toContain("joinPricePromise");
  });
  test("annual badge is the minimum saving, not the max across tiers", () => {
    const plans = src("src/pages/community/[slug]/plans.astro");
    expect(plans).toContain("Math.min(...annualSavings)");
    expect(plans).not.toContain("Math.max(0, ...[\"premium\",\"vip\"]");
  });
  test("LT-14 trial system deleted total; v46 drops table + columns", () => {
    for (const f of ["src/pages/community/[slug]/plans.astro",
      "src/pages/api/community/plan.ts", "plugins/community/src/tiers.ts",
      "plugins/community/src/rules.ts", "plugins/community/src/admin-team.ts",
      "plugins/community/src/admin/SettingsTab.tsx"])
      expect(src(f)).not.toContain("trial");
    // Schema: trial is never created again; the only mentions are
    // the guarded v46 drops (behaviour proven in schema.test.ts).
    const schema = src("plugins/community/src/schema.ts");
    expect(schema).not.toContain("CREATE TABLE IF NOT EXISTS community_trial_claims");
    expect(schema).not.toContain('addColumn("community", "trial_');
    expect(schema).toContain("DROP TABLE IF EXISTS community_trial_claims");
  });
});

describe("stage 5 notification/email", () => {
  const email = src("plugins/community/src/email.ts");
  test("unsubscribe token hash-only and rotatable (email contract 2026-12-22)", () => {
    // Behaviour: plaintext column is only ever nulled, never written
    // with a token; rotation replaces the hash so old links die.
    expect(email).toContain("unsubscribe_token = NULL");
    expect(email).not.toMatch(/unsubscribe_token\s*=\s*(?!NULL)[?a-z]/);
    expect(email).toContain("unsubscribe_token_hash = excluded.unsubscribe_token_hash");
    expect(src("plugins/community/src/schema.ts")).toContain('"unsubscribe_token", "unsubscribe_token TEXT"');
  });
  test("outbox stuck sending is reclaimed with a claim stamp", () => {
    const engine = src("src/lib/email-outbox.ts");
    expect(engine).toContain("OUTBOX_RECLAIM_MINUTES");
    expect(engine).toContain("status = 'sending', claimed_at = ?");
    expect(engine).toContain("COALESCE(claimed_at, scheduled_at) <= ?");
  });
  test("no Date.now dedupe keys; event identity instead", () => {
    expect(email).not.toMatch(/dedupePrefix:.*Date\.now/);
    expect(email).toContain("dedupeKey: string;");
    expect(src("plugins/community/src/gamification.ts")).toContain("quest-decision:${submissionId}");
  });
  test("event reminder bell deduped and independent of email queue", () => {
    expect(email).not.toContain("if (queued) { const { notify }");
  });
  test("fulfillment promise matches the transition", () => {
    const adapter = src("plugins/community/src/payment-adapter.ts");
    expect(adapter).toContain("result.action === \"downgrade-scheduled\"");
    expect(adapter).toContain("if (!result.duplicate && result.action !== \"noop\")");
    // Outcome line rumahnya adapter (data deklaratif ke receipt
    // payment), bukan email community — satu pintu per ranah.
    expect(adapter).toContain("plan is scheduled");
    expect(email).not.toContain("plan is scheduled");
  });
});

describe("stage 6 search/cache", () => {
  test("member search cache is per-user (author/override accuracy)", () => {
    const a = searchCacheKey("q", "community", 1,
      { activeMember: true, userId: "u1", tier: "standard", level: 1 });
    const b = searchCacheKey("q", "community", 1,
      { activeMember: true, userId: "u2", tier: "standard", level: 1 });
    expect(a).not.toBe(b);
    expect(searchCacheKey("q", "community", 1, { activeMember: true })).toBeNull();
    expect(searchCacheKey("q", "community", 1, { activeMember: false })).toContain("visitor");
  });
  test("member search is name-only by default; email is staff opt-in", () => {
    expect(memberWhere({ search: "a@b" }).where).not.toContain("m.email");
    expect(memberWhere({ search: "a@b", search_email: true }).where).toContain("m.email");
    const search = src("src/pages/community/[slug]/search.astro");
    expect(search).not.toContain("m.display_name || m.email");
  });
  test("shared cache envelope: legacy miss, stale envelope reloads", async () => {
    expect(parseShared(JSON.stringify({ rail: 1 }))).toBeNull();
    expect(parseShared(JSON.stringify({ at: 5, value: { rail: 1 } })))
      .toEqual({ at: 5, value: { rail: 1 } });
    clearSharedMemo();
    const staleKv = {
      get: async () => JSON.stringify({ at: Date.now() - 301_000, value: { v: "stale" } }),
      put: async () => {},
    };
    let loads = 0;
    const out = await sharedCached("test-stale", async () => { loads++; return { v: "fresh" }; }, staleKv);
    expect(out).toEqual({ v: "fresh" });
    expect(loads).toBe(1);
    clearSharedMemo();
  });
  test("gated course catalog search allowed (Henry decision)", () => {
    const classroom = src("plugins/community/src/classroom.ts");
    const search = classroom.slice(classroom.indexOf("export async function searchCourses"),
      classroom.indexOf("export async function hydrateSearchCourses"));
    expect(search).not.toContain("gate_tier =");
    expect(search).toContain("c.status = 'published'");
  });
  test("middleware uses the one cache-header owner", () => {
    const mw = src("src/middleware.ts");
    expect(mw).toContain("cacheHeadersFor({");
    expect(mw).not.toContain("PRIVATE_QUERY_PARAMS.some");
  });
});

describe("stage 11 payment boundary", () => {
  const orders = src("plugins/payment/src/orders.ts");
  test("method required to move money; desk recovery converts first (Stage 2 §3.3)", () => {
    // Internal markPaid still refuses an unselected row outright —
    // never a paid "unselected" order, no mutation claim burned.
    expect(orders).toContain("if (order.method === \"unselected\") return false;");
    // The old dead end is gone: a team-verified late transfer is
    // recovered at the desk by converting to the one bank-transfer
    // door first (audited order.unselected-recovery), proven by
    // behaviour in payment-service.test.ts "unselected recovery:
    // desk mark-paid (pending + expired) and reject-proof".
    expect(orders).not.toContain("Buyer has not picked a payment method yet");
  });
  test("money audit log covers the transitions", () => {
    expect(orders).toContain("CREATE TABLE IF NOT EXISTS payment_audit_log");
    for (const action of ["order.created", "order.method-selected", "order.paid",
      "order.fulfilled", "order.fulfillment-failed", "order.cancelled",
      "order.refunded", "order.proof-submitted", "order.proof-rejected"])
      expect(orders).toContain(`"${action}"`);
  });
  test("pending bank total unique in DB, insert race retries", () => {
    expect(orders).toContain("idx_payment_orders_pending_bank_total");
    expect(orders).toContain("Lost the unique-total race");
  });
});
