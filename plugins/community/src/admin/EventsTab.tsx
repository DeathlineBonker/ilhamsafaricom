// Events tab (Slice 6): one-column list, EditorWindow per event.
// Datetimes are entered as local wall time in the chosen timezone and
// stored as UTC ISO; display converts back to that timezone.
import { useEffect, useState } from "react";
import { call } from "./api";
import { WysiwygField } from "./WysiwygField";
import { MediaPicker } from "./MediaPicker";
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import { DropdownMenuItem } from "../../../../src/components/ui/dropdown-menu";
import { Input } from "../../../../src/components/ui/input";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import { confirmDialog } from "../confirm-dialog";
import {
  Badge, Disclosure, EditorWindow, EmptyState, ErrorAlert, Field, OverflowMenu,
  Row, SectionHeader, Skeleton, actionsClass, formGridClass, formatNumber,
  mutedClass, statusVariant, tierVariant,
} from "./window";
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
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ask = confirmDialog;

  const load = (nextPage = page) =>
    call<{ events: EventRow[]; total: number; page: number; pages: number }>(
      "events", { action: "list", page: nextPage })
      .then((d) => { setEvents(d.events); setTotal(d.total); setPage(d.page); setPages(d.pages); })
      .catch((e) => setError(String(e.message ?? e)));
  useEffect(() => { void load(); }, []);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  // URL selection (#events/<id> or #events/new) opens the window.
  useEffect(() => {
    if (!events || !selection) return;
    if (selection === "new") { setDraft((d) => d ?? blank()); return; }
    const found = events.find((e) => e.id === selection);
    if (!found) {
      // Deep link to an event on another page: fetch it by id.
      void call<EventRow | null>("events", { action: "get", id: selection })
        .then((row) => { if (row) setEvents((prev) =>
          prev?.some((e) => e.id === row.id) ? prev : [...(prev ?? []), row]); })
        .catch(() => {});
      return;
    }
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

  // Gate satu pilihan: instant, sama seperti Classroom/Access.
  // Event yang sudah ada: Audience/Level langsung tersimpan lewat
  // pintu resources (Access matrix), tidak menunggu Save draft dan
  // tidak ikut terkirim basi saat Save. Event baru: pilihan awal
  // ikut create, sesudah itu instant.
  const setGate = async (patch: { gate_tier?: string; gate_level?: number }) => {
    if (!draft) return;
    if (!draft.id) { edit(patch); return; }
    const gate_tier = patch.gate_tier ?? draft.gate_tier;
    const gate_level = patch.gate_level ?? draft.gate_level;
    if (gate_tier === "free" && draft.gate_tier !== "free") {
      const ok = await ask({
        title: `Make "${draft.title || "(untitled)"}" free?`,
        body: "Everyone can access it — visitors without an account included, "
          + "no membership or payment needed. You can change the gate back any time.",
        confirmLabel: "Make free", danger: true,
      });
      if (!ok) return;
    }
    setBusy(true); setError("");
    try {
      await call("resources", { action: "set", kind: "event", id: draft.id, gate_tier, gate_level });
      setDraft((d) => d && { ...d, gate_tier, gate_level });
      setEvents((prev) => prev?.map((e) => e.id === draft.id ? { ...e, gate_tier, gate_level } : e) ?? prev);
      notify("Gate saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save gate.");
    } finally { setBusy(false); }
  };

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
        // Update tidak mengirim gate (instant di setGate/Access);
        // create mengirim gate awal pilihan owner.
        ...(draft.id ? {} : { gate_tier: draft.gate_tier, gate_level: draft.gate_level }),
        capacity: draft.capacity > 0 ? draft.capacity : null, status: publish ? "published" : draft.status,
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
    <Card>
      <SectionHeader title="Events" action={
        <Button type="button" size="sm" onClick={() => onSelect("new")}>New event</Button>
      } />
      {error && !draft && <ErrorAlert>{error}</ErrorAlert>}
      {events === null && !error && <Skeleton label="Loading events…" />}
      {events?.length === 0 && <EmptyState>No events yet. Create the first live session.</EmptyState>}
      {events?.map((event) => (
        <Row key={event.id} onClick={() => onSelect(event.id)}
          title={event.title}
          badges={<>
            <Badge variant={tierVariant(tierSlotForGate(event.gate_tier))}>{TIER_LABELS[tierSlotForGate(event.gate_tier)]}</Badge>
            <Badge variant={statusVariant(event.status)}>{event.status}</Badge>
          </>}
          meta={`${fmt(event.starts_at, event.timezone)} (${event.timezone}) · ${formatNumber(event.going_count)} going${event.capacity ? ` / ${formatNumber(event.capacity)} seats${event.going_count >= event.capacity ? " · Full" : ""}` : ""}${event.location ? ` · ${event.location}` : ""}`}
          actions={
            <OverflowMenu>
              <DropdownMenuItem onSelect={() => onSelect(event.id)}>Edit event</DropdownMenuItem>
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void remove(event)}>Delete event</DropdownMenuItem>
            </OverflowMenu>
          } />
      ))}
      {draft && (
        <EditorWindow title={draft.id ? draft.title || "Edit event" : "New event"}
          onClose={() => void close()}
          footer={<>
            <span className={mutedClass}>{dirty ? "Unsaved changes" : "Saved"}</span>
            <span className={actionsClass}>
              <Button type="button" variant="ghost" size="sm" onClick={() => void close()}>Cancel</Button>
              <Button type="button" variant="ghost" size="sm" disabled={busy || !draft.title.trim()} onClick={() => void save()}>
                {draft.status === "published" ? "Save changes" : "Save draft"}
              </Button>
              <Button type="button" size="sm" disabled={busy || !draft.title.trim()} onClick={() => void save(true)}>
                {busy ? "Saving…" : "Publish"}
              </Button>
            </span>
          </>}>
          <div className={formGridClass}>
            <Field label="Title" htmlFor="events-title" wide>
              <Input id="events-title" value={draft.title} maxLength={200} autoFocus
                onChange={(e) => edit({ title: e.target.value })} placeholder="Weekly live session" />
            </Field>
            <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
              <WysiwygField surface="event-description" label="Event description" placeholder="What is this event about? / for commands"
                value={draft.description} valuePt={draft.description_pt}
                onChange={(description, description_pt) => edit({ description, description_pt })} />
            </div>
            <Field label="Starts" htmlFor="events-starts">
              <Input id="events-starts" type="datetime-local" value={draft.starts}
                onChange={(e) => {
                  const dur = Date.parse(draft.ends) - Date.parse(draft.starts);
                  const ends = new Date(Date.parse(e.target.value) + (dur > 0 ? dur : 3600000));
                  edit({ starts: e.target.value,
                    ends: Number.isNaN(ends.getTime()) ? draft.ends : toLocalInput(ends.toISOString(), draft.timezone) });
                }} />
            </Field>
            <Field label="Ends" htmlFor="events-ends">
              <Input id="events-ends" type="datetime-local" value={draft.ends}
                onChange={(e) => edit({ ends: e.target.value })} />
            </Field>
            <div className="min-w-0 sm:col-span-2">
              <Disclosure key={draft.id ?? "new"} title="More options"
                defaultOpen={draft.timezone !== "Asia/Makassar" || draft.gate_tier !== "member"
                  || draft.gate_level > 0 || draft.capacity > 0
                  || !!draft.location.trim() || !!draft.join_url.trim()}>
                <div className={formGridClass}>
                  <Field label="Timezone" htmlFor="events-timezone">
                    <NativeSelect id="events-timezone" value={draft.timezone} onChange={(e) => edit({ timezone: e.target.value })}>
                      {TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
                    </NativeSelect>
                  </Field>
                  <Field label={<>Audience{draft.id ? " (saves immediately)" : ""}{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} htmlFor="events-audience">
                    <NativeSelect id="events-audience" value={draft.gate_tier} disabled={!isOwner || busy} title={!isOwner ? "Owner only" : undefined}
                      onChange={(e) => void setGate({ gate_tier: e.target.value })}>
                      <option value="free">Free (visitor)</option>
                      <option value="member">Members (Standard+)</option>
                      <option value="premium">Premium</option>
                      <option value="vip">VIP</option>
                    </NativeSelect>
                  </Field>
                  <Field label={`Minimum level${draft.id ? " (saves immediately)" : ""}`} htmlFor="events-level">
                    <NativeSelect id="events-level" value={draft.gate_level} disabled={!isOwner || busy} title={!isOwner ? "Owner only" : undefined}
                      onChange={(e) => void setGate({ gate_level: Number(e.target.value) })}>
                      {Array.from({ length: 10 }, (_, i) => (
                        <option key={i} value={i}>{i === 0 ? "Any level" : `Level ${i}+`}</option>
                      ))}
                    </NativeSelect>
                  </Field>
                  <Field label="Participant quota" htmlFor="events-capacity">
                    <Input id="events-capacity" type="number" min={0} max={100000} step={1} inputMode="numeric" value={draft.capacity}
                      onChange={(e) => edit({ capacity: Math.max(0, Math.min(100000, Math.floor(Number(e.target.value) || 0))) })}
                      placeholder="0 = unlimited" />
                  </Field>
                  <Field label="Location" htmlFor="events-location">
                    <Input id="events-location" value={draft.location} maxLength={300}
                      onChange={(e) => edit({ location: e.target.value })} placeholder="Online / place" />
                  </Field>
                  <Field label="Join link" htmlFor="events-join-url">
                    <Input id="events-join-url" value={draft.join_url} maxLength={500} inputMode="url"
                      onChange={(e) => edit({ join_url: e.target.value })} placeholder="https://…" />
                  </Field>
                </div>
              </Disclosure>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <MediaPicker label="Cover image" value={draft.cover_url}
                onChange={(url) => edit({ cover_url: url })} />
            </div>
          </div>
          {error && <ErrorAlert>{error}</ErrorAlert>}
        </EditorWindow>
      )}
    </Card>
  );
}
