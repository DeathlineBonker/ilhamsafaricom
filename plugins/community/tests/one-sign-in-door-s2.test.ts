// Architecture reason (mega P2): one sign-in door for anon on every surface; retained locks pin door wiring, absence locks keep switch/bridge dead.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// S2 sweep guard: one Sign in door for anon everywhere. LT-05
// (Henry 2026-12-18) reconciled phase H1 (Henry 2026-12-20):
// header persona stays "Sign in" for returning members; capture
// CTAs (rail, join bar, locked course) say "Join free" because
// sign-in IS joining. One door, two labels by intent. Anon lands
// on /sign-in (sign-in auto-joins); /join auto-processes signed-in,
// referral/invite links, and the SEO JoinAction. S1 core files
// (AuthCard, sign-in, join, middleware, checkout anon intent) are
// deliberately not asserted here.
const src = (path: string) => readFileSync(path, "utf8");
const SIGN_UP = "Sign " + "up";
const TWO_DOORS = "Join or " + "sign in";

const swept = [
  "src/layouts/Base.astro",
  "src/layouts/CommunityLayout.astro",
  "src/components/community/PostModal.astro",
  "src/pages/community/[slug]/index.astro",
  "src/pages/community/[slug]/classroom/index.astro",
  "src/pages/community/[slug]/classroom/[course].astro",
  "src/pages/community/[slug]/quests.astro",
  "src/pages/community/[slug]/about.astro",
  "src/pages/community/[slug]/leaderboard.astro",
  "src/pages/community/[slug]/plans.astro",
  "plugins/community/src/mcp/member-read.ts",
  "plugins/community/src/mcp/guard.ts",
  "plugins/community/src/admin/MembersTab.tsx",
  "plugins/community/src/members.ts",
];

describe("S2 one sign-in door sweep", () => {
  test("no two-door labels remain in swept surfaces", () => {
    for (const path of swept) {
      const text = src(path);
      expect(text, path).not.toContain(SIGN_UP);
      expect(text.toLowerCase(), path).not.toContain("sign " + "up");
      expect(text, path).not.toContain(TWO_DOORS);
    }
  });

  test("site nav/footer door and seed menu land on sign-in, not join/admin", () => {
    const base = src("src/layouts/Base.astro");
    expect(base).toContain("`${COMMUNITY_PATH}/sign-in`");
    expect(base).not.toContain("/join?source=");
    const seed = src("seed/seed.json");
    expect(seed).not.toContain("/_emdash/admin/login");
    expect(seed).toContain('"label": "Sign in"');
    expect(seed).toContain('"url": "/community/sdq/sign-in"');
  });

  test("persona is the Sign in door; rail/join-bar split anon vs signed-in", () => {
    const layout = src("src/layouts/CommunityLayout.astro");
    expect(layout).toContain("const personaHref = `${base}/sign-in?returnTo=");
    // LT-08: header door carries a visible Sign in label, not icon-only.
    expect(layout).toContain("<span>Sign in</span>");
    expect(layout).toContain("href={shellUser ? `${base}/join` : personaHref}");
    expect(layout).toContain('class="cm__upgrade cm__upgrade--join"');
    expect(layout).not.toContain("cm__head-cta");
    expect(layout).toContain("(!rail || hideRailMobile)");
    // H1 labels: rail + join-bar = joinLabel (Join free only when
    // joining is actually free, else honest price), REJOIN kept.
    expect(layout).toContain('hasLeft ? "Rejoin" : joinLabel');
    expect(layout).not.toContain("Sign in · ${joinPrice}");
    // About anon label (absence form, guard I): anon must never be
    // offered JOIN GROUP (LT-05 regression), in either ternary shape.
    const about = src("src/pages/community/[slug]/about.astro");
    expect(about).not.toContain('!user ? "Join"');
    expect(about).not.toContain(
      'memberStatus === "left" ? "Rejoin" : "Join"',
    );
    // Referral links stay /join (invite link, not an auth door).
    expect(layout).toContain("/join?ref=");
  });

  test("PostModal and private feed show one anon door", () => {
    const modal = src("src/components/community/PostModal.astro");
    expect(modal).toContain("`${COMMUNITY_PATH}/sign-in?returnTo=");
    expect(modal).not.toContain("`${COMMUNITY_PATH}/join?returnTo=");
    expect(modal).toContain("{!postLocked && <span");
    const index = src("src/pages/community/[slug]/index.astro");
    expect(index).toContain('user ? "join" : "sign-in"');
    expect(index).not.toContain(">Join</a> or <a");
    // Signed-in pending invite still redeems via /join.
    expect(index).toContain("/join?invite=");
  });

  test("classroom, quests, about, leaderboard, plans route anon to sign-in", () => {
    const course = src("src/pages/community/[slug]/classroom/[course].astro");
    expect(course).toContain('=== "login"');
    expect(course).toContain('label: "Join free"');
    expect(course).toContain("/sign-in?returnTo=");
    // Signed-in non-member (private/invite/left) routes via /join.
    expect(course).toContain('label: "Join community", href: `${COMMUNITY_PATH}/join`');
    // H1: catalog cards always link into the course (locked or
    // not) — the gate modal is no longer the only door.
    const catalog = src("src/pages/community/[slug]/classroom/index.astro");
    expect(catalog).not.toContain("GateModal");
    // Quests carries no sign-in door of its own either —
    // the per-quest Join CTA duplicated the shell; rail Join /
    // sticky bar (phone, no-rail tabs) personaHref below routes
    // anon to sign-in with returnTo back to /quests.
    expect(src("src/pages/community/[slug]/quests.astro"))
      .not.toContain("/sign-in?returnTo=");
    // About carries no Join/sign-in door of its own —
    // banner first, H1 and text below it, and the layout rail
    // Join routes anon to sign-in via
    // personaHref while signed-in non-members go via /join.
    const about = src("src/pages/community/[slug]/about.astro");
    expect(about).not.toContain("`${COMMUNITY_PATH}/join`");
    expect(about).not.toContain("`${COMMUNITY_PATH}/sign-in");
    expect(about.indexOf('class="about-cover"')).toBeGreaterThan(-1);
    expect(about.indexOf('class="about-cover"'))
      .toBeLessThan(about.indexOf("<h1>"));
    const layout = src("src/layouts/CommunityLayout.astro");
    expect(layout).toContain("const personaHref = `${base}/sign-in?returnTo=");
    expect(layout).toContain("href={shellUser ? `${base}/join` : personaHref}");
    expect(layout).toContain('class="cm__upgrade cm__upgrade--join"');
    expect(layout).not.toContain("cm__head-cta");
    expect(layout).toContain("(!rail || hideRailMobile)");
    expect(src("src/pages/community/[slug]/leaderboard.astro"))
      .toContain("/sign-in?returnTo=${encodeURIComponent(`${COMMUNITY_PATH}/leaderboard`)}`} data-astro-reload>Sign in</a>");
    const plans = src("src/pages/community/[slug]/plans.astro");
    expect(plans).toContain('const planDoor = user ? "join" : "sign-in";');
    expect(plans).not.toContain("`${COMMUNITY_PATH}/join?plan=");
    expect(plans).toContain("`${COMMUNITY_PATH}/${planDoor}?plan=");
  });

  test("MCP text aligns: login -> sign-in, join -> auto-process, banned honest", () => {
    const read = src("plugins/community/src/mcp/member-read.ts");
    expect(read).toContain('{ label: "Sign in", path: `${COMMUNITY_PATH}/sign-in` }');
    expect(read).toContain('{ label: "Join community", path: `${COMMUNITY_PATH}/join` }');
    const guard = src("plugins/community/src/mcp/guard.ts");
    expect(guard).toContain("Sign in required: ${COMMUNITY_PATH}/sign-in");
    expect(guard).toContain("Your membership is suspended.");
    expect(guard).toContain("Rejoin the community to read this:");
  });
});
