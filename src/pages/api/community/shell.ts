// Lazy shell data (perf Stage C): bell items (prefetched by the
// layout on idle/hover, LT-13) and settings/invite data load off
// the page render instead of on every community page.
import type { APIRoute } from "astro";
import { viewerUser } from "../../../lib/identity";
import { bellNotifications } from "../../../../plugins/community/src/notifications";
import { referralStats } from "../../../../plugins/community/src/referral";
import { apiFail, apiOk } from "../../../lib/api";

export const prerender = false;

const json = (data: unknown, status = 200) =>
  apiOk(data, status, { "Cache-Control": "private, no-store" });
const fail = (message: string, status: number) =>
  apiFail(message, status, { headers: { "Cache-Control": "private, no-store" } });

export const GET: APIRoute = async ({ locals, url }) => {
  const user = viewerUser(locals);
  if (!user) return fail("Sign in first", 401);
  const part = url.searchParams.get("part");
  if (part === "bell") {
    // LT-13: LIMIT 12, no COUNT, and a failure is a failure — the
    // old catch-to-empty told members with a badge "no notifications".
    try {
      const items = await bellNotifications(user.id, 12);
      return json({ items: items.map((n) => ({
        id: n.id, href: n.href, actor_name: n.actor_name,
        actor_count: n.actor_count, text: n.text, read_at: n.read_at })) });
    } catch { return fail("Could not load notifications. Try again.", 500); }
  }
  if (part === "settings") {
    // Referral only: email prefs live on the one notifications
    // surface, never in the shell (no prefs leak to any login).
    const referral = await referralStats(user.id).catch(() => null);
    return json({ referral });
  }
  return fail("Unknown part", 400);
};
