// Gate Stage 5: search & select a community resource to mention in a lesson.
import { useEffect, useRef, useState } from "react";
import { call } from "./api";
import type { MentionAttrs } from "../mention";
import { pushEscape } from "../escape-stack";

interface Hit { kind: string; id: string; title: string; href: string; gate: string }

export function ResourcePicker({ onPick, onClose }: {
  onPick: (m: MentionAttrs) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Kontrak G: Escape via the one stack (topmost layer only).
  useEffect(() => pushEscape(() => onClose()), [onClose]);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setBusy(true);
      call<Hit[]>("classroom", { action: "resource-search", search: q })
        .then(setHits).catch(() => setHits([])).finally(() => setBusy(false));
    }, 200);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [q]);

  return (
    <div className="cm-toolbar" style={{ flexDirection: "column", alignItems: "stretch", gap: 6, padding: 10 }}>
      <div style={{ display: "flex", gap: 8 }}>
        <input autoFocus value={q} placeholder="Search course, lesson, post, event, quest…"
          style={{ flex: 1, minHeight: 44 }} aria-label="Search resources to mention"
          onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="cm-tool" onMouseDown={(e) => { e.preventDefault(); onClose(); }}>Close</button>
      </div>
      {busy && <p className="cm-muted" style={{ margin: 0 }}>Searching…</p>}
      {!busy && hits.length === 0 && <p className="cm-muted" style={{ margin: 0 }}>No resources found.</p>}
      {hits.map((h) => (
        <button key={`${h.kind}:${h.id}`} type="button" className="cm-tool"
          style={{ textAlign: "left", minHeight: 44, display: "flex", justifyContent: "space-between", gap: 10 }}
          onMouseDown={(e) => {
            e.preventDefault();
            onPick({ kind: h.kind as MentionAttrs["kind"], id: h.id, title: h.title, href: h.href });
          }}>
          <span>{h.title}</span>
          <small className="cm-muted">{h.kind} · {h.gate}</small>
        </button>
      ))}
    </div>
  );
}
