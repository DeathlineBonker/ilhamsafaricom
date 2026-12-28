// Geometry reason (mega P2): Skool 1:1 shell frame; retained locks pin shell structure.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canReadInside } from "../src/rules";

const layout = readFileSync("src/layouts/CommunityLayout.astro", "utf8");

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
    // Pola A: rail carries no CTA copy — header owns guest Join /
    // member Upgrade, phone guest gets the sticky join bar (header
    // guest CTA hidden there), Invite opens only from Members,
    // About rail never repeats banner/description, and the footer
    // Admin link renders for staff (canManage) only.
    expect(layout).not.toContain("INVITE MEMBERS");
    expect(layout).toContain('class="cm__head-cta cm__head-cta--guest"');
    expect(layout).toContain('class="cm__join-bar-btn"');
    expect(layout).toContain(
      "@media (max-width:640px){.cm__head-cta--guest{display:none}");
    expect(layout).not.toContain('data-settings-open="invite"');
    expect(layout).toContain('activeTab !== "about" && community.cover_url');
    expect(layout).toContain(
      '{canManage && <> · <a href="/_emdash/admin"');
    expect(layout).toContain("upgradeLabel");
  });

  test("rail fits without hidden scroll, one responsive pattern, clickable rows", () => {
    expect(layout).not.toContain("max-height:calc(100dvh - 36px);overflow-y:auto");
    expect(layout).not.toContain(".cm__rail{order:-1"); // single column: rail below posts (M1)
    expect(layout).toContain('class="cm__avatars" href={`${base}/members`}');
    expect(layout).toContain('class="cm__board-row" href={`${base}/leaderboard`}');
  });
});
