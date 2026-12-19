// Events tab (Slice 6): one-column list, EditorWindow per event.
// Datetimes are entered as local wall time in the chosen timezone and
// stored as UTC ISO; display converts back to that timezone.
import { useEffect, useState } from "react";
import { call } from "./api";
import { WysiwygField } from "./WysiwygField";
import { MediaPicker } from "./MediaPicker";
import { Badge, Disclosure, EditorWindow, EmptyState, OverflowMenu, Row, SectionHeader, statusVariant, tierVariant, useConfirm, Skeleton } from "./ui";
import { TIER_LABELS, tierSlotForGate, type EventRow } from "../rules";

const TIMEZONES = ["Asia/Jakarta", "Asia/Makassar", "Asia/Kuala_Lumpur", "Asia/Makassar", "Asia/Jayapura", "UTC", "Asia/Tokyo", "Europe/London", "America/New_York", "America/Los_Angeles"];

// ISO -> datetime-local value in the event timezone.
function toLocalInput(iso: string, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}
// datetime-local wall time in tz -> UTC ISO (offset via Intl round-trip).
function fromLocalInput(value: string, tz: string): string {
  const guess = new Date(`${value}:00Z`).getTime();
  const shown = new Date(toLocalInput(new Date(guess).toISOString(), tz) + ":00Z").getTime();
  return new Date(guess - (shown - guess)).toISOString();
}
const fmt = (iso: string, tz: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, weekday: "short", day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(iso));

interface Draft {
  id?: string; title: string; description: string; description_pt?: string; starts: string; ends: string;
  timezone: string; location: string; join_url: string; cover_url: string;
  gate_tier: string; gate_level: number; capacity: number; status: "draft" | "published";
}
// Smart defaults (audit v2): reuse last timezone/tier/location/duration.
const lastEvent = (): Partial<Draft> & { durationMin?: number } => {
  try { return JSON.parse(localStorage.getItem("sdq-last-event") ?? "{}"); } catch { return {}; }
};
const blank = (): Draft => {
  const last = lastEvent();
  const tz = last.timezone && TIMEZONES.includes(last.timezone) ? last.timezone : "Asia/Makassar";
  const start = new Date(Date.now() + 86400000);
  start.setMinutes(0, 0, 0);
  const end = new Date(start.getTime() + (last.durationMin ?? 60) * 60000);
  return {
    title: "", description: "", description_pt: "",
    starts: toLocalInput(start.toISOString(), tz),
    ends: toLocalInput(end.toISOString(), tz),
    timezone: tz, location: last.location ?? "", join_url: last.join_url ?? "", cover_url: "",
    gate_tier: "member", gate_level: 0, capacity: 0, status: "draft",
  };
};

export function EventsTab({ notify, onDirtyChange, selection, onSelect, isOwner = false }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  selection: string;
  onSelect: (selection: string) => void;
  isOwner?: boolean;
}) {
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialog, ask] = useConfirm();

  const load = () => call<EventRow[]>("events", { action: "list" }).then(setEvents).catch((e) => setError(String(e.message ?? e)));
  useEffect(() => { void load(); }, []);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  // URL selection (#events/<id> or #events/new) opens the window.
  useEffect(() => {
    if (!events || !selection) return;
    if (selection === "new") { setDraft((d) => d ?? blank()); return; }
    const found = events.find((e) => e.id === selection);
    if (found) setDraft((d) => d?.id === found.id ? d : {
      id: found.id, title: found.title, description: found.description, description_pt: found.description_pt ?? "",
      starts: toLocalInput(found.starts_at, found.timezone),
      ends: toLocalInput(found.ends_at, found.timezone),
      timezone: found.timezone, location: found.location, join_url: found.join_url, cover_url: found.cover_url ?? "",
      gate_tier: found.gate_tier ?? "member", gate_level: found.gate_level ?? 0, capacity: found.capacity ?? 0, status: found.status === "published" ? "published" : "draft",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, selection]);

  const close = async () => {
    if (dirty && !(await ask({
      title: "Discard unsaved changes?", confirmLabel: "Discard changes", danger: true,
    }))) return;
    setDirty(false); setDraft(null); setError(""); onSelect("");
  };
  const edit = (patch: Partial<Draft>) => { setDraft((d) => d && { ...d, ...patch }); setDirty(true); };

  const save = async (publish = false) => {
    if (!draft || busy) return;
    setBusy(true); setError("");
    try {
      const body = {
        action: draft.id ? "update" : "create", id: draft.id,
        title: draft.title.trim(), description: draft.description, description_pt: draft.description_pt ?? "",
        starts_at: fromLocalInput(draft.starts, draft.timezone),
        ends_at: fromLocalInput(draft.ends, draft.timezone),
        timezone: draft.timezone, location: draft.location, join_url: draft.join_url.trim(), cover_url: draft.cover_url.trim(),
        gate_tier: draft.gate_tier, gate_level: draft.gate_level, capacity: draft.capacity > 0 ? draft.capacity : null, status: publish ? "published" : draft.status,
      };
      await call("events", body);
      try { localStorage.setItem("sdq-last-event", JSON.stringify({
        timezone: draft.timezone,
        location: draft.location, join_url: draft.join_url,
        durationMin: Math.max(15, Math.round((Date.parse(draft.ends) - Date.parse(draft.starts)) / 60000) || 60),
      })); } catch { /* ignore */ }
      setDirty(false); setDraft(null); onSelect("");
      notify(draft.id ? "Event saved" : "Event created");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally { setBusy(false); }
  };

  const remove = async (event: EventRow) => {
    if (!(await ask({
      title: `Delete “${event.title}”?`,
      body: "The event and its RSVPs are deleted. This cannot be undone.",
      confirmLabel: "Delete event", danger: true,
    }))) return;
    await call("events", { action: "delete", id: event.id });
    notify("Event deleted");
    await load();
  };

  return (
    <div className="cm-card">
      {dialog}
      <SectionHeader title="Events" action={
        <button type="button" onClick={() => onSelect("new")}>New event</button>
      } />
      {error && !draft && <p className="cm-error">{error}</p>}
      {events === null && <Skeleton label="Loading events…" />}
      {events?.length === 0 && <EmptyState>No events yet. Create the first live session.</EmptyState>}
      {events?.map((event) => (
        <Row key={event.id} onClick={() => onSelect(event.id)}
          title={event.title}
          badges={<>
            <Badge variant={tierVariant(tierSlotForGate(event.gate_tier))}>{TIER_LABELS[tierSlotForGate(event.gate_tier)]}</Badge>
            <Badge variant={statusVariant(event.status)}>{event.status}</Badge>
          </>}
          meta={`${fmt(event.starts_at, event.timezone)} (${event.timezone}) · ${event.going_count} going${event.capacity ? ` / ${event.capacity} seats${event.going_count >= event.capacity ? " · Full" : ""}` : ""}${event.location ? ` · ${event.location}` : ""}`}
          actions={
            <OverflowMenu>
              <button type="button" className="cm-ghost" onClick={() => onSelect(event.id)}>Edit event</button>
              <button type="button" className="cm-ghost cm-danger" onClick={() => void remove(event)}>Delete event</button>
            </OverflowMenu>
          } />
      ))}
      {draft && (
        <EditorWindow title={draft.id ? draft.title || "Edit event" : "New event"}
          onClose={() => void close()}
          footer={<>
            <span className="cm-muted">{dirty ? "Unsaved changes" : "Saved"}</span>
            <span className="cm-actions">
              <button type="button" className="cm-ghost" onClick={() => void close()}>Cancel</button>
              <button type="button" className="cm-ghost" disabled={busy || !draft.title.trim()} onClick={() => void save()}>
                {draft.status === "published" ? "Save changes" : "Save draft"}
              </button>
              <button type="button" disabled={busy || !draft.title.trim()} onClick={() => void save(true)}>
                {busy ? "Saving…" : "Publish"}
              </button>
            </span>
          </>}>
          <div className="cm-form-grid">
            <div className="cm-field cm-field--wide">
              <label>Title</label>
              <input value={draft.title} maxLength={200} autoFocus
                onChange={(e) => edit({ title: e.target.value })} placeholder="Weekly live session" />
            </div>
            <div className="cm-field cm-field--wide">
              <label>Description</label>
              <WysiwygField surface="event-description" label="Event description" placeholder="What is this event about? Type / for commands"
                value={draft.description} valuePt={draft.description_pt}
                onChange={(description, description_pt) => edit({ description, description_pt })} />
            </div>
            <div className="cm-field">
              <label>Starts</label>
              <input type="datetime-local" value={draft.starts}
                onChange={(e) => {
                  const dur = Date.parse(draft.ends) - Date.parse(draft.starts);
                  const ends = new Date(Date.parse(e.target.value) + (dur > 0 ? dur : 3600000));
                  edit({ starts: e.target.value,
                    ends: Number.isNaN(ends.getTime()) ? draft.ends : toLocalInput(ends.toISOString(), draft.timezone) });
                }} />
            </div>
            <div className="cm-field">
              <label>Ends</label>
              <input type="datetime-local" value={draft.ends}
                onChange={(e) => edit({ ends: e.target.value })} />
            </div>
            <div className="cm-field cm-field--wide">
              <Disclosure key={draft.id ?? "new"} title="More options"
                defaultOpen={draft.timezone !== "Asia/Makassar" || draft.gate_tier !== "member"
                  || draft.gate_level > 0 || draft.capacity > 0
                  || !!draft.location.trim() || !!draft.join_url.trim()}>
                <div className="cm-form-grid">
                  <div className="cm-field">
                    <label>Timezone</label>
                    <select value={draft.timezone} onChange={(e) => edit({ timezone: e.target.value })}>
                      {TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
                    </select>
                  </div>
                  <div className="cm-field">
                    <label>Audience</label>
                    <select value={draft.gate_tier} disabled={!isOwner} title={!isOwner ? "Access gates are owner-only" : undefined}
                      onChange={(e) => edit({ gate_tier: e.target.value })}>
                      <option value="free">Free (visitor)</option>
                      <option value="member">Members (Standard+)</option>
                      <option value="premium">Premium</option>
                      <option value="vip">VIP</option>
                    </select>
                  </div>
                  <div className="cm-field">
                    <label>Minimum level</label>
                    <select value={draft.gate_level} disabled={!isOwner} title={!isOwner ? "Access gates are owner-only" : undefined}
                      onChange={(e) => edit({ gate_level: Number(e.target.value) })}>
                      {Array.from({ length: 10 }, (_, i) => (
                        <option key={i} value={i}>{i === 0 ? "Any level" : `Level ${i}+`}</option>
                      ))}
                    </select>
                  </div>
                  <div className="cm-field">
                    <label>Participant quota (0 = unlimited)</label>
                    <input type="number" min={0} max={100000} step={1} inputMode="numeric" value={draft.capacity}
                      onChange={(e) => edit({ capacity: Math.max(0, Math.min(100000, Math.floor(Number(e.target.value) || 0))) })}
                      placeholder="0 = unlimited seats" />
                  </div>
                  <div className="cm-field">
                    <label>Location</label>
                    <input value={draft.location} maxLength={300}
                      onChange={(e) => edit({ location: e.target.value })} placeholder="Online / place" />
                  </div>
                  <div className="cm-field">
                    <label>Join link</label>
                    <input value={draft.join_url} maxLength={500} inputMode="url"
                      onChange={(e) => edit({ join_url: e.target.value })} placeholder="https://…" />
                  </div>
                </div>
              </Disclosure>
            </div>
            <div className="cm-field cm-field--wide">
              <MediaPicker label="Cover image" value={draft.cover_url}
                onChange={(url) => edit({ cover_url: url })} />
            </div>
          </div>
          {error && <p className="cm-error">{error}</p>}
        </EditorWindow>
      )}
    </div>
  );
}
