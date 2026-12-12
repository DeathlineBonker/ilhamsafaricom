// Settings tab (Admin Depth C): identity, visibility, cover, join rules,
// moderation default, feed categories.
import { useEffect, useState } from "react";
import { call } from "./api";
import { MediaPicker } from "./MediaPicker";
import type { Category, CommunitySummary } from "../rules";
import { Badge, EmptyState, Row, SectionHeader, useConfirm } from "./ui";

export function SettingsTab({ notify, onDirtyChange }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [summary, setSummary] = useState<CommunitySummary | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState("public");
  const [coverUrl, setCoverUrl] = useState("");
  const [joinMode, setJoinMode] = useState("open");
  const [moderation, setModeration] = useState("first_time");
  const [categories, setCategories] = useState<Category[]>([]);
  const [newCategory, setNewCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deletingCat, setDeletingCat] = useState("");
  const [dialog, ask] = useConfirm();
  const dirty = !!summary && (
    name !== summary.community.name || description !== summary.community.description ||
    visibility !== summary.community.visibility || coverUrl !== summary.community.cover_url ||
    joinMode !== summary.community.join_mode || moderation !== summary.community.moderation_default
  );
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  useEffect(() => {
    void call<CommunitySummary>("summary", {})
      .then((data) => {
        setSummary(data);
        setName(data.community.name);
        setDescription(data.community.description);
        setVisibility(data.community.visibility);
        setCoverUrl(data.community.cover_url);
        setJoinMode(data.community.join_mode);
        setModeration(data.community.moderation_default);
      })
      .catch(() => setError("Could not load settings."));
    void call<Category[]>("categories", { action: "list" }).then(setCategories).catch(() => undefined);
  }, []);

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const data = await call<CommunitySummary>("update", {
        name, description, visibility, cover_url: coverUrl,
        join_mode: joinMode, moderation_default: moderation,
      });
      setSummary(data);
      notify("Settings saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {dialog}
      <div className="cm-card">
        <SectionHeader title={<>Community settings{dirty && <> <Badge variant="gold">Unsaved</Badge></>}</>} />
        {summary && (
          <p className="cm-muted">/community/{summary.community.slug} · slug locked at setup · {summary.member_count} members</p>
        )}
        {error && <p className="cm-error">{error}</p>}
        <label htmlFor="cm-name">Community name</label>
        <input id="cm-name" disabled={!summary} value={name} maxLength={80}
          onChange={(e) => setName(e.target.value)} />
        <label htmlFor="cm-desc">Description</label>
        <textarea id="cm-desc" disabled={!summary} value={description} maxLength={500} rows={3}
          onChange={(e) => setDescription(e.target.value)} />
        <MediaPicker label="Cover image" value={coverUrl} onChange={setCoverUrl} />
        <div className="cm-form-grid">
          <div className="cm-field">
            <label>Visibility</label>
            <select value={visibility} onChange={(e) => setVisibility(e.target.value)}>
              <option value="public">Public — anyone can read the feed</option>
              <option value="private">Private — only members see inside</option>
            </select>
          </div>
          <div className="cm-field">
            <label>Joining</label>
            <select value={joinMode} onChange={(e) => setJoinMode(e.target.value)}>
              <option value="open">Open — anyone can join free</option>
              <option value="invite">Invite only</option>
            </select>
          </div>
          <div className="cm-field">
            <label>Moderation</label>
            <select value={moderation} onChange={(e) => setModeration(e.target.value)}>
              <option value="first_time">First post waits for approval</option>
              <option value="all">Every post waits for approval</option>
              <option value="none">No approval queue</option>
            </select>
          </div>
        </div>
        <div className="cm-actions">
          <button type="button" disabled={busy || !summary} onClick={() => void save()}>
            {busy ? "Saving…" : "Save settings"}
          </button>
        </div>
      </div>

      <div className="cm-card">
        <SectionHeader title="Feed categories" />
        {categories.length === 0 && <EmptyState>No categories yet.</EmptyState>}
        {categories.map((c) => (
          <Row
            key={c.id}
            title={c.label}
            actions={
              <button type="button" className="cm-danger" disabled={deletingCat === c.id} onClick={async () => {
                if (!(await ask({ title: `Delete category "${c.label}"?`, body: "Posts in it become uncategorized. This cannot be undone.", confirmLabel: "Delete category", danger: true }))) return;
                setDeletingCat(c.id);
                try {
                  setCategories(await call<Category[]>("categories", { action: "delete", id: c.id }));
                  notify("Category deleted.");
                } catch { setError("Could not delete category."); } finally { setDeletingCat(""); }
              }}>Delete</button>
            }
          />
        ))}
        <div className="cm-filters">
          <input id="cm-cat" aria-label="New category" placeholder="New category" value={newCategory} maxLength={60}
            onChange={(e) => setNewCategory(e.target.value)} />
          <button type="button" className="cm-secondary" disabled={!newCategory.trim()} onClick={() => {
            void call<Category[]>("categories", { action: "create", label: newCategory })
              .then((rows) => { setCategories(rows); setNewCategory(""); notify("Category added."); })
              .catch(() => setError("Could not add category."));
          }}>Add category</button>
        </div>
      </div>
    </>
  );
}
