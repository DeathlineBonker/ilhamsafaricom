// Calendar (Slice 6): events + RSVPs. One file, one job; SQL only here.
// Reminders are bell-only; a cancelled or changed published
// event is transactional email to RSVP-going members.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { notifyEvent } from "./email";
import { canRoleNumber } from "./capability";
import { normalizeRichBody } from "./portable";
import { gateForResource, isSafeUrl, redactLockedEvent, resolveEffectiveGate, validEventTimes, type EventInput, type EventRow } from "./rules";
import { assertActiveMember, getDb } from "./store";
import { assertPlanCanWrite, gateContext } from "./tiers";
import { clampLimit, pageMeta } from "../../../src/lib/pagination";
import { eventFull } from "./tier-experience";
import { validTimeZone } from "../../../src/lib/format";

const SELECT = `SELECT e.id, e.title, e.description, e.description_pt, e.starts_at, e.ends_at,
  e.timezone, e.location, e.join_url, e.cover_url, e.gate_tier, e.gate_level, e.status, e.capacity,
  (SELECT COUNT(*) FROM community_rsvps r WHERE r.event_id = e.id AND r.status = 'going') AS going_count,
  (SELECT r.status FROM community_rsvps r WHERE r.event_id = e.id AND r.user_id = ?) AS my_rsvp
  FROM community_events e`;

/** Manage events, honestly paged (pagination phase 1): upcoming
 *  first (future events can never fall off a cap), then past newest
 *  first, stable (starts_at, id) within each side. */
export async function listEventsAdmin(page = 1, perPage = 25): Promise<{
  events: EventRow[]; total: number; page: number; pages: number;
}> {
  const db = await getDb();
  const size = clampLimit(perPage, { default: 25, max: 100 });
  const countRow = await db.prepare(
    "SELECT COUNT(*) AS n FROM community_events WHERE community_id = ?",
  ).bind(COMMUNITY_ID).first<{ n: number }>();
  const meta = pageMeta(countRow?.n ?? 0, page, size);
  const rows = await db.prepare(
    `${SELECT} WHERE e.community_id = ?
      ORDER BY (e.ends_at >= ?) DESC,
               CASE WHEN e.ends_at >= ? THEN e.starts_at END ASC,
               CASE WHEN e.ends_at < ? THEN e.starts_at END DESC,
               e.id ASC
      LIMIT ? OFFSET ?`,
  ).bind("", COMMUNITY_ID,
    new Date().toISOString(), new Date().toISOString(), new Date().toISOString(),
    meta.perPage, meta.offset).all<EventRow>();
  return { events: rows.results ?? [], total: meta.total,
    page: meta.page, pages: meta.pages };
}

export async function getEventAdmin(id: string): Promise<EventRow | null> {
  const db = await getDb();
  return db.prepare(`${SELECT} WHERE e.community_id = ? AND e.id = ?`)
    .bind("", COMMUNITY_ID, id).first<EventRow>();
}

/** Published events in a bounded window (default: last 7d .. +180d,
 *  max 100) so the calendar never loads/renders an unbounded set. */
export async function listEvents(
  userId: string | null,
  window?: { from?: string; to?: string; limit?: number; offset?: number },
): Promise<EventRow[]> {
  const db = await getDb();
  const since = window?.from ?? new Date(Date.now() - 7 * 86400000).toISOString();
  const until = window?.to ?? new Date(Date.now() + 180 * 86400000).toISOString();
  const limit = clampLimit(window?.limit ?? 100, { default: 100, max: 200 });
  const rows = await db.prepare(
    `${SELECT} WHERE e.community_id = ? AND e.status = 'published' AND e.ends_at >= ? AND e.starts_at <= ?
     ORDER BY e.starts_at ASC, e.id ASC LIMIT ? OFFSET ?`,
  ).bind(userId ?? "", COMMUNITY_ID, since, until, limit,
      Math.max(0, Math.floor(window?.offset ?? 0))).all<EventRow>();
  return rows.results ?? [];
}

/** Every published event overlapping [from, to], no silent cap
 *  (pagination phase 2): the calendar grid window is bounded by
 *  the displayed month, so the honest answer is all of them plus
 *  the exact total — never "first 200, rest invisible". Stable
 *  (starts_at, id) order. */
export async function listEventsRange(
  userId: string | null,
  range: { from: string; to: string },
): Promise<{ events: EventRow[]; total: number }> {
  const db = await getDb();
  const where = `e.community_id = ? AND e.status = 'published'
    AND e.ends_at >= ? AND e.starts_at <= ?`;
  const [rows, countRow] = await Promise.all([
    db.prepare(
      `${SELECT} WHERE ${where} ORDER BY e.starts_at ASC, e.id ASC`,
    ).bind(userId ?? "", COMMUNITY_ID, range.from, range.to).all<EventRow>(),
    db.prepare(
      `SELECT COUNT(*) AS n FROM community_events e WHERE ${where}`,
    ).bind(COMMUNITY_ID, range.from, range.to).first<{ n: number }>(),
  ]);
  const events = rows.results ?? [];
  return { events, total: countRow?.n ?? events.length };
}

/** Viewer serialization door: locked events carry no description,
 *  location, or join link (redaction rule owned by rules.ts). */
export function eventForViewer(e: EventRow, allowed: boolean): EventRow {
  return redactLockedEvent(e as unknown as Record<string, unknown>,
    allowed) as unknown as EventRow;
}

export async function nextEvent(userId: string | null): Promise<EventRow | null> {
  const db = await getDb();
  return db.prepare(
    `${SELECT} WHERE e.community_id = ? AND e.status = 'published' AND e.ends_at >= ?
     ORDER BY e.starts_at ASC, e.id ASC LIMIT 1`,
  ).bind(userId ?? "", COMMUNITY_ID, new Date().toISOString()).first<EventRow>();
}

function checked(input: EventInput) {
  if (!input.title || !input.starts_at || !input.ends_at) throw new Error("Title, start and end are required");
  if (!validEventTimes(input.starts_at, input.ends_at)) throw new Error("End must be after start");
  if (input.join_url && !isSafeUrl(input.join_url, { httpsOnly: true })) throw new Error("Join link must start with https://");
  if (input.cover_url && !isSafeUrl(input.cover_url)) throw new Error("Cover must be an http(s) or site-relative URL");
  return {
    title: input.title,
    // ED-36: client PT validated as admin; plain is its projection.
    ...(() => { const rich = normalizeRichBody(input.description ?? "", input.description_pt, "admin");
      return { description: rich.body, description_pt: rich.body_pt }; })(),
    starts_at: new Date(input.starts_at).toISOString(),
    ends_at: new Date(input.ends_at).toISOString(),
    timezone: input.timezone ?? "Asia/Makassar",
    location: input.location ?? "",
    join_url: input.join_url ?? "",
    cover_url: input.cover_url ?? "",
    gate_tier: input.gate_tier ?? "member",
    gate_level: input.gate_level ?? 0,
    // Participant quota: null/0 = unlimited seats.
    capacity: input.capacity && input.capacity > 0 ? Math.floor(input.capacity) : null,
    status: input.status ?? "draft",
  };
}

export async function createEvent(input: EventInput): Promise<{ id: string }> {
  const v = checked(input);
  const db = await getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO community_events (id, community_id, title, description, description_pt, starts_at, ends_at,
       timezone, location, join_url, cover_url, gate_tier, gate_level, capacity, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, COMMUNITY_ID, v.title, v.description, v.description_pt, v.starts_at, v.ends_at, v.timezone,
    v.location, v.join_url, v.cover_url, v.gate_tier, v.gate_level, v.capacity, v.status, now, now).run();
  return { id };
}

interface EventSnapshot {
  title: string; starts_at: string; ends_at: string; timezone: string;
  location: string; join_url: string; status: string;
}
async function eventSnapshot(id: string): Promise<EventSnapshot | null> {
  const db = await getDb();
  return db.prepare(
    `SELECT title, starts_at, ends_at, timezone, location, join_url, status
      FROM community_events WHERE id = ? AND community_id = ?`,
  ).bind(id, COMMUNITY_ID).first<EventSnapshot>();
}
async function goingRecipients(id: string) {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT m.user_id, m.email FROM community_rsvps r
      JOIN community_memberships m ON m.user_id = r.user_id
        AND m.community_id = r.community_id
        AND m.status = 'active' AND m.email <> ''
      WHERE r.community_id = ? AND r.event_id = ? AND r.status = 'going'`,
  ).bind(COMMUNITY_ID, id).all<{ user_id: string; email: string }>();
  return rows.results ?? [];
}
/** Cancelled/changed published event: bell + transactional email to
 *  every RSVP-going member (matrix). Dedupe carries the new start
 *  so a second real change notifies again, a replay does not. */
async function notifyEventChange(
  id: string, before: EventSnapshot, after: EventSnapshot | null,
): Promise<void> {
  if (before.status !== "published") return;
  const cancelled = !after || after.status !== "published";
  const changed = !!after && (after.starts_at !== before.starts_at
    || after.ends_at !== before.ends_at
    || after.location !== before.location
    || after.join_url !== before.join_url);
  if (!cancelled && !changed) return;
  const recipients = await goingRecipients(id);
  if (!recipients.length) return;
  const fmt = (iso: string, tz: string) => new Date(iso).toLocaleString("en-GB",
    { timeZone: validTimeZone(tz), dateStyle: "medium", timeStyle: "short" });
  const tz = validTimeZone(after?.timezone || before.timezone);
  const oldWhen = `${fmt(before.starts_at, before.timezone)} to ${fmt(before.ends_at, before.timezone)} (${validTimeZone(before.timezone)})`;
  const newWhen = after
    ? `${fmt(after.starts_at, after.timezone)} to ${fmt(after.ends_at, after.timezone)} (${tz})`
    : "";
  const title = after?.title ?? before.title;
  // Join link is a labelled hyperlink (email links), never a raw
  // URL in the body; the text version carries it labelled.
  await notifyEvent({
    kind: "event", actorId: "system", recipients, lane: "mandatory",
    text: cancelled
      ? `${title} was cancelled (was ${oldWhen})`
      : `${title} changed: was ${oldWhen}, now ${newWhen}`,
    href: `${COMMUNITY_PATH}/calendar`,
    email: cancelled
      ? { subject: `Cancelled: ${title}`,
          body: `The event "${title}" was cancelled. It was scheduled for ${oldWhen}${before.location ? ` at ${before.location}` : ""}. You no longer need to attend.`,
          ctaLabel: "Open calendar", ctaPath: `${COMMUNITY_PATH}/calendar` }
      : { subject: `Changed: ${title}`,
          body: `"${title}" moved from ${oldWhen} to ${newWhen}.${after!.location ? ` Location: ${after!.location}.` : ""}`,
          links: after!.join_url
            ? [{ label: "Join the event", url: after!.join_url }] : undefined,
          ctaLabel: "Open calendar", ctaPath: `${COMMUNITY_PATH}/calendar` },
    emailKind: cancelled ? "event_cancelled" : "event_changed",
    dedupeKey: cancelled
      ? `event-cancelled:${id}:${before.starts_at}`
      : `event-changed:${id}:${after!.starts_at}:${after!.location}:${after!.join_url}`,
  }).catch(() => { /* bell/email never break the manage action */ });
}

export async function updateEvent(id: string, input: EventInput): Promise<{ id: string }> {
  const v = checked(input);
  const before = await eventSnapshot(id);
  const db = await getDb();
  // Gate satu pintu instant (Access/editor): gate absen = gate
  // tersimpan dipertahankan, save konten tidak menimpanya ke member.
  const gateSent = input.gate_tier !== undefined || input.gate_level !== undefined;
  await db.prepare(
    `UPDATE community_events SET title = ?, description = ?, description_pt = ?, starts_at = ?, ends_at = ?,
       timezone = ?, location = ?, join_url = ?, cover_url = ?,
       gate_tier = CASE WHEN ? THEN ? ELSE gate_tier END,
       gate_level = CASE WHEN ? THEN ? ELSE gate_level END,
       capacity = ?, status = ?, updated_at = ?
     WHERE id = ? AND community_id = ?`,
  ).bind(v.title, v.description, v.description_pt, v.starts_at, v.ends_at, v.timezone, v.location,
    v.join_url, v.cover_url, gateSent ? 1 : 0, v.gate_tier, gateSent ? 1 : 0, v.gate_level,
    v.capacity, v.status, new Date().toISOString(), id, COMMUNITY_ID).run();
  if (before) await notifyEventChange(id, before, {
    title: v.title, starts_at: v.starts_at, ends_at: v.ends_at,
    timezone: v.timezone, location: v.location, join_url: v.join_url,
    status: v.status,
  });
  return { id };
}

export async function deleteEvent(id: string): Promise<{ id: string; deleted: true }> {
  const before = await eventSnapshot(id);
  const recipients = before?.status === "published" ? await goingRecipients(id) : [];
  const db = await getDb();
  await db.prepare("DELETE FROM community_rsvps WHERE event_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_events WHERE id = ? AND community_id = ?")
    .bind(id, COMMUNITY_ID).run();
  // RSVPs are gone; notify the captured going list directly.
  if (before && recipients.length) {
    const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB",
      { timeZone: validTimeZone(before.timezone), dateStyle: "medium", timeStyle: "short" });
    const was = `${fmt(before.starts_at)} to ${fmt(before.ends_at)} (${validTimeZone(before.timezone)})`;
    await notifyEvent({
      kind: "event", actorId: "system", recipients, lane: "mandatory",
      text: `${before.title} was cancelled (was ${was})`,
      href: `${COMMUNITY_PATH}/calendar`,
      email: { subject: `Cancelled: ${before.title}`,
        body: `The event "${before.title}" was cancelled. It was scheduled for ${was}${before.location ? ` at ${before.location}` : ""}. You no longer need to attend.`,
        ctaLabel: "Open calendar", ctaPath: `${COMMUNITY_PATH}/calendar` },
      emailKind: "event_cancelled",
      dedupeKey: `event-cancelled:${id}:${before.starts_at}`,
    }).catch(() => {});
  }
  return { id, deleted: true };
}

/** RSVP in place. Tier gate enforced server-side (staff bypass, override wins). */
export async function setRsvp(
  userId: string, role: number, eventId: string, status: "going" | "not_going",
): Promise<{ status: string; going_count: number }> {
  await assertActiveMember({ id: userId, role });
  if (status === "going") await assertPlanCanWrite(userId, role);
  const db = await getDb();
  const event = await db.prepare(
    "SELECT gate_tier, gate_level, status, capacity FROM community_events WHERE id = ? AND community_id = ?",
  ).bind(eventId, COMMUNITY_ID).first<{ gate_tier: string | null; gate_level: number; status: string; capacity: number | null }>();
  if (!event || event.status !== "published") throw new Error("Event not found");
  if (!canRoleNumber(role, "gate.view") && status === "going") {
    const ctx = await gateContext(userId);
    const result = resolveEffectiveGate(gateForResource(event),
      { loggedIn: true, activeMember: ctx.activeMember, tier: ctx.tier, level: ctx.level,
        override: ctx.overrides.has(`event:${eventId}`) });
    if (!result.allowed) throw new Error("This event is for a higher tier");
  }
  // Stage 4 participant quota: a full event rejects NEW going RSVPs
  // from non-staff. Already-going members keep their seat (re-RSVP is
  // a no-op), staff can always join to run the session, and switching
  // to not_going is never blocked. Best-effort under concurrency: two
  // simultaneous last-seat RSVPs can both pass (no row lock in D1) —
  // acceptable for a community event, count stays truthful.
  if (status === "going" && !canRoleNumber(role, "gate.view") && event.capacity) {
    const [goingRow, mine] = await Promise.all([
      db.prepare("SELECT COUNT(*) AS n FROM community_rsvps WHERE event_id = ? AND status = 'going'")
        .bind(eventId).first<{ n: number }>(),
      db.prepare("SELECT status FROM community_rsvps WHERE event_id = ? AND user_id = ?")
        .bind(eventId, userId).first<{ status: string }>(),
    ]);
    if (mine?.status !== "going" && eventFull(event.capacity, goingRow?.n ?? 0))
      throw new Error(`This event is full (${event.capacity} participants).`);
  }
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO community_rsvps (community_id, event_id, user_id, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(event_id, user_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
  ).bind(COMMUNITY_ID, eventId, userId, status, now, now).run();
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM community_rsvps WHERE event_id = ? AND status = 'going'",
  ).bind(eventId).first<{ n: number }>();
  return { status, going_count: row?.n ?? 0 };
}
