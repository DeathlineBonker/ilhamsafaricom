// Calendar (Slice 6): events + RSVPs. One file, one job; SQL only here.
// TODO(reminder): Mailketing reminder before start needs a cron/scheduled
// hook that does not exist yet — RSVP data is stored so it can send later.
import { COMMUNITY_ID } from "./constants";
import { canAccess, validEventTimes, type EventInput, type EventRow } from "./rules";
import { assertActiveMember, getDb } from "./store";
import { memberTier, overrideIds } from "./tiers";

const SELECT = `SELECT e.id, e.title, e.description, e.starts_at, e.ends_at,
  e.timezone, e.location, e.join_url, e.cover_url, e.required_tier, e.status,
  (SELECT COUNT(*) FROM community_rsvps r WHERE r.event_id = e.id AND r.status = 'going') AS going_count,
  (SELECT r.status FROM community_rsvps r WHERE r.event_id = e.id AND r.user_id = ?) AS my_rsvp
  FROM community_events e`;

export async function listEventsAdmin(): Promise<EventRow[]> {
  const db = await getDb();
  const rows = await db.prepare(`${SELECT} WHERE e.community_id = ? ORDER BY e.starts_at ASC LIMIT 200`)
    .bind("", COMMUNITY_ID).all<EventRow>();
  return rows.results ?? [];
}

/** Published events from 7 days ago onward (month grid + upcoming list). */
export async function listEvents(userId: string | null): Promise<EventRow[]> {
  const db = await getDb();
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const rows = await db.prepare(
    `${SELECT} WHERE e.community_id = ? AND e.status = 'published' AND e.ends_at >= ?
     ORDER BY e.starts_at ASC LIMIT 200`,
  ).bind(userId ?? "", COMMUNITY_ID, since).all<EventRow>();
  return rows.results ?? [];
}

export async function nextEvent(userId: string | null): Promise<EventRow | null> {
  const db = await getDb();
  return db.prepare(
    `${SELECT} WHERE e.community_id = ? AND e.status = 'published' AND e.ends_at >= ?
     ORDER BY e.starts_at ASC LIMIT 1`,
  ).bind(userId ?? "", COMMUNITY_ID, new Date().toISOString()).first<EventRow>();
}

function checked(input: EventInput) {
  if (!input.title || !input.starts_at || !input.ends_at) throw new Error("Title, start and end are required");
  if (!validEventTimes(input.starts_at, input.ends_at)) throw new Error("End must be after start");
  if (input.join_url && !/^https:\/\//.test(input.join_url)) throw new Error("Join link must start with https://");
  if (input.cover_url && !/^(https:\/\/|\/)/.test(input.cover_url)) throw new Error("Cover must be a URL");
  return {
    title: input.title,
    description: input.description ?? "",
    starts_at: new Date(input.starts_at).toISOString(),
    ends_at: new Date(input.ends_at).toISOString(),
    timezone: input.timezone ?? "Asia/Singapore",
    location: input.location ?? "",
    join_url: input.join_url ?? "",
    cover_url: input.cover_url ?? "",
    required_tier: input.required_tier ?? "standard",
    status: input.status ?? "draft",
  };
}

export async function createEvent(input: EventInput): Promise<{ id: string }> {
  const v = checked(input);
  const db = await getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO community_events (id, community_id, title, description, starts_at, ends_at,
       timezone, location, join_url, cover_url, required_tier, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, COMMUNITY_ID, v.title, v.description, v.starts_at, v.ends_at, v.timezone,
    v.location, v.join_url, v.cover_url, v.required_tier, v.status, now, now).run();
  return { id };
}

export async function updateEvent(id: string, input: EventInput): Promise<{ id: string }> {
  const v = checked(input);
  const db = await getDb();
  await db.prepare(
    `UPDATE community_events SET title = ?, description = ?, starts_at = ?, ends_at = ?,
       timezone = ?, location = ?, join_url = ?, cover_url = ?, required_tier = ?, status = ?, updated_at = ?
     WHERE id = ? AND community_id = ?`,
  ).bind(v.title, v.description, v.starts_at, v.ends_at, v.timezone, v.location,
    v.join_url, v.cover_url, v.required_tier, v.status, new Date().toISOString(), id, COMMUNITY_ID).run();
  return { id };
}

export async function deleteEvent(id: string): Promise<{ id: string; deleted: true }> {
  const db = await getDb();
  await db.prepare("DELETE FROM community_rsvps WHERE event_id = ?").bind(id).run();
  await db.prepare("DELETE FROM community_events WHERE id = ? AND community_id = ?")
    .bind(id, COMMUNITY_ID).run();
  return { id, deleted: true };
}

/** RSVP in place. Tier gate enforced server-side (staff bypass, override wins). */
export async function setRsvp(
  userId: string, role: number, eventId: string, status: "going" | "not_going",
): Promise<{ status: string; going_count: number }> {
  await assertActiveMember({ id: userId, role });
  const db = await getDb();
  const event = await db.prepare(
    "SELECT required_tier, status FROM community_events WHERE id = ? AND community_id = ?",
  ).bind(eventId, COMMUNITY_ID).first<{ required_tier: string; status: string }>();
  if (!event || event.status !== "published") throw new Error("Event not found");
  if (role < 20) {
    const [tier, overrides] = await Promise.all([memberTier(userId), overrideIds(userId, "event")]);
    if (!canAccess(tier, event.required_tier, overrides.has(eventId)))
      throw new Error("This event is for a higher tier");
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
