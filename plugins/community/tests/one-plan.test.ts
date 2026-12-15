// One active plan + unified resource gate (v17): upgrade credit math,
// renew stacking, scheduled/immediate downgrade, grace, migration
// fairness, gate enforcement shapes, derived benefits, offer periods.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  derivedBenefits, gateForResource, migrateStackedGrants, planTransition,
  clampPostAudience, postGate, requireOfferDuration, resolveGate, resolvePlan,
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
  test("renew extends from expiry and cancels a pending downgrade", () => {
    const t = planTransition(
      { tier: "vip", expires_at: "2027-01-13T00:00:00Z", pending_tier: "premium",
        pending_duration_days: 30, pending_starts_at: "2027-01-13T00:00:00Z" },
      { tier: "vip", duration_days: 365, price_idr: 2500000 }, now);
    expect(t).toMatchObject({ action: "extend", expires_at: "2028-01-13T00:00:00.000Z", pending_tier: null });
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
    const gate = gateForResource({ gate_tier: "premium", gate_level: 3, required_tier: "premium" });
    expect(check(gate, actor("standard", 9)).denyReason).toBe("tier:premium");
    expect(check(gate, actor("premium", 2)).denyReason).toBe("level:3");
    expect(check(gate, actor("premium", 3)).allowed).toBe(true);
    expect(check(gate, actor("vip", 3)).allowed).toBe(true);
  });
  test("legacy required_tier still maps (standard -> member)", () => {
    expect(gateForResource({ required_tier: "vip" })).toEqual({ tier: "vip", level: 0 });
    expect(gateForResource({ required_tier: "standard" })).toEqual({ tier: "member", level: 0 });
  });
  test("category gate + per-post audience override + inherit", () => {
    const inherited = postGate({ gate_tier: null, category_gate_tier: "premium", category_gate_level: 2 });
    expect(inherited).toEqual({ tier: "premium", level: 2 });
    expect(check(inherited, actor("standard", 9)).allowed).toBe(false);
    const own = postGate({ gate_tier: "vip", gate_level: 0, category_gate_tier: "free" });
    expect(check(own, actor("premium", 9)).denyReason).toBe("tier:vip");
    expect(postGate({})).toEqual({ tier: "free", level: 0 });
    // Audience can narrow, never widen past the category gate.
    expect(postGate({ gate_tier: "free", gate_level: 0, category_gate_tier: "premium", category_gate_level: 2 }))
      .toEqual({ tier: "premium", level: 2 });
    expect(clampPostAudience("free", "premium")).toBe("premium");
    expect(clampPostAudience("vip", "premium")).toBe("vip");
    expect(clampPostAudience(null, "premium")).toBeNull();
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
    expect(b.standard.lines.join(" ")).not.toContain("Deep Work");
    expect(b.premium.lines.join(" ")).toContain("Deep Work");
    expect(b.vip.lines.join(" ")).toContain("VIP Studio (Level 3)");
    expect(b.premium.lines.join(" ")).toContain("Ship it (Level 2)");
  });
  test("matrix + plans wiring exists", () => {
    expect(src("plugins/community/src/admin/ResourcesTab.tsx")).toContain("resource × tier");
    expect(src("plugins/community/src/admin/ResourcesTab.tsx")).toContain("bulk-set");
    expect(src("src/pages/community/[slug]/plans.astro")).toContain("planBenefits");
    expect(src("src/pages/community/[slug]/checkout.astro")).toContain("credit days");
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
