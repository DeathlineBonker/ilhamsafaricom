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

describe("tahap 2.5 shell modal/rail Skool pattern", () => {
  test("MR-01/MR-02 rail static (not sticky), container wide 1280", () => {
    expect(layout).toContain(".cm { max-width: 1280px;");
    expect(layout).toContain(".cm__rail{position:static;");
    expect(layout).not.toContain(".cm__rail{position:sticky");
  });

  test("post native modal: no post page, slug redirects to feed+modal", () => {
    expect(layout).toContain('id="cm-post-modal"');
    expect(layout).toContain("history.pushState({ ...history.state, cmPost: href, seq }");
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
    // One inbox component: bell renders NotificationList compact,
    // which owns the mark-all + see-all chrome for both surfaces.
    expect(layout).toContain('class="cm__bell-wrap"');
    expect(layout).toContain("mark-notifications-read");
    expect(notifList).toContain("Mark all read");
    expect(notifList).toContain("See all notifications");
    expect(layout).not.toContain('<a class="cm__bell"');
    expect(layout).not.toContain("cm__bell-item"); // text-only renderer dead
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
  });

  test("media viewer replaces lightbox (R2)", () => {
    expect(layout).toContain("<MediaViewer />");
    expect(layout.toLowerCase()).not.toContain("lightbox");
  });

  test("LT-13 header right margin + bell prefetch/cache/skeleton/error", () => {
    expect(layout).toContain(".cm__head-right{display:flex;align-items:center;gap:12px;margin-left:auto}");
    // LT-13 geometry (live: badge 25 covered the bell + reached the
    // avatar): bell/avatar are fixed 44px boxes at every width, the
    // badge stays inside the bell box, unread display caps at 99+.
    expect(layout).toContain(".cm__bell { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; flex: none;");
    expect(layout).toContain(".cm__bell .cm__tab-badge { position: absolute; top: 2px; right: 2px; margin: 0;");
    expect(layout).not.toContain("right: -12px");
    // Account trigger is a 44px button invoker (details/summary
    // retired in O1), same fixed box as the bell.
    expect(layout.match(/\.cm__me-btn\{cursor:pointer;display:grid;place-items:center;width:44px;height:44px;/g)).toHaveLength(1);
    expect(layout.match(/popovertarget="cm-me-menu"/g)).toHaveLength(1);
    expect(layout).toContain(".cm__bell-wrap{position:relative;flex:none}");
    expect(layout).toContain('{unread > 99 ? "99+" : unread}');
    // exact count stays in the accessible label
    expect(layout).toContain("`Notifications, ${unread} unread`");
    // no width breakpoint re-sizes the bell or shrinks the gap back
    expect(layout).not.toContain(".cm__bell{width:44px");
    expect(layout).not.toContain(".cm__head-right{gap:4px}");
    expect(layout).not.toContain(".cm__head-right{gap:2px}");
    expect(notifList).toContain('class="nlist__skeleton"');
    expect(layout).not.toContain('<li class="cm__bell-empty">Loading…</li>');
    expect(layout).toContain('retry.textContent = "Retry"');
    expect(layout).not.toContain("bellLoaded");
    // server bell door: LIMIT 12, no COUNT, honest failure
    expect(shellApi).toContain("bellNotifications(user.id, 12)");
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
    expect(layout).toContain("Any paid plan access ends when you leave.");
  });

  test("search and plans stay pages (Skool), tabbed search results", () => {
    expect(search).toContain('href("community")');
    expect(search).toContain('href("classroom")');
    expect(search).toContain('href("members")');
    expect(plans).toContain('title="Plans"');
    expect(plans).toContain("rail={false}");
  });
});

describe("one prefs surface (Settings) + bell mark-one", () => {
  const ADMIN_PREFS = ["admin_alerts", "admin_reports", "admin_queue",
    "admin_payments", "admin_quests", "admin_system"];

  test("settings Notifications panel: two toggles, save door, no link", () => {
    // Behaviour contract, not wording: exactly the two optional
    // keys live in the panel, saved through update-email-prefs.
    const keys = [...layout.matchAll(/data-cm-pref="([a-z_]+)"/g)].map((m) => m[1]);
    expect(keys).toEqual(["daily_summary", "announcements"]);
    expect(layout.match(/update-email-prefs/g)).toHaveLength(1);
    expect(layout).not.toContain("Notification settings</a>");
    // Toggles start disabled until lazy values arrive; failure
    // shows retry instead of guessing a default.
    expect(layout.match(/data-cm-pref="[a-z_]+" disabled/g)).toHaveLength(2);
    expect(layout).toMatch(/data-pref-retry/);
    // Always-on line stays exact: it is the member-facing promise
    // that payment/security email cannot be turned off.
    expect(layout).toContain("Always on: payments, security, invites, bans, plan changes.");
    expect(layout).toMatch(/bell \+ daily summary/);
    for (const k of [...ADMIN_PREFS, "category_subs", "email_all"])
      expect(layout, k).not.toContain(k);
  });

  test("shell settings: referral + own prefs only; bell rows carry the shared row fields", () => {
    expect(shellApi).toMatch(/getPrefs\(user\.id\)/);
    expect(shellApi).toMatch(/return json\(\{ referral, prefs \}\)/);
    // Bell rows must carry everything the shared NotificationList
    // row renders: identity, kind icon, actor photo, time.
    for (const field of ["id", "kind", "actor_name", "actor_avatar_url", "actor_count", "created_at"]) {
      expect(shellApi).toContain(`${field}: n.${field}`);
    }
  });

  test("bell row click marks the row read and decrements the badge", () => {
    // Rows come from the shared view-model (fold/others behaviour
    // is unit-tested in notification-row.test.ts); the shell only
    // wires mark-one (every folded id) + mark-all.
    expect(layout).toContain("buildNotificationGroups(items)");
    expect(layout).toContain('action: "mark-notification-read", id');
    expect(layout).toContain("keepalive: true");
    expect(layout).toContain("mark-notifications-read");
  });

  test("notifications page: list only, prefs moved to Settings", () => {
    expect(notifPage).not.toContain("data-pref");
    expect(notifPage).not.toContain("getPrefs");
    expect(notifPage).not.toContain("Email preferences");
    expect(notifPage).not.toContain("nt__item"); // card list dead, component owns rows
    expect(notifPage).toContain('action: "mark-notification-read", id');
    expect(notifPage).toContain("mark-notifications-read"); // mark-all kept
    expect(notifPage).not.toContain("data-cat");
    expect(notifPage).not.toContain("New posts by category");
    for (const k of [...ADMIN_PREFS, "category_subs", "email_all"])
      expect(notifPage, k).not.toContain(k);
  });

  test("feed api: two toggles, no get-email-prefs, mark-one, no auto-join", () => {
    expect(feedApi).not.toContain("get-email-prefs");
    expect(feedApi).toContain('["daily_summary", "announcements"]');
    expect(feedApi).toContain('body.action === "mark-notification-read"');
    expect(feedApi).toContain("markOneRead(user.id, id)");
    expect(feedApi).toContain('from "../../../../plugins/community/src/reports"');
    expect(feedApi).toContain("assertActiveMember({ id: user.id, role: user.role })");
    // membership check runs before any auto-join door
    expect(feedApi.indexOf("noAutoJoin"))
      .toBeLessThan(feedApi.indexOf("joinCommunity(COMMUNITY_ID"));
    for (const k of [...ADMIN_PREFS, "category_subs", "email_all"])
      expect(feedApi, k).not.toContain(k);
  });

  test("unsubscribe labels: two toggles + all + legacy map, mandatory stays", () => {
    expect(unsubscribe).toContain('daily_summary: "daily summary email"');
    expect(unsubscribe).toContain('announcements: "announcement email"');
    expect(unsubscribe).toContain('all: "daily summary and announcement email"');
    // legacy social scopes read as the daily summary they now map to
    for (const legacy of ["quests", "events", "comments", "level_up"])
      expect(unsubscribe, legacy).toContain(`${legacy}: "daily summary email"`);
    expect(unsubscribe).toContain("Mandatory email still sends.");
    expect(unsubscribe).not.toContain("category_subs");
  });
});
