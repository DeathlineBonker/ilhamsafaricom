// One date language for every community surface (Skool pattern):
// recent activity may be relative, everything else shows the actual
// calendar date. All rendering is pinned to Asia/Makassar (WITA) so
// server, member, and admin see the same day; the full timestamp
// lives in the title tooltip via fullDateTime().
export const COMMUNITY_TZ = "Asia/Makassar";

const parts = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: COMMUNITY_TZ, ...opts }).format(new Date(iso));

const yearInTz = (d: Date) =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: COMMUNITY_TZ, year: "numeric" }).format(d));

/** "Dec 14" this year, "Dec 14, 2025" otherwise. */
export function shortDate(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const sameYear = yearInTz(d) === yearInTz(new Date(now));
  return parts(iso, sameYear
    ? { month: "short", day: "numeric" }
    : { month: "short", day: "numeric", year: "numeric" });
}

/** Always with year: joined dates, plan expiry, scheduled starts. */
export function longDate(iso: string): string {
  return parts(iso, { month: "short", day: "numeric", year: "numeric" });
}

/** Tooltip: "Dec 14, 2026, 11:20 WITA". */
export function fullDateTime(iso: string): string {
  return parts(iso, {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short",
  });
}

/** Date + time without tooltip: notifications, manage queues, orders. */
export function dateTime(iso: string, now = Date.now()): string {
  return `${shortDate(iso, now)}, ${parts(iso, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

/**
 * Post/comment timestamp: relative only inside 24h ("just now",
 * "5m ago", "3h ago"), then the actual date like Skool.
 */
export function displayDate(iso: string, now = Date.now()): string {
  const diff = now - new Date(iso).getTime();
  if (diff >= 0 && diff < 60_000) return "just now";
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return shortDate(iso, now);
}
