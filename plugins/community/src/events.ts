// Calendar (Slice 6): events + RSVPs. One file, one job; SQL only here.
// TODO(reminder): Mailketing reminder before start needs a cron/scheduled
// hook that does not exist yet — RSVP data is stored so it can send later.
import { COMMUNITY_ID } from "./constants";
import { normalizeRichBody } from "./portable";
import { gateForResource, isSafeUrl, requiredTierForGate, resolveGate, validEventTimes, type EventInput, type EventRow } from "./rules";
import { assertActiveMember, getDb } from "./store";
import { assertPlanCanWrite, gateContext } from "./tiers";
import { eventFull } from "./tier-experience";

const SELECT = `SELECT e.id, e.title, e.description, e.description_pt, e.starts_at, e.ends_at,
  e.timezone, e.location, e.join_url, e.cover_url, e.required_tier, e.gate_tier, e.gate_level, e.status, e.capacity,
  (SELECT COUNT(*) FROM community_rsvps r WHERE r.event_id = e.id AND r.status = 'going') AS going_count,
  (SELECT r.status FROM community_rsvps r WHERE r.event_id = e.id AND r.user_id = ?) AS my_rsvp
  FROM community_events e`;

export async function listEventsAdmin(): Promise<EventRow[]> {
  const db = await getDb();
  const rows = await db.prepare(`${SELECT} WHERE e.community_id = ? ORDER BY e.starts_at ASC LIMIT 200`)
    .bind("", COMMUNITY_ID).all<EventRow>();
  return rows.results ?? [];
}

/** Published events in a bounded window (default: last 7d .. +180d,
 *  max 100) so the calendar never loads/renders an unbounded set. */
export async function listEvents(
  userId: string | null,
  window?: { from?: string; to?: string; limit?: number },
): Promise<EventRow[]> {
  const db = await getDb();
  const since = window?.from ?? new Date(Date.now() - 7 * 86400000).toISOString();
  const until = window?.to ?? new Date(Date.now() + 180 * 86400000).toISOString();
  const limit = Math.min(200, Math.max(1, window?.limit ?? 100));
  const rows = await db.prepare(
    `${SELECT} WHERE e.community_id = ? AND e.status = 'published' AND e.ends_at >= ? AND e.starts_at <= ?
     ORDER BY e.starts_at ASC LIMIT ?`,
  ).bind(userId ?? "", COMMUNITY_ID, since, until, limit).all<EventRow>();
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
    required_tier: input.gate_tier ? requiredTierForGate(input.gate_tier)
      : input.required_tier ?? "standard",
    gate_tier: input.gate_tier
      ?? (input.required_tier && input.required_tier !== "standard" ? input.required_tier : "member"),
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
       timezone, location, join_url, cover_url, required_tier, gate_tier, gate_level, capacity, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, COMMUNITY_ID, v.title, v.description, v.description_pt, v.starts_at, v.ends_at, v.timezone,
    v.location, v.join_url, v.cover_url, v.required_tier, v.gate_tier, v.gate_level, v.capacity, v.status, now, now).run();
  return { id };
}

export async function updateEvent(id: string, input: EventInput): Promise<{ id: string }> {
  const v = checked(input);
  const db = await getDb();
  await db.prepare(
    `UPDATE community_events SET title = ?, description = ?, description_pt = ?, starts_at = ?, ends_at = ?,
       timezone = ?, location = ?, join_url = ?, cover_url = ?, required_tier = ?,
       gate_tier = ?, gate_level = ?, capacity = ?, status = ?, updated_at = ?
     WHERE id = ? AND community_id = ?`,
  ).bind(v.title, v.description, v.description_pt, v.starts_at, v.ends_at, v.timezone, v.location,
    v.join_url, v.cover_url, v.required_tier, v.gate_tier, v.gate_level, v.capacity, v.status, new Date().toISOString(), id, COMMUNITY_ID).run();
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
  if (status === "going") await assertPlanCanWrite(userId, role);
  const db = await getDb();
  const event = await db.prepare(
    "SELECT required_tier, gate_tier, gate_level, status, capacity FROM community_events WHERE id = ? AND community_id = ?",
  ).bind(eventId, COMMUNITY_ID).first<{ required_tier: string; gate_tier: string | null; gate_level: number; status: string; capacity: number | null }>();
  if (!event || event.status !== "published") throw new Error("Event not found");
  if (role < 20 && status === "going") {
    const ctx = await gateContext(userId);
    const gate = gateForResource(event);
    const result = resolveGate(
      [{ gate_tier: gate.tier, gate_level: gate.level, gate_mode: "custom" }],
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
  if (status === "going" && role < 20 && event.capacity) {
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
