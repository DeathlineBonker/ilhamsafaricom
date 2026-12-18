// Lazy shell data (perf Stage C): bell items and settings/invite data
// load on first open instead of on every community page render.
import type { APIRoute } from "astro";
import { viewerUser } from "../../../lib/identity";
import { listNotifications } from "../../../../plugins/community/src/notifications";
import { referralStats } from "../../../../plugins/community/src/referral";
import { getPrefs } from "../../../../plugins/community/src/email";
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
    const { items } = await listNotifications(user.id, 1).catch(() => ({ items: [] }));
    return json({ items: items.slice(0, 12).map((n) => ({
      href: n.href, actor_name: n.actor_name, text: n.text, read_at: n.read_at })) });
  }
  if (part === "settings") {
    const [referral, prefs] = await Promise.all([
      referralStats(user.id).catch(() => null),
      getPrefs(user.id).catch(() => null),
    ]);
    return json({ referral, prefs });
  }
  return fail("Unknown part", 400);
};
