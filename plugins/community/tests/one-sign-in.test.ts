// S1 one sign-in door guards: one AuthCard (no mode/switch;
// community sign-in is the Better Auth door, the flag-off legacy
// branch still asks both EmDash endpoints), intent in sdq_intent and
// consumed in one place, /join anon shim keeps old links alive,
// sign-in IS joining (no JOIN GROUP confirm), banned/left honest.
// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  INTENT_COOKIE, INTENT_COOKIE_NAMES, INTENT_TTL_SECONDS, decideLanding,
  decodeIntent, encodeIntent, intentCookieOptions, intentFromParams,
  intentToParams, validateOffer, validatePlan, validateReturnTo,
} from "../src/intent";

const src = (p: string) =>
  readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("intent validation (one owner)", () => {
  test("returnTo rejects external, protocol-relative and backslash", () => {
    expect(validateReturnTo("/community/sdq/profile")).toBe("/community/sdq/profile");
    expect(validateReturnTo("/community/sdq/confirm-setting?token=abc")).toContain("token=abc");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil",
      "javascript:alert(1)", "", null, undefined, "/a b", "/a\nb"])
      expect(validateReturnTo(bad as string)).toBe("");
  });
  test("plan/offer validated, junk dropped", () => {
    expect(validatePlan("premium")).toBe("premium");
    expect(validatePlan("vip")).toBe("vip");
    expect(validatePlan("gold")).toBeNull();
    expect(validateOffer("offer_1:x-2")).toBe("offer_1:x-2");
    expect(validateOffer("../etc")).toBe("");
    const intent = intentFromParams(new URLSearchParams(
      "returnTo=//evil&plan=gold&offer=ok_1&invite=abc123&ref=code42&join=1"));
    expect(intent).toEqual({ offer: "ok_1", invite: "abc123", ref: "CODE42", join: true });
  });
  test("cookie round-trip revalidates; tampered value yields {}", () => {
    const intent = { returnTo: "/community/sdq/plans", plan: "vip" as const,
      offer: "o1", invite: "inv123", ref: "CODE42", join: true };
    expect(decodeIntent(encodeIntent(intent))).toEqual(intent);
    expect(decodeIntent("not-base64!!")).toEqual({});
    expect(decodeIntent(encodeIntent({ returnTo: "//evil" }))).toEqual({});
    expect(intentToParams(intent).get("plan")).toBe("vip");
  });
  test("cookie is httpOnly Lax Secure-on-https, 30 minutes", () => {
    expect(INTENT_COOKIE).toBe("sdq_intent");
    expect(INTENT_TTL_SECONDS).toBe(1800);
    expect(intentCookieOptions(true)).toMatchObject(
      { httpOnly: true, sameSite: "lax", secure: true, maxAge: 1800, path: "/" });
    expect(intentCookieOptions(false).secure).toBe(false);
    expect([...INTENT_COOKIE_NAMES]).toEqual(expect.arrayContaining(
      ["sdq_intent", "sdq_return_to", "sdq_invite", "sdq_ref", "mcp_sso_return"]));
  });
});

describe("landing table", () => {
  const paid = { plan: "premium" as const, offer: "o1" };
  test("staff: Manage by default, intent wins", () => {
    expect(decideLanding({ role: 50, status: null, intent: {} })).toBe("/community/sdq/manage");
    expect(decideLanding({ role: 20, status: "active", intent: { returnTo: "/community/sdq/manage" } }))
      .toBe("/community/sdq/manage");
    expect(decideLanding({ role: 20, status: null, intent: paid }))
      .toBe("/community/sdq/checkout?tier=premium&offer=o1");
  });
  test("member: returnTo, then checkout, then feed; invite redeems via join", () => {
    expect(decideLanding({ role: 10, status: "active", intent: { returnTo: "/community/sdq/profile" } }))
      .toBe("/community/sdq/profile");
    expect(decideLanding({ role: 10, status: "active", intent: paid }))
      .toContain("/checkout?tier=premium&offer=o1");
    expect(decideLanding({ role: 10, status: "active", intent: {} })).toBe("/community/sdq");
    expect(decideLanding({ role: 10, status: "active", intent: { invite: "inv123" } }))
      .toBe("/community/sdq/join?invite=inv123");
  });
  test("non-member: sign-in auto-joins, land on intent, no JOIN screen", () => {
    expect(decideLanding({ role: 10, status: null, intent: paid }))
      .toBe("/community/sdq/checkout?tier=premium&offer=o1");
    // Kontrak H: tier known, period defaulted at checkout — landing
    // on Plans would force re-selecting the same tier.
    expect(decideLanding({ role: 10, status: null, intent: { plan: "premium" } }))
      .toBe("/community/sdq/checkout?tier=premium");
    // Invite/referral redemption still routes via /join, which
    // auto-processes without a confirmation click.
    expect(decideLanding({ role: 10, status: null, intent: { invite: "inv123" } }))
      .toContain("/join?invite=inv123");
    expect(decideLanding({ role: 10, status: null, intent: { ref: "CODE42" } }))
      .toContain("/join?ref=CODE42");
    expect(decideLanding({ role: 10, status: null, intent: { join: true } }))
      .toBe("/community/sdq");
    expect(decideLanding({ role: 10, status: null, intent: {} })).toBe("/community/sdq");
  });
  test("left -> Rejoin screen, banned -> suspended screen, whatever the intent", () => {
    expect(decideLanding({ role: 10, status: "left", intent: {} })).toContain("/join");
    expect(decideLanding({ role: 10, status: "banned", intent: paid })).toContain("/join");
  });
  test("middleware (status unknown): same table, no JOIN screen", () => {
    expect(decideLanding({ role: 10, status: "unknown", intent: paid }))
      .toBe("/community/sdq/checkout?tier=premium&offer=o1");
    expect(decideLanding({ role: 10, status: "unknown", intent: { invite: "inv123" } }))
      .toContain("/join?invite=inv123");
    expect(decideLanding({ role: 10, status: "unknown", intent: { returnTo: "/community/sdq/profile" } }))
      .toBe("/community/sdq/profile");
    expect(decideLanding({ role: 10, status: "unknown", intent: {} })).toBeNull();
  });
});

// Architecture/security reason (mega P2): one sign-in door, two
// doors fully separate, no switch/bridge. Retained positive locks
// below pin door wiring (endpoints, intent, viewer derivation) —
// the security contract itself; copy is asserted by role, and
// landing/intent behaviour is asserted by value above.
const apiPaths = (s: string) => new Set(
  [...s.matchAll(/apiFetch\("([^"]+)"/g)].map((m) => m[1]));
const calls = (s: string) => new Set(
  [...s.matchAll(/\b([A-Za-z_]\w*)\(/g)].map((m) => m[1]));

describe("one AuthCard", () => {
  const card = src("src/components/community/AuthCard.astro");
  test("no mode, no switch, one Sign in heading", () => {
    expect(card).not.toContain("switchLabel");
    expect(card).not.toContain("switchHref");
    expect(card).not.toContain("data-mode");
    expect(card).not.toContain("sign-up link");
    expect(/heading\s*=\s*"Sign in"/.test(card)).toBe(true);
    expect(/send sign-in link/i.test(card)).toBe(true);
  });
  test("email form: Better Auth door, legacy branch asks both EmDash endpoints", () => {
    // Endpoint presence guarded in p1.test.ts; wiring here. The
    // memberAuth branch is the one community door; Promise.allSettled
    // belongs only to the flag-off legacy branch.
    expect(apiPaths(card).has("/api/auth/sign-in/magic-link")).toBe(true);
    expect(calls(card).has("allSettled")).toBe(true);
  });
  test("honest copy: conditional success, expiry stated, passkey warning", () => {
    // Business-copy contract, reason: success must stay conditional
    // (no account enumeration), link expiry must be stated, passkey
    // + account-creation consequences must be disclosed. Wording
    // beyond those facts is free.
    expect(/if this email can be used/i.test(card)).toBe(true);
    const expiry = card.match(/(\d+)\s*minutes/);
    expect(Number(expiry?.[1])).toBeGreaterThan(0);
    expect(/passkey/i.test(card)).toBe(true);
    expect(/create your account/i.test(card)).toBe(true);
  });
});

describe("sign-in door + join shim", () => {
  const signIn = src("src/pages/community/[slug]/sign-in.astro");
  const join = src("src/pages/community/[slug]/join.astro");
  test("sign-in captures full intent, private no-store, landing table", () => {
    expect(calls(signIn).has("intentFromParams")).toBe(true);
    expect(/INTENT_COOKIE/.test(signIn)).toBe(true);
    // Kontrak E: private no-store is the ritual cache option.
    expect(signIn).toContain('cache: "private"');
    expect(src("plugins/community/src/page-context.ts"))
      .toContain('"private, no-store"');
    expect(calls(signIn).has("decideLanding")).toBe(true);
    expect(calls(signIn).has("peekInviteCode")).toBe(true);
    expect(signIn).not.toContain("switchLabel");
  });
  test("join anon: cookies first, 302 to sign-in with all params", () => {
    expect(calls(join).has("encodeIntent")).toBe(true);
    expect(join).toContain("`${COMMUNITY_PATH}/sign-in${qs ? `?${qs}` : \"\"}`, 302");
    expect(join).not.toContain('mode="sign-up"');
    expect(join).not.toContain("switchLabel");
  });
  test("join signed-in: auto-processes, form only left/raid, banned none", () => {
    expect(/const autoProcess/.test(join)).toBe(true);
    expect(/preStatus !== "left"/.test(join)).toBe(true);
    expect(/hasLeft \? "Rejoin" : "Join"/.test(join)).toBe(true);
    expect(/membership suspended/i.test(join)).toBe(true);
    expect(calls(signIn).has("joinCommunity")).toBe(true);
    // existing-member branch redeems before redirecting away
    const memberBranch = join.slice(join.indexOf("if (alreadyMember)"));
    expect(calls(memberBranch).has("redeemInvite")).toBe(true);
  });
  test("sign-in IS joining: auto-join public+open only, pinned in store", () => {
    const store = src("plugins/community/src/store.ts");
    // Auto-join predicate guarded in membership-split.test.ts.
    expect(store).not.toContain("NEVER auto-joins");
    // Predicate only via constants+capability: the raw staff-role
    // predicate no longer decides in store.
    expect(store).not.toContain("isStaffRole(user.role)");
  });
});

describe("middleware consume + logout", () => {
  const mw = src("src/middleware.ts");
  test("SSO priority before intent consume; shared validation", () => {
    expect(mw.indexOf("/sso/mcp")).toBeLessThan(mw.indexOf("decideLanding"));
    expect(calls(mw).has("decodeIntent")).toBe(true);
    expect(calls(mw).has("validateReturnTo")).toBe(true);
    expect(mw).not.toContain('startsWith("//")');
  });
  test("logout clears intent cookies server-side", () => {
    // Logout pathname guarded in identity-clean.test.ts.
    expect(/INTENT_COOKIE_NAMES/.test(mw)).toBe(true);
    expect(calls(mw).has("clearCookieHeader")).toBe(true);
  });
  test("both layouts: one honest logout behavior", () => {
    // Identity cleanup: one signOutMemberDoor implementation
    // (src/lib/api.ts) closes the member door only; layouts only
    // call it + clear intent cookies. EmDash CMS sign-out is separate.
    // Endpoint/order/honesty behavior + layout delegation guarded
    // in api-one-g.test.ts; intent-cookie clearing is unique here.
    for (const layout of ["src/layouts/Base.astro", "src/layouts/CommunityLayout.astro"]) {
      const s = src(layout);
      expect(calls(s).has("clearIntentCookiesClient")).toBe(true);
      expect(s).not.toContain('fetch("/api/auth/sign-out"');
    }
    expect(src("src/layouts/Base.astro")).not.toContain(".catch(() => null)");
  });
});

describe("anon redirects keep their destination", () => {
  test("manage/notifications/confirm-setting carry returnTo", () => {
    // Manage returnTo guarded in manage-viewer-gate.test.ts.
    for (const page of ["notifications", "confirm-setting"]) {
      const s = src(`src/pages/community/[slug]/${page}.astro`);
      expect(/sign-in\?returnTo=/.test(s)).toBe(true);
    }
    const confirm = src("src/pages/community/[slug]/confirm-setting.astro");
    expect(/Astro\.url\.pathname \+ Astro\.url\.search/.test(confirm)).toBe(true);
  });
  test("checkout anon carries plan AND offer to sign-in", () => {
    const co = src("src/pages/community/[slug]/checkout.astro");
    // plan+offer carry guarded in checkout-one-door-h.test.ts.
    expect(calls(co).has("validatePlan")).toBe(true);
    expect(calls(co).has("validateOffer")).toBe(true);
  });
  test("no duplicated offer regex / returnTo validation left in pages", () => {
    for (const page of ["sign-in", "join", "checkout"]) {
      const s = src(`src/pages/community/[slug]/${page}.astro`);
      expect(s).not.toContain("[A-Za-z0-9:_-]{1,120}");
      expect(s).not.toContain('startsWith("//")');
    }
  });
});

describe("Better Auth community door (flag on)", () => {
  const card = src("src/components/community/AuthCard.astro");
  const signIn = src("src/pages/community/[slug]/sign-in.astro");
  const join = src("src/pages/community/[slug]/join.astro");
  test("Google + magic link go through Better Auth, callback to sign-in", () => {
    const paths = apiPaths(card);
    expect(paths.has("/api/auth/sign-in/social")).toBe(true);
    expect(paths.has("/api/auth/sign-in/magic-link")).toBe(true);
    expect(/provider:\s*"google"/.test(card)).toBe(true);
    expect(/x-captcha-response/.test(card)).toBe(true);
    expect(/newUserCallbackURL:\s*callbackURL/.test(card)).toBe(true);
    expect(/\$\{COMMUNITY_PATH\}\/sign-in/.test(card)).toBe(true);
    expect(/cf-turnstile/.test(card)).toBe(true);
  });
  test("flag off keeps legacy EmDash door", () => {
    const hrefs = new Set([...card.matchAll(/href="([^"]+)"/g)].map((m) => m[1]));
    expect(hrefs.has("/_emdash/api/auth/oauth/google")).toBe(true);
    expect(/MEMBER_AUTH_ENABLED === "1"/.test(signIn)).toBe(true);
    expect(/memberAuth=\{memberAuth\}/.test(signIn)).toBe(true);
  });
  test("sign-in/join recognize Better Auth viewer; staff land Manage", () => {
    expect(/Astro\.locals\.viewer/.test(signIn)).toBe(true);
    expect(/viewer\?\.personId/.test(signIn)).toBe(true);
    expect(signIn).not.toContain("Switch account");
    expect(signIn).not.toContain("switch=1");
  });
});

describe("community shell recognizes Better Auth viewer", () => {
  const layout = src("src/layouts/CommunityLayout.astro");
  const card = src("src/components/community/PostCard.astro");
  test("shell identity = viewer personId, account menu not persona", () => {
    expect(/const identity = Astro\.locals\.viewer/.test(layout)).toBe(true);
    expect(calls(layout).has("viewerUser")).toBe(true);
    expect(layout).toContain("{shellUser && (");
    expect(layout).toContain("{!shellUser && !hasLeft && !isBanned && (");
    // Kontrak B+E: shell membership truth is the viewer bundle,
    // computed by the page ritual and passed in (no layout fallback).
    expect(layout).not.toContain("viewerBundleFor(");
    expect(layout).toContain("viewerBundle: ViewerBundle | null");
    expect(layout).toContain("isActiveMemberOf(viewerStatusProp ?? bundle?.status ?? null, effectiveRole)");
  });
  test("post header: only who-block flexes, avatar never stretches", () => {
    const classes = new Set([...card.matchAll(/class="([^"]+)"/g)]
      .flatMap((m) => m[1].split(/\s+/)));
    expect(classes.has("post__who")).toBe(true);
    expect(/\.post__head>\.post__who\{/.test(card)).toBe(true);
    expect(card).not.toContain(".post__head>span{");
  });
});

describe("feed recognizes Better Auth viewer", () => {
  const feed = src("src/pages/community/[slug]/index.astro");
  test("membership/composer/rail keyed by viewer personId", () => {
    // Page-ritual wiring for feed guarded by the 5a sweep below.
    expect(feed).not.toContain("const user = Astro.locals.user;\nAstro.response");
  });
});

describe("5a: viewer sweep — one pattern, every community surface", () => {
  const surfaces = [
    "src/pages/community/[slug]/index.astro",
    "src/pages/community/[slug]/join.astro",
    "src/pages/community/[slug]/profile.astro",
    "src/pages/community/[slug]/classroom/index.astro",
    "src/pages/community/[slug]/classroom/[course].astro",
    "src/pages/community/[slug]/calendar.astro",
    "src/pages/community/[slug]/members.astro",
    "src/pages/community/[slug]/quests.astro",
    "src/pages/community/[slug]/leaderboard.astro",
    "src/pages/community/[slug]/about.astro",
    "src/pages/community/[slug]/plans.astro",
    "src/pages/community/[slug]/checkout.astro",
    "src/pages/community/[slug]/search.astro",
    "src/pages/community/[slug]/notifications.astro",
    "src/pages/community/[slug]/confirm-setting.astro",
    "src/pages/pay/[order].astro",
    "src/layouts/CommunityLayout.astro",
  ];
  const apis = [
    "src/pages/api/community/feed.ts",
    "src/pages/api/community/plan.ts",
    "src/pages/api/community/shell.ts",
    "src/pages/api/community/media/[...key].ts",
  ];
  test("pages/layout derive user via viewerUser, never locals.user alone", () => {
    for (const f of surfaces) {
      const body = src(f);
      // Kontrak E: community pages derive user via the page ritual
      // (viewerUser inside page-context); layout/pay call it direct.
      if (f.includes("/community/[slug]/"))
        expect(body, f).toContain("communityPageContext(Astro.locals");
      else expect(body, f).toContain("viewerUser(Astro.locals)");
      expect(body).not.toContain("const user = Astro.locals.user");
      expect(body).not.toContain("const shellUser = Astro.locals.user");
    }
  });
  test("community API routes derive user via viewerUser", () => {
    for (const f of apis) {
      const body = src(f);
      expect(body).toContain("viewerUser(locals)");
      expect(body).not.toContain("const user = locals.user");
    }
  });
  test("helper: viewer wins, EmDash session alone is not a community user", async () => {
    const { viewerUser } = await import("../../../src/lib/identity");
    const both = viewerUser({
      viewer: { personId: "p1", effectiveRole: 20 } as never,
      user: { id: "legacy", role: 50, email: "a@b.c", name: "L" } as never,
    });
    expect(both).toMatchObject({ id: "p1", role: 20, email: "" });
    expect(viewerUser({ user: { id: "legacy", role: 50 } as never }))
      .toBeNull();
    expect(viewerUser({})).toBeNull();
  });
  test("Base recognizes viewer for logged-in state", () => {
    const base = src("src/layouts/Base.astro");
    expect(/Astro\.locals\.viewer\?\.effectiveRole/.test(base)).toBe(true);
    expect(/!!Astro\.locals\.viewer/.test(base)).toBe(true);
  });
});

describe("sign-out + post modal video/perf (Henry 2026-12-17)", () => {
  test("already-closed door (401/403) is signed out, not failure", () => {
    // Kontrak G: the rule lives once in signOutMemberDoor (behavior
    // covered in api-one-g.test.ts); layouts delegate to it.
    expect(src("src/lib/api.ts")).toContain("res.status === 401 || res.status === 403");
  });
  test("video facade is registry markup, viewer swaps embed inline", () => {
    // Viewer selector in media-viewer.test.ts; registry facade
    // markup output in media-registry.test.ts.
    expect(src("src/layouts/CommunityLayout.astro").toLowerCase()).not.toContain("lightbox");
  });
  test("post modal one system: instant paint deleted (contract A)", () => {
    const layout = src("src/layouts/CommunityLayout.astro");
    expect(layout).not.toContain("instantFromCard");
    expect(layout).not.toContain("cm-instant");
    // post-modal.css import guarded in instant-post.test.ts.
  });
});
