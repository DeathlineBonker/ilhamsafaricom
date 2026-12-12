// Settings tab (Admin Depth C): identity, visibility, cover, join rules,
// moderation default, feed categories.
import { useEffect, useState } from "react";
import { call } from "./api";
import { MediaPicker } from "./MediaPicker";
import type { Category, CommunitySummary } from "../rules";

export function SettingsTab({ notify }: { notify: (msg: string) => void }) {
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
      <div className="cm-card">
        <strong>Community settings</strong>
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
        <label>Visibility</label>
        <select value={visibility} onChange={(e) => setVisibility(e.target.value)}>
          <option value="public">Public — anyone can read the feed</option>
          <option value="private">Private — only members see inside</option>
        </select>
        <label>Joining</label>
        <select value={joinMode} onChange={(e) => setJoinMode(e.target.value)}>
          <option value="open">Open — anyone can join free</option>
          <option value="invite">Invite only</option>
        </select>
        <label>Moderation</label>
        <select value={moderation} onChange={(e) => setModeration(e.target.value)}>
          <option value="first_time">First post waits for approval</option>
          <option value="all">Every post waits for approval</option>
          <option value="none">No approval queue</option>
        </select>
        <button type="button" disabled={busy || !summary} onClick={() => void save()}>
          {busy ? "Saving…" : "Save settings"}
        </button>
      </div>

      <div className="cm-card">
        <strong>Feed categories</strong>
        {categories.map((c) => (
          <p key={c.id}>
            {c.label}{" "}
            <button type="button" className="cm-danger" onClick={() => {
              if (!window.confirm(`Delete category "${c.label}"?`)) return;
              void call<Category[]>("categories", { action: "delete", id: c.id })
                .then(setCategories)
                .catch(() => setError("Could not delete category."));
            }}>Delete</button>
          </p>
        ))}
        <label htmlFor="cm-cat">New category</label>
        <input id="cm-cat" value={newCategory} maxLength={60}
          onChange={(e) => setNewCategory(e.target.value)} />
        <button type="button" disabled={!newCategory.trim()} onClick={() => {
          void call<Category[]>("categories", { action: "create", label: newCategory })
            .then((rows) => { setCategories(rows); setNewCategory(""); notify("Category added."); })
            .catch(() => setError("Could not add category."));
        }}>Add category</button>
      </div>
    </>
  );
}
