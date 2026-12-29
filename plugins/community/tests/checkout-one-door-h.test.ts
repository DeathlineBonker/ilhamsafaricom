// Kontrak H slice 1: checkout satu pintu. Entry bertier diketahui
// langsung checkout tier terpilih (Plans dilewati); upgrade/extend
// sederhana order langsung /pay; confirm hanya downgrade / plan
// terjadwal / kredit material / retired / tanpa harga; harga selalu
// suffix periode dari satu formatter; anon sign-in kembali ke
// checkout yang sama; buyer memilih metode, bukan gateway.
// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { joinPricePromise, priceWithPeriod, type OfferRow, type ResolvedPlan } from "../src/rules";
import { checkoutDecision, defaultCheckoutOffer, MATERIAL_CREDIT_DAYS, type CheckoutPreview } from "../src/payment-adapter";
import { checkoutPath, decideLanding } from "../src/intent";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

const offer = (over: Partial<OfferRow> = {}): OfferRow => ({
  id: "o1", tier: "premium", duration_days: 30, price_idr: 100000,
  active: 1, sort_order: 0, ...over,
});
const plan = (over: Partial<ResolvedPlan> = {}): ResolvedPlan => ({
  tier: "standard", expires_at: null, pending_tier: null,
  pending_duration_days: null, pending_starts_at: null,
  pending_price_idr: null, price_idr: null, duration_days: null,
  read_only: false, grace_until: null, ...over,
});
const preview = (
  current: ResolvedPlan,
  transition: Partial<CheckoutPreview["transition"]> = {},
  off: OfferRow = offer(),
): CheckoutPreview => ({
  current, offer: off,
  transition: {
    action: "upgrade", tier: off.tier, expires_at: "2027-01-01T00:00:00.000Z",
    pending_tier: null, pending_duration_days: null, pending_starts_at: null,
    pending_price_idr: null, price_idr: off.price_idr,
    duration_days: off.duration_days, credit_days: 0, remaining_days: 0,
    explanation: "", ...transition,
  },
});
const decide = (over: Partial<Parameters<typeof checkoutDecision>[0]> = {}) =>
  checkoutDecision({ slot: "premium", offer: offer(), retired: false, preview: preview(plan()), ...over });

describe("one price+period formatter (Plans/checkout/join-bar)", () => {
  test("monthly /month, annual /year, lifetime no suffix", () => {
    expect(priceWithPeriod(100000, 30)).toContain("/month");
    expect(priceWithPeriod(1000000, 365)).toContain("/year");
    expect(priceWithPeriod(5000000, null)).not.toContain("/");
    expect(priceWithPeriod(100000, 30)).toBe(`${priceWithPeriod(100000, null)}/month`);
  });
  test("join-bar promise renders through the same formatter", () => {
    const tiers = [
      { slot: "standard" as const, active: 0 },
      { slot: "premium" as const, active: 1 },
      { slot: "vip" as const, active: 1 },
    ];
    expect(joinPricePromise(tiers, [offer()])).toBe(priceWithPeriod(100000, 30));
    expect(joinPricePromise(tiers, [offer({ duration_days: null, price_idr: 5000000 })]))
      .toBe(priceWithPeriod(5000000, null));
  });
  test("Plans and checkout render priceWithPeriod, never bare price", () => {
    const plans = src("src/pages/community/[slug]/plans.astro");
    const checkout = src("src/pages/community/[slug]/checkout.astro");
    expect(plans).toContain("priceWithPeriod(o.price_idr, o.duration_days)");
    expect(plans).not.toContain("toggle already says the period");
    expect(checkout).toContain("priceWithPeriod(confirmOffer.price_idr, confirmOffer.duration_days)");
    expect(src("plugins/community/src/rules.ts")).toContain("return priceWithPeriod(cheapest.price_idr");
  });
});

describe("server preview owns the confirm decision", () => {
  test("simple upgrade and extend go direct to /pay", () => {
    expect(decide()).toEqual({ needsConfirm: false, reasons: [] });
    expect(decide({ preview: preview(plan({ tier: "premium" }), { action: "extend" }) }).needsConfirm).toBe(false);
    // Small credit conversion stays simple.
    expect(decide({ slot: "vip", offer: offer({ tier: "vip" }),
      preview: preview(plan({ tier: "premium" }), { credit_days: 5, remaining_days: 12 }) }).needsConfirm).toBe(false);
  });
  test("downgrade, scheduled plan and material credit confirm", () => {
    expect(decide({ preview: preview(plan({ tier: "vip" }),
      { action: "downgrade-scheduled", pending_tier: "premium" }) }).reasons).toContain("downgrade");
    expect(decide({ preview: preview(plan({
      tier: "vip", expires_at: "2027-01-01T00:00:00.000Z",
      pending_tier: "premium", pending_duration_days: 30,
      pending_starts_at: "2027-01-01T00:00:00.000Z", pending_price_idr: 100000,
    })) }).reasons).toContain("scheduled-plan");
    expect(decide({ slot: "vip", offer: offer({ tier: "vip" }),
      preview: preview(plan({ tier: "premium" }),
        { credit_days: MATERIAL_CREDIT_DAYS, remaining_days: 90 }) }).reasons).toContain("material-credit");
    // Losing a month or more in conversion is material too.
    expect(decide({ slot: "vip", offer: offer({ tier: "vip" }),
      preview: preview(plan({ tier: "premium" }),
        { credit_days: 10, remaining_days: 10 + MATERIAL_CREDIT_DAYS }) }).reasons).toContain("material-credit");
  });
  test("retired, no price, rejected preview and noop confirm", () => {
    expect(decide({ retired: true }).reasons).toContain("retired");
    expect(decide({ offer: null }).reasons).toContain("no-price");
    expect(decide({ offer: offer({ price_idr: 0 }) }).reasons).toContain("no-price");
    expect(decide({ preview: { error: "blocked" } }).reasons).toContain("preview-rejected");
    expect(decide({ preview: preview(plan({ tier: "premium" }), { action: "noop" }) }).reasons)
      .toContain("already-active");
  });
  test("default period: monthly, then annual, then lifetime", () => {
    const offers = [
      offer({ id: "life", duration_days: null, price_idr: 5000000 }),
      offer({ id: "year", duration_days: 365, price_idr: 1000000 }),
      offer({ id: "month", duration_days: 30 }),
      offer({ id: "vip-month", tier: "vip" }),
      offer({ id: "off", active: 0 }),
    ];
    expect(defaultCheckoutOffer(offers, "premium")?.id).toBe("month");
    expect(defaultCheckoutOffer(offers.filter((o) => o.id !== "month"), "premium")?.id).toBe("year");
    expect(defaultCheckoutOffer([offers[0]], "premium")?.id).toBe("life");
    expect(defaultCheckoutOffer([], "premium")).toBeNull();
  });
});

describe("tier-known entries skip Plans; generic entries choose there", () => {
  test("classroom, course and post gates link checkout with tier selected", () => {
    for (const p of [
      "src/pages/community/[slug]/classroom/index.astro",
      "src/pages/community/[slug]/classroom/[course].astro",
    ]) {
      const s = src(p);
      expect(s).toContain('checkoutPath("premium")');
      expect(s).toContain('checkoutPath("vip")');
      expect(s).not.toContain('label: "Upgrade to Premium", href: `${COMMUNITY_PATH}/plans`');
    }
    const post = src("src/components/community/PostModal.astro");
    expect(post).toContain("checkoutPath(gateResult.denyReason");
    // Pola A: header Upgrade is the one tier-known door — Premium
    // heading to VIP goes straight to VIP checkout; Profile
    // carries no second Upgrade/checkout copy.
    expect(src("src/layouts/CommunityLayout.astro")).toContain(
      'viewerTier === "premium" && upgradeTarget === "vip" ? checkoutPath("vip")');
    const profile = src("src/pages/community/[slug]/profile.astro");
    expect(profile).not.toContain('checkoutPath("vip")');
    expect(profile).not.toContain(">Upgrade</a>");
    expect(profile).not.toContain("Upgrade to VIP");
    // Generic choice stays on Plans (rail UPGRADE, composer upgrade).
    expect(src("src/layouts/CommunityLayout.astro")).toContain("`${base}/plans`");
    // Generic gate CTA contract: destination is Plans, label means
    // upgrade — the exact sentence is free to change.
    const gateCta = src("src/pages/community/[slug]/index.astro")
      .match(/secondaryLabel="([^"]+)" secondaryHref=\{`\$\{COMMUNITY_PATH\}\/plans`\}/);
    expect(gateCta).not.toBeNull();
    expect(gateCta![1]).toMatch(/upgrade/i);
  });
  test("Plans CTA direct-creates simple orders; checkout auto-creates only when direct", () => {
    const plans = src("src/pages/community/[slug]/plans.astro");
    expect(plans).toContain("checkoutDecision({ slot: o.tier");
    expect(plans).toContain('span?.dataset.offerDirect !== "1"');
    expect(plans).toContain('action: "create-order"');
    const checkout = src("src/pages/community/[slug]/checkout.astro");
    expect(checkout).toContain("checkoutDecision({ slot: confirmTier");
    expect(checkout).toContain('data-auto="1"');
    expect(checkout).toContain('createBtn?.dataset.auto === "1"');
    expect(checkout).toContain("defaultCheckoutOffer(offers, confirmTier)");
  });
  test("anon sign-in returns to the same checkout (plan + offer intact)", () => {
    expect(checkoutPath("premium")).toBe("/community/sdq/checkout?tier=premium");
    expect(checkoutPath("vip", "o 1")).toBe("/community/sdq/checkout?tier=vip&offer=o%201");
    // Tier known, period not: checkout defaults it — no Plans reselection.
    expect(decideLanding({ role: 10, status: null, intent: { plan: "premium" } }))
      .toBe("/community/sdq/checkout?tier=premium");
    expect(decideLanding({ role: 10, status: null, intent: { plan: "premium", offer: "o1" } }))
      .toBe("/community/sdq/checkout?tier=premium&offer=o1");
    const checkout = src("src/pages/community/[slug]/checkout.astro");
    expect(checkout).toContain("sign-in?plan=${anonPlan}");
    expect(checkout).toContain("&offer=${encodeURIComponent(anonOffer)}");
    // Anon locked paid post carries the tier into sign-in.
    expect(src("src/components/community/PostModal.astro")).toContain("sign-in?plan=${gate.tier}");
  });
  test("buyer chooses a method, never sees a gateway name", () => {
    for (const p of [
      "src/pages/community/[slug]/plans.astro",
      "src/pages/community/[slug]/checkout.astro",
      "src/pages/community/[slug]/classroom/index.astro",
      "src/components/community/PostModal.astro",
    ]) expect(src(p).toLowerCase()).not.toMatch(/xendit|mayar|stripe|singapay|moota/);
  });
});

describe("Fase 3B honest plans + checkout summary", () => {
  const plans = src("src/pages/community/[slug]/plans.astro");
  const checkout = src("src/pages/community/[slug]/checkout.astro");
  test("Most popular follows member_count data, never a hardcoded slot", () => {
    expect(plans).not.toContain('tier.slot === "premium" && soldSlots.length > 1');
    expect(plans).toContain("member_count");
    expect(plans).toContain("tier.slot === popularSlot");
    // Tie or zero members = no badge.
    expect(plans).toContain("winners.length === 1");
    expect(plans).toContain("max <= 0");
  });
  test("Plans shows member count, method and Terms refund sentence", () => {
    expect(plans).toContain("memberCount > 0");
    expect(plans).toContain("in this community");
    expect(plans).toContain("bank transfer at the exact checkout total, including the unique code");
    expect(plans).toContain("Verified mistaken payments are refunded or credited.");
  });
  test("checkout summary renders before order creation, direct and confirm", () => {
    expect(checkout.split("data-checkout-summary").length - 1).toBe(2);
    expect(checkout).toContain("summaryRows");
    expect(checkout).toContain("+ unique code — exact total on the next step");
    expect(checkout).toContain('["Method", "Bank transfer"]');
    expect(checkout).toContain("Verified mistaken payments are refunded or credited.");
    expect(checkout).toContain("Credit included");
  });
  test("direct no-JS fallback: button not hidden, status starts empty", () => {
    expect(checkout).not.toContain('data-auto="1" hidden');
    expect(checkout).not.toContain('role="status">Creating order…</p>');
    // Failure re-enables the same visible button (Plans parity).
    expect(checkout).toContain("createBtn.disabled = false");
  });
});
