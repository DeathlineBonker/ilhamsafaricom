// Payment-owned formatting. The cashier must not import a selling
// plugin (community) for money/date labels: any seller, or no seller,
// still gets a working pay page, admin and cashier email.
export const PAYMENT_TZ = "Asia/Makassar";

export const formatIdr = (amount: number): string =>
  "Rp" + Math.round(amount).toLocaleString("id-ID");

const parts = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: PAYMENT_TZ, ...opts })
    .format(new Date(iso));

const yearInTz = (d: Date) =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: PAYMENT_TZ, year: "numeric" }).format(d));

/** "Dec 14" this year, "Dec 14, 2025" otherwise. Invalid input -> "". */
export function shortDate(iso: string | null | undefined, now = Date.now()): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "";
  const sameYear = yearInTz(new Date(iso)) === yearInTz(new Date(now));
  return parts(iso, sameYear
    ? { month: "short", day: "numeric" }
    : { month: "short", day: "numeric", year: "numeric" });
}

/** Always with year: order expiry, paid date, refund date. */
export function longDate(iso: string | null | undefined): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "";
  return parts(iso, { month: "short", day: "numeric", year: "numeric" });
}

/** "Dec 14, 2026, 11:20 WITA" — admin tables / email detail lines. */
export function fullDateTime(iso: string | null | undefined): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "";
  return parts(iso, {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short",
  });
}

export function dateTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "";
  return `${shortDate(iso, now)}, ${parts(iso, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

export function escapeHtml(v: unknown): string {
  return String(v ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
