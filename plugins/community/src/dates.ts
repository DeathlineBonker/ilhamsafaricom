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

/** Stored event timezones are free text at the API boundary; an
 *  unknown zone must degrade to the community zone, never throw
 *  a RangeError that 500s the whole calendar page. */
export function validTimeZone(tz?: string | null): string {
  if (!tz) return COMMUNITY_TZ;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return COMMUNITY_TZ;
  }
}

/** YYYY-MM-DD of an instant *in the given zone* (default community
 *  zone). This is the calendar cell an event belongs to: slicing the
 *  UTC ISO string puts a 00:30 WITA event on the previous UTC day
 *  while its label already says the next day. "" for invalid dates. */
export function dateKeyInTimeZone(iso: string | Date, tz?: string | null): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: validTimeZone(tz), year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year").padStart(4, "0")}-${get("month")}-${get("day")}`;
}

/** Calendar ?month=YYYY-MM, validated. Anything else (2026-13,
 *  0099-01, garbage) falls back to the current month in the
 *  community zone — not UTC, so the default month always contains
 *  "today" as the page highlights it, even in the first WITA hours
 *  of a month when UTC is still in the previous one. */
export function parseCalendarMonth(
  param: string | null | undefined, now = new Date(),
): { year: number; month: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(param ?? "");
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (year >= 1970 && year <= 2100 && month >= 1 && month <= 12)
      return { year, month };
  }
  const key = dateKeyInTimeZone(now);
  return { year: Number(key.slice(0, 4)), month: Number(key.slice(5, 7)) };
}

/** UTC [from, to] query window covering one Mon-first 42-cell month
 *  grid, widened by a day on each side: an event whose *local* date
 *  (in its own timezone, UTC-12..UTC+14) falls in a grid cell starts
 *  at most ~14h before / ~12h after that cell's UTC midnight, so a
 *  1-day margin always captures it. Querying a fixed now-relative
 *  window instead made far-past/future months render empty. */
export function calendarGridWindow(
  year: number, month: number,
): { from: string; to: string } {
  const first = Date.UTC(year, month - 1, 1);
  const lead = (new Date(first).getUTCDay() + 6) % 7; // Monday = 0
  const gridStart = first - lead * 86_400_000;
  return {
    from: new Date(gridStart - 86_400_000).toISOString(),
    to: new Date(gridStart + 43 * 86_400_000).toISOString(),
  };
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
