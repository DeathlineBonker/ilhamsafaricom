// Tahap 3 §3.4 guards: ensureMember split into four named doors
// (membershipGate / syncMemberProfile / claimOwnerIfUnset /
// joinCommunity), behavior identical, old name dead. Source guards
// pin the split's shape; parity of outcomes is the composition
// order every caller follows (gate -> sync+claim -> join, gate
// result passed through so steady state stays one query).
// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = (p: string) =>
  readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

const store = src("plugins/community/src/store.ts");
const slice = (from: string, to: string) =>
  store.slice(store.indexOf(from), store.indexOf(to));

const CALLERS = [
  "plugins/community/src/payment-adapter.ts",
  "plugins/community/src/schema.ts",
  "src/pages/api/community/feed.ts",
  "src/pages/api/community/plan.ts",
  "src/pages/community/[slug]/calendar.astro",
  "src/pages/community/[slug]/checkout.astro",
  "src/pages/community/[slug]/classroom/[course].astro",
  "src/pages/community/[slug]/classroom/index.astro",
  "src/pages/community/[slug]/about.astro",
  "src/pages/community/[slug]/index.astro",
  "src/pages/community/[slug]/sign-in.astro",
  "src/pages/community/[slug]/join.astro",
  "src/pages/community/[slug]/leaderboard.astro",
  "src/pages/community/[slug]/manage.astro",
  "src/pages/community/[slug]/members.astro",
  "src/pages/community/[slug]/plans.astro",
  "src/pages/community/[slug]/profile.astro",
  "src/pages/community/[slug]/quests.astro",
  "src/pages/community/[slug]/search.astro",
];

describe("membership doors (Tahap 3 §3.4)", () => {
  test("four named doors exported, old name dead in store + callers", () => {
    for (const name of ["membershipGate", "syncMemberProfile",
      "claimOwnerIfUnset", "joinCommunity"])
      expect(store).toContain(`export async function ${name}(`);
    expect(store).not.toContain("ensureMember");
    for (const f of CALLERS) expect(src(f), f).not.toContain("ensureMember");
  });

  test("membershipGate is read-only", () => {
    const gate = slice("export async function membershipGate(",
      "export async function syncMemberProfile(");
    expect(gate).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
    expect(gate).toContain("loadMembershipSnapshot");
  });

  test("joinCommunity is the only membership creator + welcome sender", () => {
    // Stage 9 slice 1: plain INSERT, sadar-bentrok — OR IGNORE
    // would silently swallow the v41 one-active-email index and
    // return "active" for a row never created.
    expect(store.match(/INSERT INTO community_memberships/g))
      .toHaveLength(1);
    expect(store).not.toContain("INSERT OR IGNORE INTO community_memberships");
    const join = slice("export async function joinCommunity(",
      "export async function isMember(");
    expect(join).toContain("INSERT INTO community_memberships");
    expect(join).toContain("emailMembershipClash");
    expect(join).toContain("sendWelcome");
    expect(join).toContain("raid-paused");
    expect(store.match(/sendWelcome\(user\)/g)).toHaveLength(1);
  });

  test("owner claim is one atomic site, never overwrites", () => {
    // One claim site (transferOwnership's update is a different door).
    expect(store.match(/owner_user_id IS NULL/g)).toHaveLength(1);
    const claim = slice("export async function claimOwnerIfUnset(",
      "export async function joinCommunity(");
    expect(claim).toContain("owner_user_id IS NULL");
    expect(claim).toContain('row.status !== "active"');
  });

  test("sign-in IS joining: public+open auto-joins, private/invite explicit", () => {
    expect(store).toContain("Sign-in IS joining");
    expect(store).toContain(
      'const mayCreate = opts.explicitJoin || canRoleNumber(user.role, "gate.view") || autoJoinAllowed(row)');
    // Only the join door passes explicitJoin; page/API callers do not.
    for (const f of CALLERS.filter((f) => !f.endsWith("join.astro")))
      expect(src(f), f).not.toContain("explicitJoin: true");
    expect(src("src/pages/community/[slug]/join.astro"))
      .toContain("explicitJoin: true");
  });

  test("callers compose gate before join, passing the gate through", () => {
    // Stage 2: pages consume memberSnapshot (the one composition in
    // src/lib/identity.ts); only API/auth doors compose doors direct.
    const identity = src("src/lib/identity.ts");
    expect(identity.indexOf("membershipGate("))
      .toBeLessThan(identity.indexOf("joinCommunity("));
    expect(identity).toContain("syncMemberProfile(");
    expect(identity).toContain("claimOwnerIfUnset(");
    // Kontrak E: pages consume the one page ritual; the snapshot
    // composition itself lives in page-context.ts.
    for (const f of CALLERS.filter((f) => f.endsWith(".astro")
      && !f.endsWith("sign-in.astro") && !f.endsWith("join.astro")))
      expect(src(f), f).toContain("communityPageContext(Astro.locals");
    expect(src("plugins/community/src/page-context.ts"))
      .toContain("memberSnapshot(");
  });
});
