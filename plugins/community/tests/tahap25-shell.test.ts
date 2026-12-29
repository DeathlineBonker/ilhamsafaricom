// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const layout = readFileSync("src/layouts/CommunityLayout.astro", "utf8");
const post = readFileSync("src/pages/community/[slug]/feed/[post].astro", "utf8");
const members = readFileSync("src/pages/community/[slug]/members.astro", "utf8");
const search = readFileSync("src/pages/community/[slug]/search.astro", "utf8");
const plans = readFileSync("src/pages/community/[slug]/plans.astro", "utf8");
const shellApi = readFileSync("src/pages/api/community/shell.ts", "utf8");
const notifications = readFileSync("plugins/community/src/notifications.ts", "utf8");
const planApi = readFileSync("src/pages/api/community/plan.ts", "utf8");
const notifPage = readFileSync("src/pages/community/[slug]/notifications.astro", "utf8");
const notifList = readFileSync("src/components/community/NotificationList.astro", "utf8");
const feedApi = readFileSync("src/pages/api/community/feed.ts", "utf8");
const unsubscribe = readFileSync("src/pages/community/[slug]/unsubscribe.astro", "utf8");
import { NOTIFICATIONS_MAX_LIMIT, NOTIFICATIONS_PER_PAGE } from "../src/notifications";

// Parsed-CSS geometry invariants (mega C1 Batch B): assert the
// declarations that create the geometry, not exact source strings,
// so reformatting CSS never breaks the guard and removing the
// scroll/width behaviour always does.
function mediaBlock(css: string, query: string): string {
  const at = css.indexOf(query);
  if (at < 0) return "";
  let depth = 0;
  const open = css.indexOf("{", at);
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return "";
}
function decls(css: string, selector: string): Record<string, string> {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Record<string, string> = {};
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].split(",").map((s) => s.trim()).includes(selector)) continue;
    for (const d of m[2].split(";")) {
      const k = d.indexOf(":");
      if (k > 0) out[d.slice(0, k).trim()] = d.slice(k + 1).trim();
    }
  }
  return out;
}

describe("tahap 2.5 shell modal/rail Skool pattern", () => {
  test("MR-01/MR-02 rail static (not sticky), container wide 1280", () => {
    // Geometry reason: wide container + static rail (Skool pattern).
    expect(parseFloat(decls(layout, ".cm")["max-width"] ?? "0"))
      .toBeGreaterThanOrEqual(1200);
    expect(decls(layout, ".cm__rail").position).toBe("static");
  });

  test("post native modal: no post page, slug redirects to feed+modal", () => {
    const ids = new Set([...layout.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    expect(ids.has("cm-post-modal")).toBe(true);
    // Scroll restoration revision (2026-12-23, Henry: Back/X/
    // backdrop close the modal, zero scroll-to-top): the modal
    // owns one marked layer entry and traversal is delegated by
    // the Base guard registered before ClientRouter — no racing
    // popstate listener in the layout anymore.
    expect(/cmPostLayer: true/.test(layout)).toBe(true);
    expect(layout.includes("__cmPostLayerHandler")).toBe(true);
    // Acceptance 2026-12-24: every close way traverses FIRST via
    // the request door (veto), Back closes layers above through
    // the explicit stack API — no synthetic Escape, ever.
    expect(layout).not.toContain("new KeyboardEvent");
    expect(layout.includes("closeTopEscapeLayerExcept(postModal)")).toBe(true);
    expect(layout.includes("onRequestClose: postCloseVeto")).toBe(true);
    expect(layout.includes('addEventListener("cm:close-post"')).toBe(true);
    const postModal = readFileSync("src/components/community/PostModal.astro", "utf8");
    expect(postModal.includes('new CustomEvent("cm:close-post")')).toBe(true);
    expect(postModal).not.toContain("closeDialog(");
    const events = new Set([...layout.matchAll(/addEventListener\("([\w-]+)"/g)]
      .map((m) => m[1]));
    expect(events.has("popstate")).toBe(false);
    expect(/partial=1/.test(layout)).toBe(true);
    expect(layout).not.toContain("<iframe");
    // modifier clicks / new tab keep native navigation
    expect(/e\.metaKey \|\| e\.ctrlKey/.test(layout)).toBe(true);
    // slug route is a redirect stub to feed + ?post= modal
    expect(/params\.set\("post",/.test(post)).toBe(true);
    expect(post).not.toContain("CommunityLayout");
  });

  test("MR-08 bell is a dropdown with mark-all-read + see-all page", () => {
    // One inbox component: bell renders NotificationList compact,
    // which owns the mark-all + see-all chrome for both surfaces.
    const classes = new Set([...layout.matchAll(/class="([^"]+)"/g)]
      .flatMap((m) => m[1].split(/\s+/)));
    expect(classes.has("cm__bell-wrap")).toBe(true);
    expect(/mark-notifications-read/.test(layout)).toBe(true);
    expect(layout).not.toContain('<a class="cm__bell"');
    expect(layout).not.toContain("cm__bell-item"); // text-only renderer dead
    // Fase 3A live bell: badge always rendered (hidden at 0) so a
    // poll can raise it from nothing; bell is not forced role=menu.
    expect(layout).toContain('data-bell-badge hidden={unread === 0}');
    expect(layout).not.toContain('role="menu" aria-label="Notifications"');
    expect(layout).toContain("badge.hidden = false");
    expect(layout).not.toContain('querySelector("[data-bell-badge]")?.remove()');
    expect(layout).toContain("/api/community/shell?part=bell-count");
    expect(layout).toContain("45_000");
    expect(layout).toContain('document.visibilityState !== "visible"');
    expect(layout).toContain("bellPollCleanup");
    expect(shellApi).toContain('part === "bell-count"');
    expect(shellApi).toContain("unreadCountStrict(user.id)");
    expect(notifications).toContain("export async function unreadCountStrict");
  });

  test("MR-06/MR-07 settings+invite one modal, three sections", () => {
    const ids = new Set([...layout.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    expect(ids.has("cm-settings")).toBe(true);
    const tabs = new Set([...layout.matchAll(/data-settings-tab="([^"]+)"/g)]
      .map((m) => m[1]));
    expect(tabs).toEqual(new Set(["invite", "notifications", "membership"]));
    const openers = new Set([...layout.matchAll(/data-settings-open="([^"]+)"/g)]
      .map((m) => m[1]));
    // Rail INVITE opens the same modal as Members INVITE.
    expect(openers.has("invite")).toBe(true);
    expect(openers).toEqual(new Set(["invite", "notifications"]));
    // Role labels exist (wording free): settings, leave, change plan.
    for (const label of [/settings/i, /leave group/i, /change plan/i])
      expect(label.test(layout)).toBe(true);
    // Members INVITE opens the same modal (Skool one component)
    expect(/data-settings-open="invite"/.test(members)).toBe(true);
    expect(members.match(/data-settings-open="invite"/g)).toHaveLength(1);
    expect(members).not.toContain("data-invite");
  });

  test("media viewer replaces lightbox (R2)", () => {
    expect(/<MediaViewer \/>/.test(layout)).toBe(true);
    expect(layout.toLowerCase()).not.toContain("lightbox");
  });

  test("LT-13 header right margin + bell prefetch/cache/skeleton/error", () => {
    const headRight = decls(layout, ".cm__head-right");
    expect(headRight.display).toBe("flex");
    expect(headRight["margin-left"]).toBe("auto");
    // LT-13 geometry (live: badge 25 covered the bell + reached the
    // avatar): bell/avatar are fixed 44px boxes at every width, the
    // badge stays inside the bell box, unread display caps at 99+.
    const bell = decls(layout, ".cm__bell");
    // Fase 3C: 44px box is the --tap-target token now.
    expect(bell.width).toBe("var(--tap-target)");
    expect(bell.height).toBe("var(--tap-target)");
    expect(bell.position).toBe("relative");
    const badge = decls(layout, ".cm__bell .cm__tab-badge");
    expect(badge.position).toBe("absolute"); // inside the bell box
    expect(layout).not.toContain("right: -12px");
    // Account trigger is a 44px button invoker (details/summary
    // retired in O1), same fixed box as the bell.
    expect(layout.match(/\.cm__me-btn\{cursor:pointer;display:grid;place-items:center;width:var\(--tap-target\);height:var\(--tap-target\);/g)).toHaveLength(1);
    expect(layout.match(/popovertarget="cm-me-menu"/g)).toHaveLength(1);
    expect(decls(layout, ".cm__bell-wrap").position).toBe("relative");
    expect(/unread > 99 \? "99\+" : unread/.test(layout)).toBe(true);
    // exact count stays in the accessible label
    expect(/Notifications, \$\{unread\} unread/.test(layout)).toBe(true);
    // no width breakpoint re-sizes the bell or shrinks the gap back
    expect(layout).not.toContain(".cm__bell{width:44px");
    expect(layout).not.toContain(".cm__head-right{gap:4px}");
    expect(layout).not.toContain(".cm__head-right{gap:2px}");
    const listClasses = new Set([...notifList.matchAll(/class="([^"]+)"/g)]
      .flatMap((m) => m[1].split(/\s+/)));
    expect(listClasses.has("nlist__skeleton")).toBe(true);
    expect(layout).not.toContain('<li class="cm__bell-empty">Loading…</li>');
    expect(/retry\.textContent\s*=/.test(layout)).toBe(true);
    expect(layout).not.toContain("bellLoaded");
    // server bell door: LIMIT 12, no COUNT, honest failure
    const bellLimit = Number(shellApi.match(/bellNotifications\(user\.id,\s*(\d+)\)/)?.[1]);
    expect(bellLimit).toBeGreaterThan(0);
    expect(bellLimit).toBeLessThanOrEqual(30); // bell is a preview, not the page
    expect(shellApi).not.toContain("listNotifications");
    const bellStart = notifications.indexOf("export async function bellNotifications");
    const bellEnd = notifications.indexOf("\nexport ", bellStart + 1);
    const bellFn = notifications.slice(bellStart, bellEnd === -1 ? undefined : bellEnd);
    expect(bellFn).not.toContain("COUNT");
  });

  test("LT-17.1 idle-warm 7 tabs off, hover intent stays", () => {
    expect(layout).not.toContain('document.querySelectorAll<HTMLAnchorElement>("a.cm__tab")');
  });

  test("LT-14 Plans clean: no trial, no LEAVE duplicate; Settings leave stays", () => {
    expect(plans).not.toContain("LEAVE GROUP");
    expect(plans).not.toContain("leave-open");
    expect(plans).not.toContain("trial-btn");
    expect(plans).not.toContain("start-trial");
    expect(planApi).not.toContain("start-trial");
    // Business-copy reason: leaving ends paid access — the member
    // must be told before confirming; facts pinned, wording free.
    expect(/paid plan access ends when you leave/i.test(layout)).toBe(true);
  });

  test("search and plans stay pages (Skool), tabbed search results", () => {
    const hrefs = new Set([...search.matchAll(/href\("([^"]+)"\)/g)].map((m) => m[1]));
    for (const h of ["community", "classroom", "members"])
      expect(hrefs.has(h)).toBe(true);
    // Search one system (2026-12-24): the search page carries no
    // second bar — the header box (filled on this page) is the one
    // search input, typing updates results in place.
    expect(search).not.toContain("<form");
    expect(/data-search-results-target/.test(layout)).toBe(true);
    expect(/title="Plans"/.test(plans)).toBe(true);
    expect(/rail=\{false\}/.test(plans)).toBe(true);
  });
});

describe("one prefs surface (Settings) + bell mark-one", () => {
  const ADMIN_PREFS = ["admin_alerts", "admin_reports", "admin_queue",
    "admin_payments", "admin_quests", "admin_system"];

  test("settings Notifications panel: recap + announcements, checklist", () => {
    // Behaviour contract: recap toggle + announcements toggle +
    // category checklist + locked teaser, saved through
    // update-email-prefs.
    const keys = [...layout.matchAll(/data-cm-pref="([a-z_]+)"/g)].map((m) => m[1]);
    expect(keys).toEqual(["recap_enabled", "announcements"]);
    expect(layout).toContain("data-recap-categories");
    expect(layout).toContain("data-recap-teaser");
    expect(layout).toContain("data-recap-status");
    expect(layout).not.toContain("Notification settings</a>");
    // Toggles start disabled until lazy values arrive; failure
    // shows retry instead of guessing a default.
    expect(layout.match(/data-cm-pref="[a-z_]+" disabled/g)).toHaveLength(2);
    expect(layout).toMatch(/data-pref-retry/);
    expect(layout).not.toContain("Always on:");
    expect(layout).not.toContain("daily summary");
    for (const k of [...ADMIN_PREFS, "category_subs", "email_all"])
      expect(layout, k).not.toContain(k);
  });

  test("shell settings: referral + own prefs only; bell rows carry the shared row fields", () => {
    expect(shellApi).toMatch(/getPrefs\(user\.id\)/);
    expect(shellApi).toMatch(/recapStatusForUser\(user\.id\)/);
    expect(shellApi).toMatch(/listCategories\("feed"\)/);
    // Bell rows must carry everything the shared NotificationList
    // row renders: identity, kind icon, actor photo, time.
    const fields = new Set([...shellApi.matchAll(/(\w+):\s*n\.(\w+)/g)]
      .filter((m) => m[1] === m[2]).map((m) => m[1]));
    for (const field of ["id", "kind", "actor_name", "actor_avatar_url", "actor_count", "created_at"])
      expect(fields.has(field)).toBe(true);
  });

  test("bell row click marks the row read and decrements the badge", () => {
    // Rows come from the shared view-model (fold/others behaviour
    // is unit-tested in notification-row.test.ts); the shell only
    // wires mark-one (every folded id) + mark-all.
    expect(/buildNotificationGroups\(items\)/.test(layout)).toBe(true);
    expect(/action:\s*"mark-notification-read"/.test(layout)).toBe(true);
    expect(/keepalive:\s*true/.test(layout)).toBe(true);
    expect(/mark-notifications-read/.test(layout)).toBe(true);
  });

  test("notifications page: list only, prefs moved to Settings", () => {
    expect(notifPage).not.toContain("data-pref");
    expect(notifPage).not.toContain("getPrefs");
    expect(notifPage).not.toContain("Email preferences");
    expect(notifPage).not.toContain("nt__item"); // card list dead, component owns rows
    expect(/action:\s*"mark-notification-read"/.test(notifPage)).toBe(true);
    expect(/mark-notifications-read/.test(notifPage)).toBe(true); // mark-all kept
    expect(notifPage).not.toContain("data-cat");
    expect(notifPage).not.toContain("New posts by category");
    for (const k of [...ADMIN_PREFS, "category_subs", "email_all"])
      expect(notifPage, k).not.toContain(k);
  });

  test("feed api: recap prefs, no get-email-prefs, mark-one, no auto-join", () => {
    expect(feedApi).not.toContain("get-email-prefs");
    expect(/\["recap_enabled",\s*"announcements"\]/.test(feedApi)).toBe(true);
    expect(feedApi).toContain("recap_excluded_category_ids");
    const actions = new Set([...feedApi.matchAll(/body\.action === "([^"]+)"/g)]
      .map((m) => m[1]));
    expect(actions.has("mark-notification-read")).toBe(true);
    expect(/markOneRead\(user\.id, id\)/.test(feedApi)).toBe(true);
    expect(/from "[^"]*plugins\/community\/src\/reports"/.test(feedApi)).toBe(true);
    expect(/assertActiveMember\(\{ id: user\.id, role: user\.role \}\)/.test(feedApi)).toBe(true);
    // membership check runs before any auto-join door
    expect(feedApi.indexOf("noAutoJoin"))
      .toBeLessThan(feedApi.indexOf("joinCommunity(COMMUNITY_ID"));
    for (const k of [...ADMIN_PREFS, "category_subs", "email_all"])
      expect(feedApi, k).not.toContain(k);
  });

  test("unsubscribe labels: recap + announcements + all + legacy map", () => {
    // Label map structure: both scopes + all + legacy scopes map
    // to a human label; no mandatory-mail text remains.
    const labelMap = new Map([...unsubscribe.matchAll(/(\w+):\s*"([^"]*email[^"]*)"/g)]
      .map((m) => [m[1], m[2]]));
    for (const k of ["recap", "announcements", "all", "daily_summary",
      "quests", "events", "comments", "level_up"])
      expect(labelMap.has(k)).toBe(true);
    expect(labelMap.get("quests")).toBe(labelMap.get("recap"));
    expect(labelMap.get("daily_summary")).toBe(labelMap.get("recap"));
    expect(/mandatory/i.test(unsubscribe)).toBe(false);
    expect(unsubscribe).not.toContain("category_subs");
  });
});

describe("Batch B bell + notifications page geometry (parsed CSS)", () => {
  test("bell <=640px: rows scroll alone, header + See-all stay visible", () => {
    const pop = decls(mediaBlock(layout, "@media (max-width:" + "640px)"), ".cm__bell-pop");
    expect(pop.display).toBe("flex");
    expect(pop["flex-direction"]).toBe("column");
    expect(pop.overflow).toBe("hidden"); // popover itself never scrolls
    const list480 = mediaBlock(notifList, "@media (max-width: " + "640px)");
    const compact = decls(list480, ".nlist--compact");
    expect(compact.display).toBe("flex");
    expect(compact["flex-direction"]).toBe("column");
    expect(compact["min-height"]).toBe("0");
    const groups = decls(list480, ".nlist--compact .nlist__groups");
    expect(groups["overflow-y"]).toBe("auto"); // the one scroll owner
    expect(groups["min-height"]).toBe("0");
    expect(decls(list480, ".nlist--compact .nlist__head").flex).toBe("none");
    expect(decls(list480, ".nlist--compact .nlist__see-all").flex).toBe("none");
    // Chrome the geometry protects actually exists in the component.
  });
  test("notifications page ~680px centered, Load older cursor append (pagination phase 2)", () => {
    const page = decls(notifList, ".nlist--page");
    expect(page["max-width"]).toBe("680px");
    expect(page["margin-inline"]).toBe("auto");
    expect(/load older/i.test(notifPage)).toBe(true);
    expect(/Showing \{showing\} of \{total\}/.test(notifPage)).toBe(true);
    expect(notifPage).not.toContain("nt-" + "pager"); // pager dead (absence)
    // Cursor append: 30 per slice, retention cap 1,000 explained;
    // the paged MCP door keeps its 30-per-page default.
    expect(notifPage).toMatch(/data-next-cursor/);
    expect(notifPage).toMatch(/Showing newest 1,000 kept notifications\./);
    expect(NOTIFICATIONS_PER_PAGE).toBe(30);
    expect(NOTIFICATIONS_MAX_LIMIT).toBe(1000);
  });
});
