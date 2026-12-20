// Notification inbox view-model: the ONE row/group/fold logic for
// the bell dropdown (compact) and the /notifications page, fed by
// the same NotificationRow shape both doors already return.
// Adapted from public notification-centre components (PrequelUI
// Animate Notification Center via 21st.dev, MIT; shadcn/ui blocks,
// MIT) to this stack: pure functions, no framework, token colours
// stay owned by tokens.css. Pure + tiny on purpose: the bell client
// script imports this into the member shell bundle, so it must
// never pull in notifications.ts (DB) or rules.ts (zod) — dates.ts
// is the only dependency.
import { dateKeyInTimeZone, displayDate, fullDateTime } from "../../../src/lib/format";

/** Structural subset of NotificationRow (notifications.ts) plus the
 *  bell JSON door: kind/created_at/avatar are optional so a payload
 *  without them degrades (generic tile, no time/group header)
 *  instead of breaking the bell. */
export interface NotificationRowInput {
  id: string;
  kind?: string | null;
  text: string;
  href: string;
  read_at: string | null;
  created_at?: string | null;
  actor_count?: number | null;
  actor_name?: string | null;
  actor_avatar_url?: string | null;
}

/** One icon per registry kind (notifications.ts NOTIFICATION_REGISTRY
 *  is the kind owner; the unit test locks this map to its keys).
 *  Lucide icon names (ISC), inlined as SVG paths below — no package. */
export const NOTIFICATION_KIND_ICONS: Record<string, string> = {
  system: "bell",
  comment: "message-square",
  like: "heart",
  mention: "at-sign",
  quest_review: "flag",
  moderation: "shield",
  plan: "crown",
  event: "calendar",
  level_up: "trending-up",
  team: "users",
  announcement: "megaphone",
};

/** Inner SVG markup per icon (24 viewBox, stroke=currentColor set by
 *  the renderer). Static trusted strings only — never user data. */
export const NOTIFICATION_ICON_SVG: Record<string, string> = {
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  "message-square": '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  "at-sign": '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  crown: '<path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7z"/><path d="M5 20h14"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  "trending-up": '<path d="m22 7-8.5 8.5-5-5L2 17"/><path d="M16 7h6v6"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
};

export function notificationIcon(kind?: string | null): string {
  return NOTIFICATION_KIND_ICONS[kind ?? ""] ?? "bell";
}

/** Initials for the avatar face; "" when there is no actor name —
 *  a system notification gets an icon tile, never a "?" avatar. */
export function notificationInitials(name?: string | null): string {
  return (name ?? "").trim().split(/\s+/).filter(Boolean)
    .map((w) => w[0]).slice(0, 2).join("").toUpperCase();
}

/** https-only avatar URL for the row face. Deliberately local and
 *  tiny (shell bundle budget); the page-side Avatar component still
 *  validates through rules.ts, and a failed <img> removes itself. */
export function notificationAvatarUrl(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const url = raw.trim();
  if (!url || url.length > 500) return "";
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password
      ? url : "";
  } catch { return ""; }
}

export interface NotificationViewRow {
  /** Every notification id folded into this row (click marks all). */
  ids: string[];
  kind: string;
  icon: string;
  href: string;
  text: string;
  actorName: string;
  /** "and N others" count from group aggregation (0 = none). */
  othersCount: number;
  /** Consecutive identical rows folded into this one (1 = single). */
  foldCount: number;
  unread: boolean;
  unreadCount: number;
  /** Avatar face when an actor exists; "" initials = icon tile. */
  initials: string;
  avatarUrl: string;
  createdAt: string;
  timeLabel: string;
  fullTimeLabel: string;
}

export type NotificationGroupKey = "today" | "yesterday" | "earlier" | "unknown";
export interface NotificationGroup {
  key: NotificationGroupKey;
  /** "" for unknown dates: render rows without a group header. */
  label: string;
  rows: NotificationViewRow[];
}

function groupKeyFor(createdAt: string, now: number): NotificationGroupKey {
  if (!createdAt || !Number.isFinite(new Date(createdAt).getTime())) return "unknown";
  const key = dateKeyInTimeZone(createdAt); // Asia/Makassar day
  if (key === dateKeyInTimeZone(new Date(now))) return "today";
  // WITA has no DST, so now-24h is exactly yesterday's calendar day.
  if (key === dateKeyInTimeZone(new Date(now - 86_400_000))) return "yesterday";
  return "earlier";
}

const GROUP_LABELS: Record<NotificationGroupKey, string> = {
  today: "Today", yesterday: "Yesterday", earlier: "Earlier", unknown: "",
};

/**
 * Rows (newest first, as both doors return them) -> day groups with
 * consecutive identical rows folded into one "×N" row. Identical =
 * same kind + actor + text + href (three "Your VIP plan is active"
 * from three orders are one inbox line; the data is untouched and
 * every folded id is carried so a click marks them all read).
 * Unread wins inside a fold; the newest row supplies time/face.
 */
export function buildNotificationGroups(
  rows: NotificationRowInput[], now = Date.now(),
): NotificationGroup[] {
  const folded: { key: NotificationGroupKey; row: NotificationViewRow }[] = [];
  for (const n of rows) {
    const actorName = (n.actor_name ?? "").trim();
    const foldKey = [n.kind ?? "", actorName, n.text, n.href].join("\n");
    const prev = folded[folded.length - 1];
    // Fold only inside one day group: an identical row from
    // yesterday stays under Yesterday, never absorbed into Today.
    if (prev && (prev as { foldKey?: string }).foldKey === foldKey
      && prev.key === groupKeyFor(n.created_at ?? "", now)) {
      prev.row.ids.push(n.id);
      prev.row.foldCount += 1;
      if (!n.read_at) { prev.row.unread = true; prev.row.unreadCount += 1; }
      continue;
    }
    const createdAt = n.created_at ?? "";
    const validDate = !!createdAt && Number.isFinite(new Date(createdAt).getTime());
    const row: NotificationViewRow = {
      ids: [n.id],
      kind: n.kind ?? "",
      icon: notificationIcon(n.kind),
      href: n.href ?? "",
      text: n.text,
      actorName,
      othersCount: Math.max(0, (n.actor_count ?? 1) - 1),
      foldCount: 1,
      unread: !n.read_at,
      unreadCount: n.read_at ? 0 : 1,
      initials: notificationInitials(actorName),
      avatarUrl: actorName ? notificationAvatarUrl(n.actor_avatar_url) : "",
      createdAt,
      timeLabel: validDate ? displayDate(createdAt, now) : "",
      fullTimeLabel: validDate ? fullDateTime(createdAt) : "",
    };
    const entry = { key: groupKeyFor(createdAt, now), row } as
      { key: NotificationGroupKey; row: NotificationViewRow; foldKey: string };
    entry.foldKey = foldKey;
    folded.push(entry);
  }
  const groups: NotificationGroup[] = [];
  for (const { key, row } of folded) {
    const group = groups.find((g) => g.key === key)
      ?? groups[groups.push({ key, label: GROUP_LABELS[key], rows: [] }) - 1];
    group.rows.push(row);
  }
  return groups;
}
