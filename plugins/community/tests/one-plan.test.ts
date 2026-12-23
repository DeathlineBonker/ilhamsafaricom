// One active plan + unified resource gate (v17): upgrade credit math,
// renew stacking, scheduled/immediate downgrade, grace, migration
// fairness, gate enforcement shapes, derived benefits, offer periods.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  assertPendingPaidPlanKept, derivedBenefits, gateForResource, migrateStackedGrants,
  pendingPaidPlanWarning, planTransition,
  postGate, requireOfferDuration, resolveGate, resolvePlan,
  type OfferRow, type ResourceGateRow,
} from "../src/rules";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const now = new Date("2026-12-14T00:00:00Z");
const offer = (tier: OfferRow["tier"], duration_days: number | null, price_idr: number): OfferRow =>
  ({ id: `${tier}:${duration_days}`, tier, duration_days, price_idr, active: 1, sort_order: 0 });
const offers = [offer("premium", 30, 100000), offer("vip", 30, 250000),
  offer("premium", 365, 1000000), offer("vip", 365, 2500000)];

describe("upgrade credit math", () => {
  test("credit_days = remaining * old_daily/new_daily, expiry = now + duration + credit", () => {
    // Premium 30d left at Rp100k/30d; VIP offer Rp250k/30d.
    // credit = 30 * (100000/30) / (250000/30) = 12 days.
    const t = planTransition(
      { tier: "premium", expires_at: "2027-01-13T00:00:00Z", price_idr: 100000, duration_days: 30 },
      { tier: "vip", duration_days: 30, price_idr: 250000 }, now);
    expect(t.action).toBe("upgrade");
    expect(t.remaining_days).toBe(30);
    expect(t.credit_days).toBe(12);
    expect(t.expires_at).toBe("2027-01-25T00:00:00.000Z"); // now + 42d
    expect(t.explanation).toContain("12 credit days");
  });
  test("fractional remaining days convert proportionally", () => {
    const t = planTransition(
      { tier: "premium", expires_at: "2026-12-29T00:00:00Z", price_idr: 100000, duration_days: 30 },
      { tier: "vip", duration_days: 365, price_idr: 2500000 }, now);
    // remaining 15d; old daily 3333.33, new daily 6849.32 -> 7.3 credit days
    expect(t.credit_days).toBe(7.3);
  });
  test("unknown price basis: zero credit, explained; lifetime upgrade needs no credit", () => {
    const t = planTransition(
      { tier: "premium", expires_at: "2027-01-13T00:00:00Z" },
      { tier: "vip", duration_days: 30, price_idr: 0 }, now);
    expect(t.credit_days).toBe(0);
    const life = planTransition(
      { tier: "premium", expires_at: "2027-01-13T00:00:00Z", price_idr: 100000, duration_days: 30 },
      { tier: "vip", duration_days: null, price_idr: 5000000 }, now);
    expect(life).toMatchObject({ action: "upgrade", expires_at: null });
  });
  test("lifetime lower + timed higher is refused, lifetime higher works", () => {
    expect(() => planTransition({ tier: "premium", expires_at: null },
      { tier: "vip", duration_days: 30, price_idr: 250000 }, now)).toThrow("lifetime Premium");
    expect(planTransition({ tier: "premium", expires_at: null },
      { tier: "vip", duration_days: null, price_idr: 5000000 }, now).tier).toBe("vip");
  });
});

describe("renew stacking + downgrade", () => {
  test("renew extends from expiry and keeps a scheduled paid plan, shifted (P0-A)", () => {
    const t = planTransition(
      { tier: "vip", expires_at: "2027-01-13T00:00:00Z", pending_tier: "premium",
        pending_duration_days: 30, pending_starts_at: "2027-01-13T00:00:00Z",
        pending_price_idr: 100000 },
      { tier: "vip", duration_days: 365, price_idr: 2500000 }, now);
    expect(t).toMatchObject({ action: "extend", expires_at: "2028-01-13T00:00:00.000Z",
      pending_tier: "premium", pending_duration_days: 30,
      pending_starts_at: "2028-01-13T00:00:00.000Z", pending_price_idr: 100000 });
    expect(t.explanation).toContain("scheduled Premium plan then starts");
  });
  test("renew clears a pending Standard (free, nothing paid to lose)", () => {
    const t = planTransition(
      { tier: "vip", expires_at: "2027-01-13T00:00:00Z", pending_tier: "standard",
        pending_duration_days: null, pending_starts_at: "2027-01-13T00:00:00Z" },
      { tier: "vip", duration_days: 30, price_idr: 250000 }, now);
    expect(t).toMatchObject({ action: "extend", pending_tier: null });
  });
  test("downgrade scheduled: current plan kept, pending starts at expiry", () => {
    const t = planTransition(
      { tier: "vip", expires_at: "2027-01-13T00:00:00Z", price_idr: 250000, duration_days: 30 },
      { tier: "premium", duration_days: 30, price_idr: 100000 }, now);
    expect(t).toMatchObject({ action: "downgrade-scheduled", tier: "vip",
      expires_at: "2027-01-13T00:00:00Z", pending_tier: "premium",
      pending_starts_at: "2027-01-13T00:00:00Z", pending_duration_days: 30 });
    // And it activates then.
    expect(resolvePlan(t, new Date("2027-01-14T00:00:00Z")))
      .toMatchObject({ tier: "premium", expires_at: "2027-02-12T00:00:00.000Z" });
  });
  test("downgrade immediate forfeits; standard scheduled/immediate; lifetime cannot schedule", () => {
    const vip = { tier: "vip", expires_at: "2027-01-13T00:00:00Z" };
    expect(planTransition(vip, { tier: "premium", duration_days: 30, price_idr: 100000, mode: "immediate" }, now))
      .toMatchObject({ action: "downgrade-immediate", tier: "premium", expires_at: "2027-01-13T00:00:00.000Z" });
    expect(planTransition(vip, { tier: "standard", duration_days: null }, now))
      .toMatchObject({ action: "downgrade-scheduled", pending_tier: "standard" });
    expect(planTransition(vip, { tier: "standard", duration_days: null, mode: "immediate" }, now))
      .toMatchObject({ action: "downgrade-immediate", tier: "standard" });
    expect(() => planTransition({ tier: "vip", expires_at: null },
      { tier: "standard", duration_days: null }, now)).toThrow("no expiry to schedule");
  });
  test("trial shape: standard -> premium 7d -> grace -> standard", () => {
    const t = planTransition({ tier: "standard", expires_at: null },
      { tier: "premium", duration_days: 7, price_idr: 0 }, now);
    expect(t.expires_at).toBe("2026-12-21T00:00:00.000Z");
    expect(resolvePlan(t, new Date("2026-12-23T00:00:00Z")))
      .toMatchObject({ tier: "premium", read_only: true });
    expect(resolvePlan(t, new Date("2026-12-25T00:00:00Z")).tier).toBe("standard");
  });
});

describe("migration fairness (stacked grants -> one plan)", () => {
  test("staging shape: VIP to Jan 13 + Premium to Jan 20 converts Premium value to VIP credit", () => {
    const t = migrateStackedGrants([
      { tier: "vip", expires_at: "2027-01-13T00:00:00Z" },
      { tier: "premium", expires_at: "2027-01-20T00:00:00Z" },
    ], offers, now);
    // Premium remaining 37d * (100000/30)/(250000/30) = 14.8 credit days
    // on top of VIP expiry Jan 13 -> Jan 27 19:12 UTC. Total paid value
    // preserved; expiry is beyond the furthest grant date.
    expect(t.tier).toBe("vip");
    expect(t.credit_days).toBe(14.8);
    expect(t.expires_at).toBe("2027-01-27T19:12:00.000Z");
    expect(t.pending_tier).toBeNull();
  });
  test("no offer prices: furthest expiry preserved via pending plan", () => {
    const t = migrateStackedGrants([
      { tier: "vip", expires_at: "2027-01-13T00:00:00Z" },
      { tier: "premium", expires_at: "2027-01-20T00:00:00Z" },
    ], [], now);
    expect(t).toMatchObject({ tier: "vip", expires_at: "2027-01-13T00:00:00Z",
      pending_tier: "premium", pending_duration_days: 7,
      pending_starts_at: "2027-01-13T00:00:00Z" });
  });
  test("lifetime lower becomes pending lifetime; lifetime top covers all", () => {
    expect(migrateStackedGrants([
      { tier: "vip", expires_at: "2027-01-13T00:00:00Z" },
      { tier: "premium", expires_at: null },
    ], offers, now)).toMatchObject({ tier: "vip", pending_tier: "premium", pending_duration_days: null });
    expect(migrateStackedGrants([
      { tier: "vip", expires_at: null },
      { tier: "premium", expires_at: "2027-01-20T00:00:00Z" },
    ], offers, now)).toMatchObject({ tier: "vip", expires_at: null, pending_tier: null });
  });
  test("expired/revoked grants do not resurrect; grace grant keeps read-only plan", () => {
    expect(migrateStackedGrants([
      { tier: "vip", expires_at: "2026-01-01T00:00:00Z" },
      { tier: "premium", expires_at: null, revoked_at: "2026-12-01T00:00:00Z" },
    ], offers, now).tier).toBe("standard");
    const grace = migrateStackedGrants(
      [{ tier: "premium", expires_at: "2026-12-13T00:00:00Z" }], offers, now);
    expect(resolvePlan(grace, now)).toMatchObject({ tier: "premium", read_only: true });
  });
});

describe("offer periods", () => {
  test("only 30/365/lifetime offers can be created", () => {
    expect(requireOfferDuration(30)).toBe(30);
    expect(requireOfferDuration(365)).toBe(365);
    expect(requireOfferDuration(null)).toBeNull();
    expect(() => requireOfferDuration(7)).toThrow("30 days, 365 days, or lifetime");
    expect(() => requireOfferDuration(90)).toThrow("30 days, 365 days, or lifetime");
    expect(src("plugins/community/src/tiers.ts")).toContain("requireOfferDuration");
    expect(src("plugins/community/src/admin/PlansTab.tsx")).toContain('value="365"');
  });
});

describe("unified gate enforcement (quest/event/category/post)", () => {
  const actor = (tier: string, level = 1) =>
    ({ loggedIn: true, activeMember: true, tier, level });
  const check = (gate: { tier: string; level: number }, a: ReturnType<typeof actor>) =>
    resolveGate([{ gate_tier: gate.tier, gate_level: gate.level, gate_mode: "custom" }], a);
  test("quest/event level is enforced after tier", () => {
    const gate = gateForResource({ gate_tier: "premium", gate_level: 3 });
    expect(check(gate, actor("standard", 9)).denyReason).toBe("tier:premium");
    expect(check(gate, actor("premium", 2)).denyReason).toBe("level:3");
    expect(check(gate, actor("premium", 3)).allowed).toBe(true);
    expect(check(gate, actor("vip", 3)).allowed).toBe(true);
  });
  test("gate_tier is the one audience (standard alias -> member)", () => {
    expect(gateForResource({ gate_tier: "vip" })).toEqual({ tier: "vip", level: 0 });
    expect(gateForResource({ gate_tier: "standard" })).toEqual({ tier: "member", level: 0 });
    expect(gateForResource({})).toEqual({ tier: "member", level: 0 });
  });
  test("category gate is the post gate (legacy per-post rows still read stricter)", () => {
    const inherited = postGate({ gate_tier: null, category_gate_tier: "premium", category_gate_level: 2 });
    expect(inherited).toEqual({ tier: "premium", level: 2 });
    expect(check(inherited, actor("standard", 9)).allowed).toBe(false);
    const own = postGate({ gate_tier: "vip", gate_level: 0, category_gate_tier: "free" });
    expect(check(own, actor("premium", 9)).denyReason).toBe("tier:vip");
    expect(postGate({})).toEqual({ tier: "free", level: 0 });
    // Audience can narrow, never widen past the category gate.
    expect(postGate({ gate_tier: "free", gate_level: 0, category_gate_tier: "premium", category_gate_level: 2 }))
      .toEqual({ tier: "premium", level: 2 });
  });
  test("write paths enforce gate + grace + read-only category (source guards)", () => {
    const feed = src("plugins/community/src/feed.ts");
    expect(feed).toContain("This category is read-only.");
    expect(feed).toContain("This post is for a higher tier");
    expect(feed).toContain("assertPlanCanWrite");
    expect(src("plugins/community/src/gamification.ts")).toContain("gateForResource(quest)");
    expect(src("plugins/community/src/events.ts")).toContain("gateForResource(event)");
    expect(src("plugins/community/src/tiers.ts")).toContain("3-day grace period (read-only)");
  });
});

describe("derived benefits (promised = unlocked)", () => {
  const resources: ResourceGateRow[] = [
    { kind: "course", id: "c1", title: "Foundations", gate_tier: "member", gate_level: 0 },
    { kind: "course", id: "c2", title: "Deep Work", gate_tier: "premium", gate_level: 0 },
    { kind: "course", id: "c3", title: "VIP Studio", gate_tier: "vip", gate_level: 3 },
    { kind: "quest", id: "q1", title: "Ship it", gate_tier: "premium", gate_level: 2 },
    { kind: "event", id: "e1", title: "Live Q&A", gate_tier: "free", gate_level: 0 },
    { kind: "category", id: "cat1", title: "Announcements", gate_tier: "free", gate_level: 0, read_only: true },
    { kind: "category", id: "cat2", title: "VIP Lounge", gate_tier: "vip", gate_level: 0 },
    { kind: "lesson", id: "l1", title: "Inherited lesson", gate_tier: "premium", gate_level: 0, gate_mode: "inherit" },
    { kind: "post", id: "p1", title: "Premium post", gate_tier: "premium", gate_level: 0 },
  ];
  test("each tier only promises what its audience unlocks", () => {
    const b = derivedBenefits(resources);
    expect(b.standard.counts).toMatchObject({ course: 1, quest: 0, event: 1, category: 1, post: 0 });
    expect(b.premium.counts).toMatchObject({ course: 2, quest: 1, category: 1, post: 1, lesson: 0 });
    expect(b.vip.counts).toMatchObject({ course: 3, category: 2 });
    expect(b.standard.names.course.join(" ")).not.toContain("Deep Work");
    expect(b.premium.names.course).toContain("Deep Work");
    expect(b.vip.names.course).toContain("VIP Studio (Level 3)");
    expect(b.premium.names.quest).toContain("Ship it (Level 2)");
  });
  test("matrix + plans wiring exists", () => {
    expect(src("plugins/community/src/admin/ResourcesTab.tsx")).toContain("resource × tier");
    expect(src("plugins/community/src/admin/ResourcesTab.tsx")).toContain("bulk-set");
    expect(src("src/pages/community/[slug]/plans.astro")).toContain("planBenefits");
    expect(src("src/pages/community/[slug]/checkout.astro")).toContain("credit days");
  });
});

describe("P0-A scheduled paid plan is never silently overwritten", () => {
  // VIP until 2027-01-13, then a paid Premium year already scheduled.
  const vipPendingPremium = {
    tier: "vip", expires_at: "2027-01-13T00:00:00Z", price_idr: 250000, duration_days: 30,
    pending_tier: "premium", pending_duration_days: 365,
    pending_starts_at: "2027-01-13T00:00:00Z", pending_price_idr: 1000000,
  };
  test("warning names the plan, length, start and amount paid", () => {
    const w = pendingPaidPlanWarning(vipPendingPremium, now);
    expect(w).toContain("scheduled Premium plan (365 days starting");
    expect(w).toContain("paid");
    expect(pendingPaidPlanWarning({ tier: "vip", expires_at: "2027-01-13T00:00:00Z",
      pending_tier: "standard", pending_starts_at: "2027-01-13T00:00:00Z" }, now)).toBeNull();
  });
  test("referral/invite/assign grant of the pending tier, shorter or equal, is rejected", () => {
    for (const days of [30, 365])
      expect(() => planTransition(vipPendingPremium,
        { tier: "premium", duration_days: days, price_idr: 0 }, now))
        .toThrow("scheduled Premium plan");
    expect(() => planTransition(vipPendingPremium,
      { tier: "premium", duration_days: 30, price_idr: 0 }, now))
      .toThrow("Cancel the scheduled plan on Plans first");
  });
  test("a longer plan of the pending tier replaces it openly, never shorter", () => {
    const t = planTransition(
      { ...vipPendingPremium, pending_duration_days: 30, pending_price_idr: 100000 },
      { tier: "premium", duration_days: 365, price_idr: 1000000 }, now);
    expect(t).toMatchObject({ action: "downgrade-scheduled", pending_tier: "premium",
      pending_duration_days: 365, pending_starts_at: "2027-01-13T00:00:00Z" });
    expect(t.explanation).toContain("replaces the scheduled Premium plan (30 days) with a longer one");
    const life = planTransition(vipPendingPremium,
      { tier: "premium", duration_days: null, price_idr: 3000000 }, now);
    expect(life.pending_duration_days).toBeNull();
  });
  test("assign Standard scheduled over a scheduled paid plan is rejected; immediate is explicit", () => {
    expect(() => planTransition(vipPendingPremium,
      { tier: "standard", duration_days: null }, now)).toThrow("scheduled Premium plan");
    const t = planTransition(vipPendingPremium,
      { tier: "standard", duration_days: null, mode: "immediate" }, now);
    expect(t).toMatchObject({ action: "downgrade-immediate", tier: "standard", pending_tier: null });
    expect(t.explanation).toContain("scheduled Premium plan is removed");
  });
  test("immediate paid downgrade, lifetime extend and upgrade over it are rejected", () => {
    expect(() => planTransition(vipPendingPremium,
      { tier: "premium", duration_days: 30, price_idr: 100000, mode: "immediate" }, now))
      .toThrow("scheduled Premium plan");
    expect(() => planTransition(vipPendingPremium,
      { tier: "vip", duration_days: null, price_idr: 5000000 }, now))
      .toThrow("scheduled Premium plan");
    expect(() => planTransition(
      { tier: "standard", expires_at: null, pending_tier: "premium",
        pending_duration_days: 365, pending_starts_at: "2027-01-13T00:00:00Z" },
      { tier: "vip", duration_days: 30, price_idr: 250000 }, now))
      .toThrow("scheduled Premium plan");
  });
  test("explicit replace_pending confirmation discards it, explained", () => {
    const t = planTransition(vipPendingPremium,
      { tier: "premium", duration_days: 30, price_idr: 100000, mode: "immediate",
        replace_pending: true }, now);
    expect(t).toMatchObject({ action: "downgrade-immediate", tier: "premium", pending_tier: null });
    expect(t.explanation).toContain("scheduled Premium plan is removed");
  });
  test("checkout snapshot guard: extend preserves shifted, dropping snapshot rejected", () => {
    const snapshot = planTransition(
      { tier: "vip", expires_at: "2027-01-13T00:00:00Z" },
      { tier: "vip", duration_days: 30, price_idr: 250000 }, now);
    const kept = assertPendingPaidPlanKept(vipPendingPremium, snapshot, { now });
    expect(kept).toMatchObject({ pending_tier: "premium", pending_duration_days: 365,
      pending_starts_at: kept.expires_at });
    const dropping = planTransition(
      { tier: "vip", expires_at: "2027-01-13T00:00:00Z" },
      { tier: "premium", duration_days: 30, price_idr: 100000, mode: "immediate" }, now);
    expect(() => assertPendingPaidPlanKept(vipPendingPremium, dropping, { now }))
      .toThrow("scheduled Premium plan");
  });
  test("every grant door is wired through the guard (source)", () => {
    const tiers = src("plugins/community/src/tiers.ts");
    expect(tiers).toContain("assertPendingPaidPlanKept(current, opts.snapshot");
    expect(tiers).toContain("replace_pending: opts.replace_pending");
    // Revoke/bulk reset blocked by a scheduled paid plan by default;
    // assign-Standard-immediate is the explicit escape hatch.
    expect(tiers).toContain("pendingPaidPlanWarning(plan)");
    expect(tiers).toContain("revokeTier(userId, actor, { reason, replace_pending: true })");
    // Referral/invite go through grantEntitlement, so the one
    // guard covers them. (Trial door deleted LT-14.)
  });
});

describe("P0-B Assign Standard: one honest semantics, label = server", () => {
  test("server default is scheduled at expiry, immediate only explicit", () => {
    const vip = { tier: "vip", expires_at: "2027-01-13T00:00:00Z" };
    expect(planTransition(vip, { tier: "standard", duration_days: null }, now))
      .toMatchObject({ action: "downgrade-scheduled", tier: "vip",
        pending_tier: "standard", pending_starts_at: "2027-01-13T00:00:00Z" });
    expect(planTransition(vip, { tier: "standard", duration_days: null, mode: "immediate" }, now))
      .toMatchObject({ action: "downgrade-immediate", tier: "standard" });
    const tiers = src("plugins/community/src/tiers.ts");
    expect(tiers).toContain('mode: "scheduled" | "immediate" = "scheduled"');
    expect(tiers).toContain("Standard is scheduled at the");
  });
  test("members UI labels match: schedule at expiry default, end now explicit", () => {
    const members = src("src/pages/community/[slug]/members.astro");
    expect(members).toContain('confirmLabel: "Schedule at expiry"');
    expect(members).toContain('altLabel: "End paid access now"');
    expect(members).toContain("paid access is kept until then");
    expect(members).toContain("mode = choice === \"alt\" ? \"immediate\" : \"scheduled\"");
    expect(members).not.toContain("All paid access is revoked.");
  });
  test("checkout warns about the scheduled plan and blocks Continue when rejected", () => {
    const checkout = src("src/pages/community/[slug]/checkout.astro");
    expect(checkout).toContain("pendingPaidPlanWarning(currentPlan)");
    expect(checkout).toContain("checkout is blocked");
    expect(checkout).toContain("confirmOffer && !previewRejected");
    expect(checkout).toContain("Unavailable while a paid plan is scheduled");
  });
});


describe("Batch I Plans/checkout honesty (source guards)", () => {
  test("no dead card states; period visibility, pill, stale, error", () => {
    const plans = src("src/pages/community/[slug]/plans.astro");
    expect(plans).not.toMatch(/Coming soon|Contact admin|>Unavailable<|"Unavailable"/);
    // Card hides in periods it cannot be bought in (own plan keeps),
    // status pill under price with scope-stamped instant pill,
    // cancelled paid schedule restores its form, offers failure is
    // an error — one combined behaviour lock, not text pins.
    for (const re of [/data-offer-periods/, /cardVisibleIn/, /statusFor\(tier\.slot\)/,
      /stampScope\(card, span\)/, /form\.hidden = false/, /Plans could not be loaded right now/])
      expect(plans).toMatch(re);
  });
  test("checkout never offers Continue for a noop or failed offers read", () => {
    const checkout = src("src/pages/community/[slug]/checkout.astro");
    expect(checkout).not.toContain("No price set yet");
    for (const re of [/already-active/, /there is nothing to buy/, /Plans could not be loaded right now/])
      expect(checkout).toMatch(re);
    expect(src("plugins/community/src/payment-adapter.ts"))
      .toMatch(/transition\.action === "noop"[\s\S]*nothing to buy/);
  });
  test("sold definition has one owner; every consumer passes offers", () => {
    for (const f of ["src/layouts/CommunityLayout.astro",
      "src/pages/community/[slug]/about.astro",
      "src/pages/community/[slug]/plans.astro",
      "plugins/community/src/admin/PlansTab.tsx",
      "plugins/community/src/admin/ResourcesTab.tsx",
      "plugins/community/src/mcp/member-read.ts"])
      expect(src(f)).not.toMatch(/soldPlanSlots\((tiers|plans)\)/);
    const gamification = src("plugins/community/src/gamification.ts");
    expect(gamification).not.toContain("export function gateOfferTruthFrom(");
    expect(gamification).toMatch(/export \{ gateOfferTruthFrom, upgradeTargetTier, type GateOfferTruth \} from "\.\/rules"/);
  });
});

describe("reminders", () => {
  test("H-7/H-1 sweep is plan-based with grace/pending copy", () => {
    const email = src("plugins/community/src/email.ts");
    expect(email).toContain("for (const days of [7, 1])");
    expect(email).toContain("read-only access for 3 days");
    expect(email).not.toContain("fallback_tier");
  });
});

// Phase B: course/quest topics live in the categories table but are
// labels, not gated resources — Access matrix and derived plan
// benefits must count feed categories only. Real sqlite + the real
// resources door (dbOverride), not a text pin.
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { ensureSchema, __resetSchemaReadyForTests, type D1DatabaseLike } from "../src/schema";
import { listResources, planBenefits } from "../src/resources";
describe("taxonomy topics never inflate Access/benefits (phase B)", () => {
  test("planBenefits + listResources count feed categories only", async () => {
    const raw = new Database(":memory:");
    const db = {
      prepare(query: string) {
        let binds: unknown[] = [];
        const stmt: any = {
          bind: (...v: unknown[]) => { binds = v; return stmt; },
          first: async () => raw.query(query).get(...binds) ?? null,
          all: async () => ({ results: raw.query(query).all(...binds) }),
          run: async () => ({ meta: { changes: raw.query(query).run(...binds).changes } }),
          __exec: () => raw.query(query).run(...binds),
        };
        return stmt;
      },
      batch: async (statements: any[]) => raw.transaction(() =>
        statements.map((st) => ({ meta: { changes: st.__exec().changes } })))(),
    } as unknown as D1DatabaseLike;
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    // Fresh seed: 5 feed + 3 course topics. Add a quest topic too.
    raw.query(
      `INSERT INTO community_categories (id, community_id, slug, label, kind, sort_order, gate_tier)
       SELECT 'topic-q1', id, 'quest-topic', 'Quest topic', 'quest', 1, 'vip' FROM community`,
    ).run();
    const benefits = await planBenefits(db);
    // Standard sees the 5 free feed categories; the 4 topics
    // (incl. a vip-gated one) add nothing at any tier.
    expect(benefits.standard.counts.category).toBe(5);
    expect(benefits.vip.counts.category).toBe(5);
    const list = await listResources(db, { group: "category" });
    expect(list.groups.category?.total).toBe(5);
    expect(list.resources.map((r) => r.title)).not.toContain("Quest topic");
    expect(list.resources.map((r) => r.title)).not.toContain("Fondasi");
    __resetSchemaReadyForTests();
  });
});
