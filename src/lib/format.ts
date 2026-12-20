// ONE owner for date / money / HTML-escape / SHA-256 formatting
// (mega D2). Community dates.ts, payment format.ts, the constants
// formatIdr copy, locale formatDate, every local esc, and every
// hand-rolled SHA-256 hex loop moved here; importers point here and
// the copies are deleted. Semantics locked by the contract:
// - Makassar dates are the null-safe superset: null/undefined/
//   invalid input renders "" (payment behaviour), valid input
//   renders exactly as community dates did (Asia/Makassar pinned).
// - formatDate (blog locale) moved as-is: ID language,
//   NO timezone pin (the blog day follows the runtime zone, as before).
// - escapeHtml is the full 5-entity escape. CSV esc (members.ts)
//   and escapeLike are NOT HTML escape and stay where they are.
// - sha256 is byte-identical to every loop it replaces: same
//   UTF-8 bytes in, same lowercase hex out. Stored token hashes
//   must keep matching; vectors are pinned in dates.test.ts.
export const MAKASSAR_TZ = "Asia/Makassar";

const valid = (iso: string | null | undefined): iso is string =>
  !!iso && !Number.isNaN(Date.parse(iso));

const parts = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: MAKASSAR_TZ, ...opts }).format(new Date(iso));

const yearInTz = (d: Date) =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: MAKASSAR_TZ, year: "numeric" }).format(d));

/** "Dec 14" this year, "Dec 14, 2025" otherwise. Invalid -> "". */
export function shortDate(iso: string | null | undefined, now = Date.now()): string {
  if (!valid(iso)) return "";
  const sameYear = yearInTz(new Date(iso)) === yearInTz(new Date(now));
  return parts(iso, sameYear
    ? { month: "short", day: "numeric" }
    : { month: "short", day: "numeric", year: "numeric" });
}

/** Always with year: joined dates, plan expiry, order dates. */
export function longDate(iso: string | null | undefined): string {
  if (!valid(iso)) return "";
  return parts(iso, { month: "short", day: "numeric", year: "numeric" });
}

/** Day-first with year: "14 Dec 2026" (checkout/adapter copy and
 *  connected-apps, unified to Makassar; fallback is the caller's). */
export function dayFirstDate(iso: string | null | undefined): string {
  if (!valid(iso)) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: MAKASSAR_TZ, day: "numeric", month: "short", year: "numeric",
  }).format(new Date(iso));
}

/** Tooltip: "Dec 14, 2026, 11:20 WITA". */
export function fullDateTime(iso: string | null | undefined): string {
  if (!valid(iso)) return "";
  return parts(iso, {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short",
  });
}

/** Pay-page deadline: "14 Dec, 11:20 WITA" (no year). */
export function deadlineDateTime(iso: string | null | undefined): string {
  if (!valid(iso)) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: MAKASSAR_TZ, day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(iso)) + " WITA";
}

/** Stored event timezones are free text at the API boundary; an
 *  unknown zone must degrade to the community zone, never throw
 *  a RangeError that 500s the whole calendar page. */
export function validTimeZone(tz?: string | null): string {
  if (!tz) return MAKASSAR_TZ;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return MAKASSAR_TZ;
  }
}

/** YYYY-MM-DD of an instant *in the given zone* (default Makassar).
 *  This is the calendar cell an event belongs to: slicing the UTC
 *  ISO string puts a 00:30 WITA event on the previous UTC day
 *  while its label already says the next day. "" for invalid. */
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
 *  0099-01, garbage) falls back to the current month in Makassar —
 *  not UTC, so the default month always contains "today" as the
 *  page highlights it, even in the first WITA hours of a month
 *  when UTC is still in the previous one. */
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
export function dateTime(iso: string | null | undefined, now = Date.now()): string {
  if (!valid(iso)) return "";
  return `${shortDate(iso, now)}, ${parts(iso, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

/**
 * Post/comment timestamp: relative only inside 24h ("just now",
 * "5m ago", "3h ago"), then the actual date like Skool.
 */
export function displayDate(iso: string | null | undefined, now = Date.now()): string {
  if (!valid(iso)) return "";
  const diff = now - new Date(iso).getTime();
  if (diff >= 0 && diff < 60_000) return "just now";
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return shortDate(iso, now);
}

const DATE_FORMATS_KEY = Symbol.for("emdash:template-blog:date-formats");
const g = globalThis as Record<symbol, unknown>;
// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern
const dateFormats = (g[DATE_FORMATS_KEY] ??= new Map()) as Map<string, Intl.DateTimeFormat>;

/**
 * Blog date in the given locale ("id" -> id-ID, anything else ->
 * en-US; the site default locale is en, whose long/short output is
 * identical to en-US). Moved from utils/locale.ts with NO timezone
 * pin, as before. The owner stays dependency-free on purpose:
 * client tabs and plugins import it, so it must not pull the CMS
 * config (getSiteLocale) into their bundles.
 */
export function formatDate(
  date: Date,
  month: "long" | "short",
  locale?: string,
): string {
  if (Number.isNaN(date.getTime())) return "Invalid Date";
  const tag = locale === "id" ? "id-ID" : "en-US";
  const key = `${tag}:${month}`;
  let format = dateFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(tag, { year: "numeric", month, day: "numeric" });
    dateFormats.set(key, format);
  }
  return format.format(date);
}

/** Count label with thousand separators (Manage queues/totals).
 *  Moved from admin/window.tsx (C15 bundle): the Manage shell must
 *  not import the window owner (all of Radix) just to format a
 *  badge count; window.tsx re-exports this for the tabs. */
export function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

/** Money label: "Rp150.124" (rounded, id-ID grouping). */
export const formatIdr = (amount: number): string =>
  "Rp" + Math.round(amount).toLocaleString("id-ID");

/** Full 5-entity HTML escape (& < > " '). */
export function escapeHtml(v: unknown): string {
  return String(v ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** SHA-256 lowercase hex of UTF-8 text or raw bytes. Byte-identical
 *  to every hand-rolled loop it replaces — stored hashes keep
 *  matching. Truncations slice the hex at the call site. */
export async function sha256(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
