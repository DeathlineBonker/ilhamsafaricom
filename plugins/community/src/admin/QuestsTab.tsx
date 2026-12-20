// Quests tab (Slice 7): quest list + EditorWindow, mentor review queue.
import { useEffect, useState } from "react";
import { call } from "./api";
import { WysiwygField } from "./WysiwygField";
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import { DropdownMenuItem } from "../../../../src/components/ui/dropdown-menu";
import { Input } from "../../../../src/components/ui/input";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import { confirmDialog } from "../confirm-dialog";
import {
  Badge, SidePanel, EditorWindow, EmptyState, ErrorAlert, Field, OverflowMenu,
  Row, SectionHeader, Skeleton, actionsClass, formGridClass, formatNumber,
  mutedClass, statusVariant, tierVariant,
} from "./window";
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

export function QuestsTab({ notify, onDirtyChange, selection, onSelect, isOwner = false, canManageQuests = true }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  selection: string;
  onSelect: (selection: string) => void;
  isOwner?: boolean;
  canManageQuests?: boolean;
}) {
  const [quests, setQuests] = useState<QuestRow[] | null>(null);
  const [queue, setQueue] = useState<SubmissionRow[]>([]);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [queuePage, setQueuePage] = useState(1);
  const [queuePages, setQueuePages] = useState(1);
  const [queueTotal, setQueueTotal] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reviewingId, setReviewingId] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ask = confirmDialog;

  const load = (nextPage = page, nextQueuePage = queuePage) =>
    call<{ quests: QuestRow[]; submissions: SubmissionRow[];
      total: number; page: number; pages: number;
      queueTotal: number; queuePage: number; queuePages: number }>(
      "quests", { action: "list", page: nextPage, queue_page: nextQueuePage })
      .then((d) => {
        setQuests(d.quests); setQueue(d.submissions);
        setTotal(d.total); setPage(d.page); setPages(d.pages);
        setQueueTotal(d.queueTotal); setQueuePage(d.queuePage); setQueuePages(d.queuePages);
      })
      .catch((e) => setError(String(e.message ?? e)));
  useEffect(() => { void load(); }, []);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!quests || !selection) return;
    if (selection === "new") { setDraft((d) => d ?? blank()); return; }
    const found = quests.find((q) => q.id === selection);
    if (!found) {
      void call<QuestRow | null>("quests", { action: "get", id: selection })
        .then((row) => { if (row) setQuests((prev) =>
          prev?.some((q) => q.id === row.id) ? prev : [...(prev ?? []), row]); })
        .catch(() => {});
      return;
    }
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
    <Card className="mt-5 p-5">
      <SectionHeader title="Quests" action={canManageQuests
        ? <Button type="button" size="sm" onClick={() => onSelect("new")}>New quest</Button>
        : undefined} />
      {error && !draft && !reviewingId && <ErrorAlert>{error}</ErrorAlert>}
      {quests === null && !error && <Skeleton label="Loading quests…" />}
      {quests?.length === 0 && <EmptyState>No quests yet. Create the first challenge.</EmptyState>}
      {quests?.map((quest) => (
        <Row key={quest.id} onClick={() => onSelect(quest.id)}
          title={quest.title}
          badges={<>
            <Badge variant={tierVariant(tierSlotForGate(quest.gate_tier))}>{TIER_LABELS[tierSlotForGate(quest.gate_tier)]}</Badge>
            <Badge variant={statusVariant(quest.status)}>{quest.status}</Badge>
            <Badge>+{quest.points} pts</Badge>
          </>}
          meta={`${formatNumber(quest.submission_count)} submissions · ${formatNumber(quest.approved_count)} approved`}
          actions={
            <OverflowMenu>
              <DropdownMenuItem onSelect={() => onSelect(quest.id)}>Edit quest</DropdownMenuItem>
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void remove(quest)}>Delete quest</DropdownMenuItem>
            </OverflowMenu>
          } />
      ))}

      {quests !== null && total > 0 && (
        <nav aria-label="Quests pages" className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className={mutedClass} role="status">
            Page {page} of {pages} · {formatNumber(total)} {total === 1 ? "quest" : "quests"}
          </p>
          <span className={actionsClass}>
            <Button type="button" variant="outline" size="sm" disabled={page <= 1}
              onClick={() => void load(page - 1, queuePage)}>Previous</Button>
            <Button type="button" variant="outline" size="sm" disabled={page >= pages}
              onClick={() => void load(page + 1, queuePage)}>Next</Button>
          </span>
        </nav>
      )}

      <SectionHeader title={`Review queue (${formatNumber(queueTotal)})`} />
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
            <Button type="button" variant="ghost" size="sm"
              onClick={(e) => { e.stopPropagation(); setReviewingId(sub.id); }}>
              Review
            </Button>
          } />
      ))}

      {queueTotal > 0 && (
        <nav aria-label="Review queue pages" className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className={mutedClass} role="status">
            Page {queuePage} of {queuePages} · {formatNumber(queueTotal)} waiting
          </p>
          <span className={actionsClass}>
            <Button type="button" variant="outline" size="sm" disabled={queuePage <= 1}
              onClick={() => void load(page, queuePage - 1)}>Previous</Button>
            <Button type="button" variant="outline" size="sm" disabled={queuePage >= queuePages}
              onClick={() => void load(page, queuePage + 1)}>Next</Button>
          </span>
        </nav>
      )}

      {(() => {
        const sub = queue.find((q) => q.id === reviewingId);
        if (!sub) return null;
        return (
          <SidePanel key={sub.id} title={sub.quest_title}
            onClose={() => setReviewingId("")}
            footer={<>
              <Button type="button" variant="ghost" size="sm" disabled={busy}
                onClick={() => void review(sub, "rejected")}>Send back</Button>
              <Button type="button" size="sm" disabled={busy} onClick={() => void review(sub, "approved")}>
                Approve +{sub.quest_points}
              </Button>
            </>}>
            <p>
              <strong>{sub.display_name || "Member"}</strong>{" "}
              <Badge>+{sub.quest_points} pts</Badge>
            </p>
            {sub.body && <div className="rich-body my-3 leading-relaxed" dangerouslySetInnerHTML={{ __html: renderBodyHtml(sub.body, sub.body_pt, { mentionNames: (sub as { mention_names?: Record<string, string | null> }).mention_names }) }} />}
            {sub.link_url && (
              <p><a href={sub.link_url} target="_blank" rel="noreferrer">{sub.link_url} ↗</a></p>
            )}
            {!sub.body && !sub.link_url && <EmptyState>No submission content.</EmptyState>}
            <Field label="Note to member (optional)" htmlFor="quests-review-note">
              <Input id="quests-review-note" placeholder="Optional note" maxLength={500}
                value={notes[sub.id] ?? ""}
                onChange={(e) => setNotes((n) => ({ ...n, [sub.id]: e.target.value }))} />
            </Field>
            {error && <ErrorAlert>{error}</ErrorAlert>}
          </SidePanel>
        );
      })()}

      {draft && (
        <EditorWindow title={draft.id ? draft.title || "Edit quest" : "New quest"}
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
            <Field label="Title" htmlFor="quests-title" wide>
              <Input id="quests-title" value={draft.title} maxLength={200} autoFocus
                onChange={(e) => edit({ title: e.target.value })}
                placeholder="Ship your first system" />
            </Field>
            <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
              <WysiwygField surface="quest-description" label="Quest description" placeholder="What must they make? / for commands"
                value={draft.description} valuePt={draft.description_pt}
                onChange={(description, description_pt) => edit({ description, description_pt })} />
            </div>
            <Field label="Points on approval" htmlFor="quests-points">
              <Input id="quests-points" type="number" min={1} max={1000} value={draft.points}
                onChange={(e) => edit({ points: Math.max(1, Number(e.target.value) || 1) })} />
            </Field>
            <Field label={<>Audience{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} htmlFor="quests-audience">
              <NativeSelect id="quests-audience" value={draft.gate_tier} disabled={!isOwner} title={!isOwner ? "Owner only" : undefined}
                onChange={(e) => edit({ gate_tier: e.target.value })}>
                <option value="free">Free (visitor)</option>
                <option value="member">Members (Standard+)</option>
                <option value="premium">Premium</option>
                <option value="vip">VIP</option>
              </NativeSelect>
            </Field>
            <Field label="Minimum level" htmlFor="quests-level">
              <NativeSelect id="quests-level" value={draft.gate_level} disabled={!isOwner} title={!isOwner ? "Owner only" : undefined}
                onChange={(e) => edit({ gate_level: Number(e.target.value) })}>
                {Array.from({ length: 10 }, (_, i) => (
                  <option key={i} value={i}>{i === 0 ? "Any level" : `Level ${i}+`}</option>
                ))}
              </NativeSelect>
            </Field>
          </div>
          {error && <ErrorAlert>{error}</ErrorAlert>}
        </EditorWindow>
      )}
    </Card>
  );
}
