// Density U0/U1/U3 basics (uncrowded contract section 1): one token
// owner on the community shell, 44px for controls only, complete rail
// on phone (LT-02), Share out of the feed card, full-width Next pager,
// segmented leaderboard + collapsed ladder, one calendar list.
// Fase 3E guard conversion: parsed CSS values / counts / absence /
// order; rendered geometry via Playwright smoke + device shots.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cssPx as px, cssRule as rule, cssRules as rules } from "./helpers/css-rule";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const postCard = read("../../../src/components/community/PostCard.astro");
const postModal = read("../../../src/components/community/PostModal.astro");
const index = read("../../../src/pages/community/[slug]/index.astro");
const leaderboard = read("../../../src/pages/community/[slug]/leaderboard.astro");
const calendar = read("../../../src/pages/community/[slug]/calendar.astro");

describe("U0 density tokens + touch rule", () => {
  test("tokens defined once on .cm with phone/320 values", () => {
    const cm = rules(layout, ".cm");
    const base = cm.find((r) => r["--gutter"] === "var(--spacing-5)");
    expect(base?.["--card-pad"]).toBe("var(--spacing-5)");
    expect(base?.["--card-gap"]).toBe("var(--spacing-3)");
    expect(base?.["--control-h"]).toBe("var(--spacing-12)");
    expect(base?.["--control-h-sm"]).toBe("var(--tap-target)");
    expect(base?.["--pill-h"]).toBe("var(--spacing-10)");
    // Phone and 360 layers shrink gutter/card-pad together.
    const gutters = cm.map((r) => r["--gutter"]).filter(Boolean);
    expect(gutters).toContain("var(--spacing-4)");
    expect(gutters).toContain("var(--spacing-3)");
    // Shell padding + sticky tabs ride the gutter token.
    expect(layout.split("padding-left:var(--gutter)").length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(layout.split("margin-inline:calc(-1 * var(--gutter))").length - 1)
      .toBeGreaterThanOrEqual(1);
  });

  test("no global min-height:44 on all links/buttons; controls only", () => {
    expect(layout).not.toContain(
      ":global(.cm a),:global(.cm button),:global(.cm summary){min-height:44px",
    );
    // :global(.cm button:not(.post__author) 44px layer: guarded in
    // stage7-10-responsive.test.ts with the longer @media form on the
    // same layout source; duplicate removed (guard I).
    expect(layout.split(':global(.cm [role="menuitem"])').length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(layout.split(":global(.cm a.cm-pill)").length - 1)
      .toBeGreaterThanOrEqual(1);
    // Pill: visual 40, hit area extended to 44 via ::after.
    const pillHeights = rules(layout, ".cm-pill")
      .map((r) => r["min-height"]).filter(Boolean);
    expect(pillHeights).toContain("var(--pill-h)");
    expect(layout.split(".cm-pill:not(.cm-root *)::after").length - 1)
      .toBeGreaterThanOrEqual(1);
  });
});

describe("U1 shell + feed", () => {
  test("rail complete at every width: pruning strip gone (LT-02)", () => {
    // Guard flipped 2026-12-18: Henry rejected the pruned rail
    // (U1 strip); full rail below content, same as desktop.
    expect(layout).not.toContain(
      ".cm__rail .cm__card-name,.cm__rail .cm__card-url,.cm__rail .cm__card-desc,.cm__rail .cm__avatars{display:none}",
    );
    expect(layout).not.toContain(".cm__rail .cm__cover,.cm__rail .cm__board{display:none}");
    expect(layout).not.toContain(
      ".cm__rail .cm__cover,.cm__rail .cm__board,.cm__rail .cm__avatars,.cm__rail .cm__card-desc{display:none}",
    );
    expect(layout).not.toContain(".cm__rail .cm__settings-btn{display:none}");
    expect(layout).not.toContain(".cm__card-url{display:none}");
    expect(layout).not.toContain(".cm__rail .cm__upgrade{flex:1 1 160px");
    // Join bar no longer repeats the community name a third time
    // (absence form, guard I): no name/card-name inside the bar.
    const joinBar = layout.slice(layout.indexOf('class="cm__join-bar"'));
    const bar = joinBar.slice(0, joinBar.indexOf("</div>"));
    expect(bar).not.toContain("community.name");
    expect(bar).not.toContain("cm__card-name");
  });

  test("Share is out of the feed card, still in the post modal", () => {
    expect(postCard).not.toContain("ShareButton");
    expect(postCard).not.toContain("shareable");
    expect(postModal.split("ShareButton").length - 1)
      .toBeGreaterThanOrEqual(1);
    // Card header is one 44px row; footer never wraps on phone.
    const cardRules = [...postCard.matchAll(/\{([^}]*)\}/g)]
      .map((m) => m[1]);
    expect(cardRules.some((r) => r.includes("min-height: var(--control-h-sm)")))
      .toBe(true);
    expect(cardRules.some((r) => r.includes("flex-wrap: nowrap"))).toBe(true);
    expect(cardRules.some((r) => r.includes("padding: var(--card-pad)")))
      .toBe(true);
  });

  test("Load more phone: full-width 48px, no numbered pager (pagination phase 2)", () => {
    expect(index).not.toContain('class="pager"');
    expect(index).toMatch(/data-load-more/);
    expect(index).toMatch(/\.feed-more__btn\{[^}]*min-height:var\(--control-h\)/);
    expect(index).toMatch(/\.feed-more__btn\{width:100%\}/);
    const gate = rule(index, ".composer-gate");
    expect(px(gate["min-height"])).toBe(52);
    expect(gate["margin-bottom"]).toBe("var(--spacing-3)");
  });
});

describe("U3 list surfaces", () => {
  test("leaderboard phone: segmented one board + ladder collapse", () => {
    expect(leaderboard.split('name="board-period"').length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(leaderboard.split('checked={b.key === "30d"}').length - 1).toBe(1);
    expect(leaderboard.split('.boards-wrap:has(#bp-30d:checked)').length - 1)
      .toBeGreaterThanOrEqual(1);
    const ladder = leaderboard.match(/<details class="([^"]*ladder-card[^"]*)" open>/);
    expect(ladder?.[1]).toContain("card");
    expect(leaderboard.split('matchMedia("(max-width: 640px)")').length - 1)
      .toBeGreaterThanOrEqual(1);
    // Boards still precede the ladder (M5).
    expect(leaderboard.indexOf('class="boards"')).toBeLessThan(
      leaderboard.indexOf("ladder-card"),
    );
  });

  test("calendar phone: month grid + one agenda list (LT-03)", () => {
    // Grid view -> grid at every width + agenda; list view -> cards.
    expect(calendar).not.toContain(".cal-grid { display: none; }");
    expect(calendar.split('class="cal-agenda"').length - 1).toBe(1);
    expect(calendar.split('class="up-list"').length - 1).toBe(1);
    expect(calendar.split("padding: var(--card-pad)").length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(rule(calendar, ".event__title")["min-height"]).toBe("0");
  });
});

// UI batch 5 (2026-12-23): one owner per label/count, copies deleted
// in the same batch — no second label system per surface.
describe("batch 5 label dedup", () => {
  const classroom = read("../../../src/pages/community/[slug]/classroom/index.astro");
  const plans = read("../../../src/pages/community/[slug]/plans.astro");
  const about = read("../../../src/pages/community/[slug]/about.astro");
  const profile = read("../../../src/pages/community/[slug]/profile.astro");

  test("rail Skool: Join/Upgrade/Invite/Settings in rail, header no CTA", () => {
    expect(layout).not.toContain("cm__card-name");
    for (const label of ["INVITE MEMBERS", ">SETTINGS</button>",
      "Upgrade plan</a>", "cm__upgrade--join"])
      expect(layout.split(label).length - 1).toBeGreaterThanOrEqual(1);
    expect(layout).not.toContain("cm__head-cta");
    // Guest mobile: sticky Join only on tabs without a rail.
    expect(layout.split("(!rail || hideRailMobile)").length - 1)
      .toBeGreaterThanOrEqual(1);
    // Footer Admin is staff-only; Back always names the website.
    expect(layout.indexOf("{canManage &&")).toBeGreaterThan(-1);
    expect(layout.indexOf('href="/_emdash/admin"'))
      .toBeGreaterThan(layout.indexOf("{canManage &&"));
    expect(layout).not.toContain("Back to {onCommunityHost ? community.name");
  });
  test("classroom/calendar: count and start time stated once", () => {
    expect(classroom).not.toContain('class="count"');
    expect(calendar.includes('<p class="event__when">{fmtDay(e.starts_at, e.timezone)}</p>')).toBe(true);
  });
  test("plans: Edit plans only for business.decide (owner)", () => {
    expect(plans.split('"business.decide"').length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(plans).not.toContain('"gate.view"');
  });
  test("plans: prepaid fact once, in the answer line", () => {
    expect(plans).not.toContain("plan__prepaid");
    expect(plans.split("no auto-renew").length - 1).toBe(1);
  });
  test("about: banner first, all text below, no Join/Manage copy", () => {
    expect(about.indexOf("about-cover")).toBeLessThan(about.indexOf("<h1>"));
    expect(about.indexOf("<h1>")).toBeLessThan(about.indexOf('body={community.description}'));
    expect(about).not.toContain('class="join"');
    expect(about).not.toContain("Manage settings");
    expect(about).not.toContain("Visibility is");
    // Rail About shows cover/description/links like Skool.
    expect(layout.split("{!railPrivate && community.cover_url").length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(layout).not.toContain('activeTab !== "about" && community.cover_url');
  });
  test("profile: no Upgrade/Invite copy, MCP behind details", () => {
    expect(profile).not.toContain("Invite friends");
    expect(profile).not.toContain("Upgrade to");
    expect(profile).not.toContain("AI access (MCP)");
    expect(profile.includes('class="mcp-advanced"')).toBe(true);
  });
});

// Batch D (2026-12-23): data konsisten — one progress, honest
// paid CTA naming its tier, Join above the fold, compact
// leaderboard, human post-wait label, prefs reachable.
// Assertions are absence/order/behaviour (Kontrak I ratchet:
// no new positive source locks).
describe("batch D data konsisten", () => {
  const course = read("../../../src/pages/community/[slug]/classroom/[course].astro");
  const about = read("../../../src/pages/community/[slug]/about.astro");
  const windowTsx = read("../src/admin/window.tsx");
  const notifPage = read("../../../src/pages/community/[slug]/notifications.astro");

  test("classroom: progress once (outline bar), position once", () => {
    expect(course.split("data-progress-bar>").length - 1).toBe(1);
    expect(course).not.toContain("% complete");
    expect(course).not.toContain("done_count}/{course.lesson_count} done");
    expect(course.split("lessonPosition").length - 1).toBe(2); // def + coursebar
    expect(course).not.toContain("lesson__pos");
  });
  test("classroom: paid CTA names the tier via the access owner", () => {
    // Raw tier decisions are banned by architecture-gate; the
    // paid branch must ask isPaidTier and name TIER_LABELS.
    expect(course).not.toContain('gate.tier === "premium"');
    expect(course.indexOf("isPaidTier(currentGate.gate.tier)"))
      .toBeLessThan(course.indexOf('label: "Join free"'));
    expect(course.indexOf("previewPaidTier"))
      .toBeLessThan(course.indexOf("Join free to continue"));
  });
  test("about: banner above every text, Join owned by rail", () => {
    expect(about.indexOf("about-cover")).toBeLessThan(about.indexOf("<h1>"));
    expect(about).not.toContain("joinLabel");
    expect(about).not.toContain('priceLine === "Paid" ? "Join"');
  });
  test("layout: Join free only when free; paid names target tier", () => {
    expect(layout).not.toContain('!joinPrice || joinPrice === "Free"');
    expect(layout.indexOf("joinPromise.tierLabel"))
      .toBeLessThan(layout.indexOf('hasLeft ? "Rejoin" : joinLabel'));
    expect(layout).not.toContain('viewerTier === "premium" ? "UPGRADE TO VIP" : "UPGRADE"');
  });
  test("leaderboard: compact profile card + grid rows", () => {
    expect(leaderboard).not.toContain(".board li { display: flex");
    expect(leaderboard).not.toContain(".ring { width: 88px");
    expect(leaderboard.indexOf("max-width: 560px"))
      .toBeGreaterThan(leaderboard.indexOf(".top {"));
  });
  test("slowmode label is human, API name unchanged", () => {
    expect(windowTsx).not.toContain("Slowmode");
    expect(windowTsx.split("between posts").length - 1).toBeGreaterThanOrEqual(5);
    expect(windowTsx.indexOf('action: "slowmode"')).toBeGreaterThan(-1);
  });
  test("prefs: state on notifications page, toggles in one Settings", () => {
    expect(notifPage.indexOf("getNotificationPrefs(user.id)"))
      .toBeLessThan(notifPage.indexOf('data-settings-open="notifications"'));
    // Prefetch on intent: checkboxes enabled when dialog opens.
    const settingsWiring = layout.slice(
      layout.indexOf('querySelectorAll("[data-settings-open]")'));
    expect(settingsWiring.indexOf('addEventListener("pointerover"'))
      .toBeLessThan(settingsWiring.indexOf('addEventListener("click"'));
    expect(layout).not.toContain('data-pref-retry" disabled');
  });
});
