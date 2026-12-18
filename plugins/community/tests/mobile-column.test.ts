// Mobile single-column contract (M1-M6): main content first, rail /
// sidebar / secondary blocks below or collapsed -- never above.
// Grep contracts only; geometry still needs the screenshot matrix
// (360/390/768/834/1024/1025/1280) before the contract closes.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const course = read("../../../src/pages/community/[slug]/classroom/[course].astro");
const calendar = read("../../../src/pages/community/[slug]/calendar.astro");
const leaderboard = read("../../../src/pages/community/[slug]/leaderboard.astro");
const funnel = read("../../../src/components/HomeFunnel.astro");
const hero = read("../../../src/components/blocks/Hero.astro");
const split = read("../../../src/components/blocks/Split.astro");
const article = read("../../../src/components/PostArticle.astro");
const styles = read("../src/admin/styles.ts");
const overview = read("../src/admin/OverviewTab.tsx");
const membersTab = read("../src/admin/MembersTab.tsx");

describe("mobile column guards (M6)", () => {
  test("rail is never pulled above main content", () => {
    // DOM is main-then-aside; no order:-1 may undo it (M1).
    expect(layout).not.toMatch(/\.cm__rail\s*\{[^}]*order:\s*-1/);
    expect(layout.indexOf("<main")).toBeLessThan(layout.indexOf('class="cm__rail"'));
  });

  test("classroom has no negative-margin staff menu overlap", () => {
    expect(course).not.toMatch(/margin:\s*-44px/);
    expect(course).not.toContain("margin:-44px");
  });

  test("classroom outline is not driven by matchMedia", () => {
    // Drawer default-closed is pure CSS; JS matchMedia caused
    // FOUC/snap and reset the user's choice on rotate (M2).
    expect(course).not.toContain("matchMedia");
    expect(course).not.toContain("outlineMq");
  });
});

describe("M4 Manage mobile", () => {
  test("sidebar persists on tablet, strip only <=640", () => {
    expect(styles).toContain(
      "@media(max-width:1024px){\n.cm-manage{grid-template-columns:180px minmax(0,1fr);gap:24px}",
    );
    expect(styles).toContain(
      "@media(max-width:640px){\n.cm-manage{grid-template-columns:minmax(0,1fr);gap:18px}",
    );
  });

  test("moderation queue renders before stats", () => {
    expect(overview.indexOf("Moderation queue")).toBeLessThan(
      overview.indexOf("cm-stats"),
    );
  });

  test("members table becomes cards <=640 with labeled cells", () => {
    expect(membersTab).toContain('className="cm-members-table"');
    for (const label of ["Name", "Email", "Status", "Tier", "Trusted", "Joined"]) {
      expect(membersTab).toContain(`data-label="${label}"`);
    }
    expect(styles).toContain(".cm-members-table td::before{content:attr(data-label)");
    expect(styles).toContain("table.cm-members-table{display:block;min-width:0");
  });

  test("secondary member filters collapse behind details, search stays", () => {
    expect(membersTab).toContain('className="cm-filter-details"');
    expect(membersTab.indexOf("Search name or email")).toBeLessThan(
      membersTab.indexOf("cm-filter-details"),
    );
  });

  test("card overflow does not clip row menus", () => {
    expect(styles).not.toContain(".cm-card{max-width:100%;box-sizing:border-box;overflow-x:auto}");
  });
});

describe("M5 calendar / leaderboard / homepage / blog", () => {
  test("calendar: 2-row head only <=640, grid + agenda on phone (LT-03), 92px thumb row", () => {
    expect(calendar).not.toMatch(
      /@media \(max-width: 1024px\) \{\s*\.cal-head \{ grid-template-columns: 1fr auto; \}/,
    );
    // Guard flipped 2026-12-18 (LT-03): Henry rejected agenda-only
    // phone calendar; month grid shows even when empty.
    expect(calendar).not.toContain(".cal-grid { display: none; }");
    // Agenda phone rule must WIN the cascade: its display:block rule
    // sits after the desktop display:none rule (order guard, guard I).
    expect(calendar.indexOf(".cal-agenda { display: none; }")).toBeLessThan(
      calendar.indexOf(".cal-agenda { display: block;"),
    );
    expect(calendar).toContain(".event__thumb{flex:0 0 92px}");
    expect(calendar).not.toContain(".event{flex-direction:column");
  });

  test("leaderboard: ladder after boards, boards 2-col tablet", () => {
    expect(leaderboard.indexOf('class="boards"')).toBeLessThan(
      leaderboard.indexOf("ladder-card"),
    );
    expect(leaderboard).toContain(
      "@media (max-width: 1024px) { .boards { grid-template-columns: minmax(0,1fr) minmax(0,1fr); }",
    );
    expect(leaderboard).toContain(".help { flex: none; width: 26px; height: 26px; min-height: 26px;");
  });

  test("homepage: CTA after lead before proof, image ratios", () => {
    expect(funnel.indexOf("funnel__lead")).toBeLessThan(
      funnel.indexOf("funnel__actions"),
    );
    expect(funnel.indexOf("funnel__actions")).toBeLessThan(
      funnel.indexOf("funnel__proof"),
    );
    expect(hero).toContain("aspect-ratio: 16 / 10");
    expect(hero).toContain("aspect-ratio: 4 / 3");
    expect(hero).not.toContain("aspect-ratio: 1;");
    expect(split).toContain("aspect-ratio: 16 / 10");
    expect(split).toContain("aspect-ratio: 4 / 3");
  });

  test("blog: widgets after related, TOC is collapsed details <=1024", () => {
    expect(article.indexOf("Continue reading")).toBeLessThan(
      article.indexOf("post-widgets-section"),
    );
    expect(article).toContain('<details class="toc"');
    expect(article).toContain('toc.removeAttribute("open")');
    // TOC sits before the article body in DOM (phone order).
    expect(article.indexOf("data-toc")).toBeLessThan(
      article.indexOf("data-post-content"),
    );
  });
});
