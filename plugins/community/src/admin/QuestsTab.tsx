// Quests tab (Slice 7): quest list + EditorWindow, mentor review queue.
import { useEffect, useState } from "react";
import { call } from "./api";
import { WysiwygField } from "./WysiwygField";
import { Badge, EditorWindow, EmptyState, OverflowMenu, Row, SectionHeader, SidePanel, statusVariant, tierVariant, useConfirm, Skeleton } from "./ui";
import { TIER_LABELS, tierSlotForGate, type QuestRow, type SubmissionRow } from "../rules";
import { renderBodyHtml } from "../portable";

interface Draft {
  id?: string; title: string; description: string; description_pt?: string; points: number;
  gate_tier: string; gate_level: number; status: "draft" | "published";
}
// Smart defaults (audit v2): reuse last points/tier.
const blank = (): Draft => {
  let last: Partial<Draft> = {};
  try { last = JSON.parse(localStorage.getItem("sdq-last-quest") ?? "{}"); } catch { /* ignore */ }
  return { title: "", description: "", description_pt: "", points: last.points ?? 10,
    gate_tier: "member", gate_level: 0, status: "draft" };
};

export function QuestsTab({ notify, onDirtyChange, selection, onSelect, isOwner = false }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  selection: string;
  onSelect: (selection: string) => void;
  isOwner?: boolean;
}) {
  const [quests, setQuests] = useState<QuestRow[] | null>(null);
  const [queue, setQueue] = useState<SubmissionRow[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reviewingId, setReviewingId] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialog, ask] = useConfirm();

  const load = () => call<{ quests: QuestRow[]; submissions: SubmissionRow[] }>("quests", { action: "list" })
    .then((d) => { setQuests(d.quests); setQueue(d.submissions); })
    .catch((e) => setError(String(e.message ?? e)));
  useEffect(() => { void load(); }, []);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!quests || !selection) return;
    if (selection === "new") { setDraft((d) => d ?? blank()); return; }
    const found = quests.find((q) => q.id === selection);
    if (found) setDraft((d) => d?.id === found.id ? d : {
      id: found.id, title: found.title, description: found.description, description_pt: found.description_pt ?? "",
      points: found.points,
      gate_tier: found.gate_tier ?? "member", gate_level: found.gate_level ?? 0,
      status: found.status === "published" ? "published" : "draft",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quests, selection]);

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
      await call("quests", {
        action: draft.id ? "update" : "create", id: draft.id,
        title: draft.title.trim(), description: draft.description, description_pt: draft.description_pt ?? "",
        points: draft.points,
        gate_tier: draft.gate_tier, gate_level: draft.gate_level,
        status: publish ? "published" : draft.status,
      });
      try { localStorage.setItem("sdq-last-quest", JSON.stringify(
        { points: draft.points })); } catch { /* ignore */ }
      setDirty(false); setDraft(null); onSelect("");
      notify(draft.id ? "Quest saved" : "Quest created");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally { setBusy(false); }
  };

  const remove = async (quest: QuestRow) => {
    if (!(await ask({
      title: `Delete “${quest.title}”?`,
      body: "The quest and its submissions are deleted. Points already earned stay.",
      confirmLabel: "Delete quest", danger: true,
    }))) return;
    await call("quests", { action: "delete", id: quest.id });
    notify("Quest deleted");
    await load();
  };

  const review = async (sub: SubmissionRow, decision: "approved" | "rejected") => {
    if (busy) return;
    setBusy(true);
    try {
      await call("quests", {
        action: "review", submission_id: sub.id, decision,
        review_note: notes[sub.id] ?? "",
      });
      notify(decision === "approved"
        ? `Approved — +${sub.quest_points} points to ${sub.display_name || "member"}`
        : "Sent back for more work");
      setReviewingId("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Review failed");
    } finally { setBusy(false); }
  };

  return (
    <div className="cm-card">
      {dialog}
      <SectionHeader title="Quests" action={
        <button type="button" onClick={() => onSelect("new")}>New quest</button>
      } />
      {error && !draft && <p className="cm-error">{error}</p>}
      {quests === null && <Skeleton label="Loading quests…" />}
      {quests?.length === 0 && <EmptyState>No quests yet. Create the first challenge.</EmptyState>}
      {quests?.map((quest) => (
        <Row key={quest.id} onClick={() => onSelect(quest.id)}
          title={quest.title}
          badges={<>
            <Badge variant={tierVariant(tierSlotForGate(quest.gate_tier))}>{TIER_LABELS[tierSlotForGate(quest.gate_tier)]}</Badge>
            <Badge variant={statusVariant(quest.status)}>{quest.status}</Badge>
            <Badge>+{quest.points} pts</Badge>
          </>}
          meta={`${quest.submission_count} submissions · ${quest.approved_count} approved`}
          actions={
            <OverflowMenu>
              <button type="button" className="cm-ghost" onClick={() => onSelect(quest.id)}>Edit quest</button>
              <button type="button" className="cm-ghost cm-danger" onClick={() => void remove(quest)}>Delete quest</button>
            </OverflowMenu>
          } />
      ))}

      <SectionHeader title={`Review queue (${queue.length})`} />
      {queue.length === 0 && <EmptyState>Nothing waiting for review.</EmptyState>}
      {queue.map((sub) => (
        <Row key={sub.id} onClick={() => setReviewingId(sub.id)}
          title={sub.quest_title}
          badges={<>
            <Badge variant="gold">Waiting review</Badge>
            <Badge>+{sub.quest_points} pts</Badge>
          </>}
          meta={sub.display_name || "Member"}
          actions={
            <button type="button" className="cm-ghost"
              onClick={(e) => { e.stopPropagation(); setReviewingId(sub.id); }}>
              Review
            </button>
          } />
      ))}

      {(() => {
        const sub = queue.find((q) => q.id === reviewingId);
        if (!sub) return null;
        return (
          <SidePanel key={sub.id} title={sub.quest_title}
            onClose={() => setReviewingId("")}
            footer={<>
              <button type="button" className="cm-ghost" disabled={busy}
                onClick={() => void review(sub, "rejected")}>Send back</button>
              <button type="button" disabled={busy} onClick={() => void review(sub, "approved")}>
                Approve +{sub.quest_points}
              </button>
            </>}>
            <p>
              <strong>{sub.display_name || "Member"}</strong>{" "}
              <Badge>+{sub.quest_points} pts</Badge>
            </p>
            {sub.body && <div className="cm-review-body rich-body" dangerouslySetInnerHTML={{ __html: renderBodyHtml(sub.body, sub.body_pt, { mentionNames: (sub as { mention_names?: Record<string, string | null> }).mention_names }) }} />}
            {sub.link_url && (
              <p><a href={sub.link_url} target="_blank" rel="noreferrer">{sub.link_url} ↗</a></p>
            )}
            {!sub.body && !sub.link_url && <EmptyState>No submission content.</EmptyState>}
            <div className="cm-field">
              <label>Note to member (optional)</label>
              <input placeholder="Note to member (optional)" maxLength={500}
                value={notes[sub.id] ?? ""}
                onChange={(e) => setNotes((n) => ({ ...n, [sub.id]: e.target.value }))} />
            </div>
            {error && <p className="cm-error">{error}</p>}
          </SidePanel>
        );
      })()}

      {draft && (
        <EditorWindow title={draft.id ? draft.title || "Edit quest" : "New quest"}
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
                onChange={(e) => edit({ title: e.target.value })}
                placeholder="Ship your first system" />
            </div>
            <div className="cm-field cm-field--wide">
              <label>What must they make? (description)</label>
              <WysiwygField surface="quest-description" label="Quest description" placeholder="What must they make? Type / for commands"
                value={draft.description} valuePt={draft.description_pt}
                onChange={(description, description_pt) => edit({ description, description_pt })} />
            </div>
            <div className="cm-field">
              <label>Points on approval</label>
              <input type="number" min={1} max={1000} value={draft.points}
                onChange={(e) => edit({ points: Math.max(1, Number(e.target.value) || 1) })} />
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
          </div>
          {error && <p className="cm-error">{error}</p>}
        </EditorWindow>
      )}
    </div>
  );
}
