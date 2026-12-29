// Lazy shell data (perf Stage C): bell items (prefetched by the
// layout on idle/hover, LT-13) and settings/invite data load off
// the page render instead of on every community page.
import type { APIRoute } from "astro";
import { viewerUser } from "../../../lib/identity";
import { bellNotifications, unreadCountStrict } from "../../../../plugins/community/src/notifications";
import { referralStats } from "../../../../plugins/community/src/referral";
import { getPrefs } from "../../../../plugins/community/src/email";
import { listCategories } from "../../../../plugins/community/src/feed";
import { recapStatusForUser } from "../../../../plugins/community/src/recap";
import { apiFail, apiOk } from "../../../lib/api";
import {
  isCommunityHostname, shortPath,
} from "../../../../plugins/community/src/constants";

export const prerender = false;

const json = (data: unknown, status = 200) =>
  apiOk(data, status, { "Cache-Control": "private, no-store" });
const fail = (message: string, status: number) =>
  apiFail(message, status, { headers: { "Cache-Control": "private, no-store" } });

export const GET: APIRoute = async ({ locals, url }) => {
  const user = viewerUser(locals);
  if (!user) return fail("Sign in first", 401);
  const part = url.searchParams.get("part");
  if (part === "bell-count") {
    // Fase 3A live bell: count only, no items. A failure is a 500,
    // never a fake 0 that would hide a real badge.
    try {
      return json({ unread: await unreadCountStrict(user.id) });
    } catch { return fail("Could not load notifications. Try again.", 500); }
  }
  if (part === "bell") {
    // LT-13: LIMIT 12, no COUNT, and a failure is a failure — the
    // old catch-to-empty told members with a badge "no notifications".
    try {
      const items = await bellNotifications(user.id, 12);
      // kind/avatar/created_at feed the shared NotificationList row
      // (icon tile, actor photo, time, day group) — same fields the
      // page rows carry, no second bell shape.
      return json({ items: items.map((n) => ({
        id: n.id, kind: n.kind,
        // Pola C: bell hrefs are short on the community hostname;
        // the stored long path stays correct on the website host.
        href: isCommunityHostname(url.hostname) ? shortPath(n.href) : n.href,
        actor_name: n.actor_name,
        actor_avatar_url: n.actor_avatar_url, actor_count: n.actor_count,
        text: n.text, read_at: n.read_at, created_at: n.created_at })) });
    } catch { return fail("Could not load notifications. Try again.", 500); }
  }
  if (part === "settings") {
    // Referral + the session owner's own email prefs, recap
    // status (plan cadence + schedule) and the feed category
    // checklist (Settings Notifications panel is the one prefs
    // surface). Read-only; no other login's prefs here.
    const [referral, prefs, recap, categories] = await Promise.all([
      referralStats(user.id).catch(() => null),
      getPrefs(user.id).catch(() => null),
      recapStatusForUser(user.id).catch(() => null),
      listCategories("feed").catch(() => []),
    ]);
    return json({
      referral, prefs, recap,
      categories: categories.map((c) => ({ id: c.id, label: c.label })),
    });
  }
  return fail("Unknown part", 400);
};
