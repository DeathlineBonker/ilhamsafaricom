// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const layout = readFileSync("src/layouts/CommunityLayout.astro", "utf8");
const post = readFileSync("src/pages/community/[slug]/feed/[post].astro", "utf8");
const members = readFileSync("src/pages/community/[slug]/members.astro", "utf8");
const search = readFileSync("src/pages/community/[slug]/search.astro", "utf8");
const plans = readFileSync("src/pages/community/[slug]/plans.astro", "utf8");

describe("tahap 2.5 shell modal/rail Skool pattern", () => {
  test("MR-01/MR-02 rail static (not sticky), container wide 1280", () => {
    expect(layout).toContain(".cm { max-width: 1280px;");
    expect(layout).toContain(".cm__rail{position:static;");
    expect(layout).not.toContain(".cm__rail{position:sticky");
  });

  test("post native modal: no post page, slug redirects to feed+modal", () => {
    expect(layout).toContain('id="cm-post-modal"');
    expect(layout).toContain("history.pushState({ cmPost: href, seq }");
    expect(layout).toContain('addEventListener("popstate"');
    expect(layout).toContain("partial=1");
    expect(layout).not.toContain("<iframe");
    // modifier clicks / new tab keep native navigation
    expect(layout).toContain("e.metaKey || e.ctrlKey");
    // slug route is a redirect stub to feed + ?post= modal
    expect(post).toContain('params.set("post", post)');
    expect(post).not.toContain("CommunityLayout");
  });

  test("MR-08 bell is a dropdown with mark-all-read + see-all page", () => {
    expect(layout).toContain('class="cm__bell-wrap"');
    expect(layout).toContain("Mark all as read");
    expect(layout).toContain("mark-notifications-read");
    expect(layout).toContain("See all notifications");
    expect(layout).not.toContain('<a class="cm__bell"');
  });

  test("MR-06/MR-07 settings+invite one modal, three sections", () => {
    expect(layout).toContain('id="cm-settings"');
    for (const tab of ["invite", "notifications", "membership"])
      expect(layout).toContain(`data-settings-tab="${tab}"`);
    expect(layout).toContain('data-settings-open="invite">INVITE MEMBERS');
    expect(layout).toContain(">SETTINGS</button>");
    expect(layout).toContain("Leave group");
    expect(layout).toContain("Change plan");
    // Members INVITE opens the same modal (Skool one component)
    expect(members).toContain('data-settings-open="invite">INVITE');
    expect(members).not.toContain("data-invite");
    // Centered like composer/report dialogs, not anchored top-left:
    // explicit fixed+inset+margin auto (UA dialog centering is not
    // relied on), fit-content height so margin auto centers vertically.
    // Centering is single-source: the global .cm dialog rule only;
    // per-surface translate doubled the offset and shifted modals up-left.
    expect(layout).toContain(":global(.cm dialog){position:fixed;left:50%;top:50%;translate:-50% -50%");
    expect(layout.match(/translate:-50% -50%/g)).toHaveLength(1);
  });

  test("media viewer replaces lightbox (R2)", () => {
    expect(layout).toContain("<MediaViewer />");
    expect(layout.toLowerCase()).not.toContain("lightbox");
  });

  test("search and plans stay pages (Skool), tabbed search results", () => {
    expect(search).toContain('href("community")');
    expect(search).toContain('href("classroom")');
    expect(search).toContain('href("members")');
    expect(plans).toContain('title="Plans"');
    expect(plans).toContain("rail={false}");
  });
});
