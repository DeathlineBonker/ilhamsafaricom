// Gate Stage 5: search & select a community resource to mention in a lesson.
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../../src/components/ui/button";
import { Input } from "../../../../src/components/ui/input";
import { Label } from "../../../../src/components/ui/label";
import { call } from "./api";
import { ErrorAlert, mutedClass } from "./window";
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
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // Kontrak G: Escape via the one stack (topmost layer only). The
  // window guard sees [data-resource-picker] and does not also close.
  useEffect(() => pushEscape(() => onClose()), [onClose]);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setBusy(true);
      call<Hit[]>("classroom", { action: "resource-search", search: q })
        .then((rows) => { setHits(rows); setError(""); })
        .catch((e) => {
          setHits([]);
          setError(e instanceof Error ? e.message : "Resource search failed.");
        })
        .finally(() => setBusy(false));
    }, 200);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [q]);

  // Keyboard: ArrowDown from the search box into the results,
  // ArrowUp/Down between results; Enter/Space pick via onClick.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = [...(rootRef.current?.querySelectorAll<HTMLButtonElement>(
      "[data-resource-hit]") ?? [])];
    if (!items.length) return;
    e.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "ArrowDown"
      ? items[Math.min(items.length - 1, index + 1)]
      : items[Math.max(0, index - 1)];
    next?.focus();
  };

  return (
    <div
      ref={rootRef}
      data-resource-picker
      onKeyDown={onKeyDown}
      className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3"
    >
      <div className="flex items-center gap-2">
        <Label htmlFor="resource-picker-search">Mention resource</Label>
        <Input
          id="resource-picker-search"
          autoFocus value={q}
          placeholder="Search course, lesson, post, event, quest…"
          className="min-h-11 flex-1"
          onChange={(e) => setQ(e.target.value)}
        />
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
      {busy && <p className={mutedClass} role="status">Searching…</p>}
      {!busy && error && <ErrorAlert>{error}</ErrorAlert>}
      {!busy && !error && hits.length === 0 && (
        <p className={mutedClass}>No resources found.</p>
      )}
      {hits.map((h) => (
        <Button
          key={`${h.kind}:${h.id}`}
          type="button" variant="ghost" data-resource-hit
          className="min-h-11 justify-between gap-3 text-left"
          onClick={() => onPick({
            kind: h.kind as MentionAttrs["kind"], id: h.id, title: h.title, href: h.href,
          })}
        >
          <span className="min-w-0 truncate">{h.title}</span>
          <small className="shrink-0 text-muted-foreground">{h.kind} · {h.gate}</small>
        </Button>
      ))}
    </div>
  );
}
