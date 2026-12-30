// Geometry reason (mega P2): Skool 1:1 shell frame; retained locks pin shell structure.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canReadInside } from "../src/rules";

const layout = readFileSync("src/layouts/CommunityLayout.astro", "utf8");
const about = readFileSync("src/pages/community/[slug]/about.astro", "utf8");
const social = readFileSync(
  "src/components/community/CommunitySocialLinks.astro", "utf8");
const poweredBy = readFileSync(
  "src/components/community/PoweredBy.astro", "utf8");

describe("phase1 shell 1:1 Skool frame", () => {
  test("eight tabs stay (decision A), private non-member sees only open tabs", () => {
    for (const tab of ["Community", "Classroom", "Calendar", "Members", "Quests", "Leaderboards", "About", "Plans"])
      expect(layout).toContain(`>${tab}`);
    expect(layout).toContain("canInside &&");
    expect(canReadInside({ visibility: "private", join_mode: "open" }, null, null)).toBe(false);
    expect(canReadInside({ visibility: "private", join_mode: "open" }, { role: 0 }, "active")).toBe(true);
    expect(canReadInside({ visibility: "public", join_mode: "open" }, null, null)).toBe(true);
  });

  test("header: wide search, no level duplication", () => {
    expect(layout).toContain("width: min(520px,100%)");
    expect(layout).not.toContain("cm__identity-level\">Level");
  });

  test("rail: Members|Admins honest stats, no Courses, no fake Online, CTA every role", () => {
    expect(layout).toContain("Members</a>");
    expect(layout).toContain("Team</a>");
    expect(layout).not.toContain("Courses</a>");
    expect(layout).not.toContain("Online</a>");
    expect(layout).toContain("Join · ${joinPrice}");
    // Rail Skool: guest Join and member Invite/Settings live in
    // the rail, header carries no CTA, sticky Join mobile only on
    // tabs without a rail, About rail shows cover, footer Admin
    // renders for staff (canManage) only.
    expect(layout).toContain("INVITE MEMBERS");
    expect(layout).toContain('class="cm__upgrade cm__upgrade--join"');
    expect(layout).toContain('class="cm__join-bar-btn"');
    expect(layout).toContain("(!rail || hideRailMobile)");
    expect(layout).not.toContain("cm__head-cta");
    expect(layout).toContain('data-settings-open="invite"');
    expect(layout).toContain("{!railPrivate && community.cover_url");
    expect(layout).toContain(
      '{canManage && <> · <a href="/_emdash/admin"');
    expect(layout).toContain("upgradeLabel");
  });

  test("footer nav is last: after the grid (main + rail), never inside main", () => {
    // One footer for every layout variant (rail / no rail / focus):
    // it lives after cm__grid closes, so DOM order is main, rail,
    // footer at desktop, tablet and mobile alike.
    expect(layout.split('<footer class="cm__legal">')).toHaveLength(2);
    const main = layout.indexOf('class="cm__main"');
    const rail = layout.indexOf('class="cm__rail"');
    const railClose = layout.indexOf("</aside>");
    const footer = layout.indexOf('<footer class="cm__legal">');
    const joinBar = layout.indexOf('class="cm__join-bar"');
    expect(main).toBeGreaterThan(-1);
    expect(rail).toBeGreaterThan(main);
    expect(footer).toBeGreaterThan(railClose);
    // The grid itself closes between the rail and the footer.
    expect(layout.slice(railClose, footer).indexOf("</div>")).toBeGreaterThan(-1);
    expect(footer).toBeLessThan(joinBar);
    // Full-width below the grid, spacing-8 above it.
    expect(layout.indexOf(
      ".cm__legal{width:100%;box-sizing:border-box;margin:var(--spacing-8) 0 var(--spacing-2)"))
      .toBeGreaterThan(-1);
  });

  test("rail fits without hidden scroll, one responsive pattern, clickable rows", () => {
    expect(layout).not.toContain("max-height:calc(100dvh - 36px);overflow-y:auto");
    expect(layout).not.toContain(".cm__rail{order:-1"); // single column: rail below posts (M1)
    expect(layout).toContain('class="cm__avatars" href={`${base}/members`}');
    expect(layout).toContain('class="cm__board-row" href={`${base}/leaderboard`}');
  });

  test("footer social + legal + Powered by; rail label only, no icon row", () => {
    // Contract 2026-12-30: nine icons never crowd the 320px rail —
    // the rail identity card carries only the fixed label, the
    // footer (last element, every route) carries the icon row.
    // Presence/order via indexOf (this file's pattern); absence via
    // not.toContain — no new positive source locks (Kontrak I).
    const at = (haystack: string, needle: string) => {
      const i = haystack.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    const footer = layout.slice(layout.indexOf('<footer class="cm__legal">'));
    expect(at(footer, "<CommunitySocialLinks links={communityLinks} />"))
      .toBeLessThan(at(footer, "Terms"));
    expect(at(footer, "Terms")).toBeLessThan(at(footer, "<PoweredBy />"));
    const rail = layout.slice(layout.indexOf('class="cm__rail"'),
      layout.indexOf("</aside>"));
    at(rail, '<PoweredBy variant="rail" />');
    expect(rail).not.toContain("CommunitySocialLinks");
    expect(layout).not.toContain("cm__links");
    // Private community: outsiders get no social row (railPrivate
    // gate), the label is system attribution and always shows.
    at(layout,
      "const communityLinks = railPrivate ? [] : parseCommunityLinks(community.links_json);");
    // Guest has no profile menu; social never hides behind it.
    at(layout, "{shellUser && (");
    const menu = layout.slice(layout.indexOf('id="cm-me-menu"'),
      layout.indexOf("cm__persona"));
    expect(menu).not.toContain("CommunitySocialLinks");
    // About: same component, <=1024px only, sameAs untouched.
    at(about, "<CommunitySocialLinks links={communityLinks} />");
    at(about, ".about-social { display: none; }");
    at(about, "@media (max-width: 1024px)");
    at(about, "sameAs: communityLinks.map((l) => l.url)");
    expect(about).not.toContain("about-links");
    // One component: 44px targets, every platform icon-only
    // (Henry 2026-12-30, uniform row), label as aria-label+title,
    // uploaded logo or Phosphor icon, new tab safely.
    at(social, "min-width:var(--tap-target)");
    at(social, "min-height:var(--tap-target)");
    at(social, "aria-label={link.label}");
    at(social, "title={link.label}");
    expect(social).not.toContain("labelled");
    expect(social).not.toContain("<span>{link.label}</span>");
    at(social, 'rel="noopener noreferrer"');
    at(social, '"ph:facebook-logo"');
    at(social, '"ph:telegram-logo"');
    // Powered by is a fixed hyperlink to nulis.in (Henry
    // 2026-12-30), still not a setting.
    at(poweredBy, '<a href="https://nulis.in">Powered by nulis.in</a>');
    expect(poweredBy).not.toContain("Astro.props.links");
  });
});
