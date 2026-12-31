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
const manageCss = read("../../../src/styles/manage.css");
const shell = read("../src/admin.tsx");
const overview = read("../src/admin/OverviewTab.tsx");
const membersTab = read("../src/admin/MembersTab.tsx");

describe("mobile column guards (M6)", () => {
  test("rail is never pulled above main content", () => {
    // DOM is main-then-aside; no order:-1 may undo it (M1).
    expect(layout).not.toMatch(/\.cm__rail\s*\{[^}]*order:\s*-1/);
    expect(layout.indexOf('class="cm__main"')).toBeLessThan(layout.indexOf('class="cm__rail"'));
    // C15 S1: Base.astro owns the one <main>; the community column
    // must not nest a second one.
    expect(layout).not.toContain("<main");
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
  test("sidebar persists on tablet, strip only on phone", () => {
    // Shell grid: one column (nav strip) on phone, 180px sidebar
    // from md, 220px from lg (mega M7).
    expect(shell).toContain("md:grid-cols-[180px_minmax(0,1fr)]");
    expect(shell).toContain("lg:grid-cols-[220px_minmax(0,1fr)]");
    expect(shell).toContain("overflow-x-auto");
    expect(shell).toContain("md:sticky");
  });

  test("moderation queue renders before stats", () => {
    expect(overview.indexOf("Moderation queue")).toBeLessThan(
      overview.indexOf("stats are secondary"),
    );
  });

  test("members table becomes cards below desktop with labeled cells", () => {
    expect(membersTab).toContain("data-members-table");
    for (const label of ["Name", "Email", "Status", "Tier", "Trusted", "Joined"]) {
      expect(membersTab).toContain(`data-label="${label}"`);
    }
    expect(manageCss).toContain("table[data-members-table] td::before");
    expect(manageCss).toContain("content: attr(data-label)");
  });

  test("secondary member filters collapse behind disclosure, search stays", () => {
    expect(membersTab).toContain('<Disclosure title="Filters"');
    expect(membersTab.indexOf("Search name or email")).toBeLessThan(
      membersTab.indexOf('<Disclosure title="Filters"'),
    );
  });

  test("card overflow does not clip row menus", () => {
    // Row menus portal to <body> (Radix DropdownMenu in window.tsx),
    // so no card overflow rule can clip them.
    const win = read("../src/admin/window.tsx");
    expect(win).toContain("DropdownMenuContent");
    expect(manageCss).not.toContain("overflow-x: auto");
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

  test("homepage: next-event ISO date parses as-is, invalid date fail-open", () => {
    // starts_at is stored as full ISO ending in Z; appending another Z
    // made Invalid Date and crashed the homepage render (2026-12-26).
    expect(funnel).not.toContain('replace(" ", "T") + "Z"');
    expect(funnel).toContain("new Date(proof.nextEvent.starts_at)");
    expect(funnel).toContain("Number.isNaN(nextEventAt.getTime())");
    expect(funnel).toContain("proof.nextEvent && eventDate");
    expect(Number.isNaN(new Date("2027-01-15T10:00:00.000Z").getTime())).toBe(false);
    expect(Number.isNaN(new Date("not-a-date").getTime())).toBe(true);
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

describe("Fase 1 satu pintu: members table tier cell", () => {
  test("tier cell is a labeled badge, never a select (mobile card safe)", () => {
    expect(membersTab.indexOf('<TableCell data-label="Tier">')).toBeGreaterThan(-1);
    expect(membersTab.indexOf("<Badge variant={tierVariant(m.tier)}>"))
      .toBeGreaterThan(membersTab.indexOf('<TableCell data-label="Tier">'));
    expect(membersTab).not.toContain("Tier for ${m.");
  });
});
