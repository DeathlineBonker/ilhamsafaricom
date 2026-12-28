// Density U0/U1/U3 basics (uncrowded contract section 1): one token
// owner on the community shell, 44px for controls only, complete rail
// on phone (LT-02), Share out of the feed card, full-width Next pager,
// segmented leaderboard + collapsed ladder, one calendar list.
// Grep contracts only; phone geometry still needs device screenshots.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const postCard = read("../../../src/components/community/PostCard.astro");
const postModal = read("../../../src/components/community/PostModal.astro");
const index = read("../../../src/pages/community/[slug]/index.astro");
const leaderboard = read("../../../src/pages/community/[slug]/leaderboard.astro");
const calendar = read("../../../src/pages/community/[slug]/calendar.astro");

describe("U0 density tokens + touch rule", () => {
  test("tokens defined once on .cm with phone/320 values", () => {
    expect(layout).toContain(
      ".cm{--gutter:20px;--card-pad:20px;--card-gap:12px;--control-h:48px;--control-h-sm:44px;--pill-h:40px}",
    );
    expect(layout).toContain("@media (max-width:640px){.cm{--gutter:16px;--card-pad:16px}}");
    expect(layout).toContain("@media (max-width:360px){.cm{--gutter:12px;--card-pad:12px}}");
    // Shell padding + sticky tabs ride the gutter token, not literals.
    expect(layout).toContain("padding-left:var(--gutter,20px)");
    expect(layout).toContain("margin-inline:calc(-1 * var(--gutter,16px))");
  });

  test("no global min-height:44 on all links/buttons; controls only", () => {
    expect(layout).not.toContain(
      ":global(.cm a),:global(.cm button),:global(.cm summary){min-height:44px",
    );
    // :global(.cm button:not(.post__author) 44px layer: guarded in
    // stage7-10-responsive.test.ts with the longer @media form on the
    // same layout source; duplicate removed (guard I).
    expect(layout).toContain(':global(.cm [role="menuitem"])');
    expect(layout).toContain(":global(.cm a.cm-pill)");
    // Pill: visual 40, hit area extended to 44.
    expect(layout).toContain("min-height:var(--pill-h,40px)");
    expect(layout).toContain(".cm-pill:not(.cm-root *)::after");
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
    expect(postModal).toContain("ShareButton");
    // Card header is one 44px row; footer never wraps on phone.
    expect(postCard).toContain("min-height: var(--control-h-sm,44px)");
    expect(postCard).toContain("flex-wrap: nowrap");
    expect(postCard).toContain("padding: var(--card-pad,20px)");
  });

  test("Load more phone: full-width 48px, no numbered pager (pagination phase 2)", () => {
    expect(index).not.toContain('class="pager"');
    expect(index).toMatch(/data-load-more/);
    expect(index).toMatch(/\.feed-more__btn\{[^}]*min-height:var\(--control-h,48px\)/);
    expect(index).toMatch(/\.feed-more__btn\{width:100%\}/);
    expect(index).toContain(".composer-gate{min-height:52px;margin-bottom:12px}");
  });
});

describe("U3 list surfaces", () => {
  test("leaderboard phone: segmented one board + ladder collapse", () => {
    expect(leaderboard).toContain('name="board-period"');
    expect(leaderboard).toContain('checked={b.key === "30d"}');
    expect(leaderboard).toContain(
      '.boards-wrap:has(#bp-30d:checked) .board[data-period="30d"]',
    );
    expect(leaderboard).toContain('<details class="card cm-card ladder-card" open>');
    expect(leaderboard).toContain('window.matchMedia("(max-width: 640px)")');
    // Boards still precede the ladder (M5).
    expect(leaderboard.indexOf('class="boards"')).toBeLessThan(
      leaderboard.indexOf("ladder-card"),
    );
  });

  test("calendar phone: month grid + one agenda list (LT-03)", () => {
    // Grid view -> grid at every width + agenda; list view -> cards.
    expect(calendar).not.toContain(".cal-grid { display: none; }");
    expect(calendar).toContain('class="cal-agenda"');
    expect(calendar).toContain('class="up-list"');
    expect(calendar).toContain("padding: var(--card-pad,20px)");
    expect(calendar).toContain(".event__title { min-height: 0; }");
  });
});

// UI batch 5 (2026-12-23): one owner per label/count, copies deleted
// in the same batch — no second label system per surface.
describe("batch 5 label dedup", () => {
  const classroom = read("../../../src/pages/community/[slug]/classroom/index.astro");
  const plans = read("../../../src/pages/community/[slug]/plans.astro");
  const about = read("../../../src/pages/community/[slug]/about.astro");
  const profile = read("../../../src/pages/community/[slug]/profile.astro");

  test("Pola A: one CTA door — header Join/Upgrade, rail/menu copies dead", () => {
    expect(layout).not.toContain("cm__card-name");
    // Rail INVITE/SETTINGS/Join/Upgrade and menu Upgrade copies deleted;
    // Settings lives in the account menu, Invite on Members.
    expect(layout).not.toContain("INVITE MEMBERS");
    expect(layout).not.toContain('>SETTINGS</button>');
    expect(layout).not.toContain("Upgrade plan</a>");
    expect(layout).not.toContain("cm__upgrade--join");
    expect(layout.split('data-settings-open="notifications"').length - 1).toBe(1);
    // Phone guest: sticky bar only, header Join hidden <=640.
    expect(layout).toContain(".cm__head-cta--guest{display:none}");
    // Footer Admin is staff-only; Back always names the website.
    expect(layout).toContain("{canManage && <> · <a href=\"/_emdash/admin\"");
    expect(layout).not.toContain("Back to {onCommunityHost ? community.name");
  });
  test("classroom/calendar: count and start time stated once", () => {
    expect(classroom).not.toContain('class="count"');
    expect(calendar.includes('<p class="event__when">{fmtDay(e.starts_at, e.timezone)}</p>')).toBe(true);
  });
  test("plans: Edit plans only for business.decide (owner)", () => {
    expect(plans).toContain('"business.decide"');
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
    // Rail repeats none of banner/description/links on About.
    expect(layout).toContain('activeTab !== "about" && community.cover_url');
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
  test("about: banner above every text, Join owned by layout", () => {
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
