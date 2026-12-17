// Density U0/U1/U3 basics (uncrowded contract section 1): one token
// owner on the community shell, 44px for controls only, compact rail
// strip on phone, Share out of the feed card, full-width Next pager,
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
    expect(layout).toContain("padding-left:max(var(--gutter,20px),var(--safe-left,0px))");
    expect(layout).toContain("margin-inline:calc(-1 * var(--gutter,16px))");
  });

  test("no global min-height:44 on all links/buttons; controls only", () => {
    expect(layout).not.toContain(
      ":global(.cm a),:global(.cm button),:global(.cm summary){min-height:44px",
    );
    expect(layout).toContain(":global(.cm button:not(.post__author)");
    expect(layout).toContain(':global(.cm [role="menuitem"])');
    expect(layout).toContain(":global(.cm a.cm-pill)");
    // Pill: visual 40, hit area extended to 44.
    expect(layout).toContain("min-height:var(--pill-h,40px)");
    expect(layout).toContain(".cm-pill:not(.cm-root *)::after");
  });
});

describe("U1 shell + feed", () => {
  test("rail phone is a compact strip: no duplicate identity", () => {
    expect(layout).toContain(
      ".cm__rail .cm__card-name,.cm__rail .cm__card-url,.cm__rail .cm__card-desc,.cm__rail .cm__avatars{display:none}",
    );
    expect(layout).toContain(".cm__rail .cm__upgrade{flex:1 1 160px;margin:0;min-height:var(--control-h)}");
    // Join bar no longer repeats the community name a third time.
    expect(layout).toContain("{joinPrice && <span class=\"cm__join-bar-text\">{joinPrice}</span>}");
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

  test("pager phone: Next full-width, numbers hidden, range kept", () => {
    expect(index).toContain('class="pager__next"');
    expect(index).toContain(".pager__num,.pager__gap,.pager__cur{display:none}");
    expect(index).toContain(
      ".pager__next{order:1;width:100%;min-height:var(--control-h,48px)",
    );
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

  test("calendar phone: exactly one event list", () => {
    // Grid view -> agenda only (grid hidden); list view -> cards.
    expect(calendar).toContain(".cal-grid { display: none; }");
    expect(calendar).toContain('class="cal-agenda"');
    expect(calendar).toContain('class="up-list"');
    expect(calendar).toContain("padding: var(--card-pad,20px)");
    expect(calendar).toContain(".event__title { min-height: 0; }");
  });
});
