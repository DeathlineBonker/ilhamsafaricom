// Community dashboard, Slice 1: member count, editable name/description,
// locked slug, member list. English only, like every community surface.
import { useCallback, useEffect, useState } from "react";
import type { Category, CommunitySummary, PostRow, CommentRow, TierRow } from "./rules";
import { TIER_LABELS, TIER_SLOTS } from "./rules";

const BASE = "/_emdash/api/plugins/community";
const HEADERS = { "Content-Type": "application/json", "X-EmDash-Request": "1" };

async function call<T>(route: string, body: unknown): Promise<T> {
  const response = await fetch(`${BASE}/${route}`, {
    credentials: "same-origin",
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(body ?? {}),
  });
  const doc = (await response.json().catch(() => null)) as
    | { success?: boolean; data?: T; error?: { message?: string } }
    | null;
  if (!response.ok || !doc?.success) {
    throw new Error(doc?.error?.message || `Request failed (${response.status})`);
  }
  return doc.data as T;
}

const css = `
.cm-root{max-width:880px;margin:0 auto;padding:24px;font-family:inherit}
.cm-root h1{font-size:22px;margin:0 0 4px}
.cm-muted{opacity:.65;font-size:13px}
.cm-card{border:1px solid rgba(127,127,127,.3);border-radius:12px;padding:16px;margin-top:16px}
.cm-root label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}
.cm-root input,.cm-root textarea{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.4);background:transparent;color:inherit}
.cm-root button{margin-top:14px;padding:8px 16px;border-radius:8px;border:0;cursor:pointer;font-weight:600}
.cm-root table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}
.cm-root th,.cm-root td{text-align:left;padding:6px 8px;border-bottom:1px solid rgba(127,127,127,.2)}
.cm-error{color:#c0392b;font-size:13px;margin-top:10px}
.cm-ok{color:#1e8449;font-size:13px;margin-top:10px}
`;

interface Queue {
  posts: PostRow[];
  comments: (CommentRow & { post_title: string })[];
}

function CommunityAdmin() {
  const [queue, setQueue] = useState<Queue>({ posts: [], comments: [] });
  const [categories, setCategories] = useState<Category[]>([]);
  const [newCategory, setNewCategory] = useState("");
  const [tiers, setTiers] = useState<TierRow[]>([]);
  const [summary, setSummary] = useState<CommunitySummary | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await call<CommunitySummary>("summary", {});
      setSummary(data);
      setQueue(await call<Queue>("moderation", {}));
      setCategories(await call<Category[]>("categories", { action: "create" }));
      setTiers(await call<TierRow[]>("tiers", { action: "list" }));
      setName(data.community.name);
      setDescription(data.community.description);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the community.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const data = await call<CommunitySummary>("update", { name, description });
      setSummary(data);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const assignTier = async (user_id: string, slot: string) => {
    try {
      await call("tiers", { action: "assign", user_id, slot });
      setSummary(await call<CommunitySummary>("summary", {}));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Assign failed.");
    }
  };
  const saveTier = async (tier: TierRow) => {
    try {
      setTiers(await call<TierRow[]>("tiers", {
        action: "update", slot: tier.slot,
        price_label: tier.price_label, benefits: tier.benefits, active: tier.active === 1,
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
    }
  };
  const moderate = async (action: string, target_type: string, target_id: string) => {
    try {
      setQueue(await call<Queue>("moderate", { action, target_type, target_id }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Moderation failed.");
    }
  };
  const addCategory = async () => {
    if (!newCategory.trim()) return;
    try {
      setCategories(await call<Category[]>("categories", { action: "create", label: newCategory }));
      setNewCategory("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add category.");
    }
  };
  const removeCategory = async (id: string) => {
    try {
      setCategories(await call<Category[]>("categories", { action: "delete", id }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete category.");
    }
  };

  return (
    <div className="cm-root">
      <style>{css}</style>
      <h1>Community</h1>
      <p className="cm-muted">
        {summary
          ? `${summary.member_count} member${summary.member_count === 1 ? "" : "s"} · /community/${summary.community.slug} (slug locked at setup)`
          : "Loading…"}
      </p>
      {error && <p className="cm-error">{error}</p>}
      <div className="cm-card">
        <label htmlFor="cm-name">Community name</label>
        <input id="cm-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <label htmlFor="cm-desc">Description</label>
        <textarea
          id="cm-desc"
          value={description}
          maxLength={500}
          rows={3}
          onChange={(e) => setDescription(e.target.value)}
        />
        <button type="button" disabled={busy || !summary} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
        {saved && <p className="cm-ok">Saved.</p>}
      </div>
      <div className="cm-card">
        <strong>Members</strong>
        {summary && summary.members.length === 0 && (
          <p className="cm-muted">No members yet. Members appear here after they join.</p>
        )}
        {summary && summary.members.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Status</th>
                <th>Joined</th>
              </tr>
            </thead>
            <tbody>
              {summary.members.map((m) => (
                <tr key={m.user_id}>
                  <td>{m.display_name || "—"}</td>
                  <td>{m.email || "—"}</td>
                  <td>{m.status}</td>
                  <td>
                    <select
                      value={m.tier}
                      onChange={(e) => void assignTier(m.user_id, e.target.value)}
                    >
                      {TIER_SLOTS.map((slot) => (
                        <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
                      ))}
                    </select>
                  </td>
                  <td>{m.joined_at.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="cm-card">
        <strong>Moderation queue</strong>
        {queue.posts.length === 0 && queue.comments.length === 0 && (
          <p className="cm-muted">Nothing waiting.</p>
        )}
        {queue.posts.map((post) => (
          <div key={post.id}>
            <p><strong>{post.title}</strong> — {post.author_name || "Member"}</p>
            <p className="cm-muted">{post.body}</p>
            <button type="button" onClick={() => void moderate("approve", "post", post.id)}>Approve</button>{" "}
            <button type="button" onClick={() => void moderate("hide", "post", post.id)}>Hide</button>{" "}
            <button type="button" onClick={() => void moderate("trust", "member", post.author_id)}>Trust author</button>
          </div>
        ))}
        {queue.comments.map((c) => (
          <div key={c.id}>
            <p>{c.body} — {c.author_name || "Member"} on “{c.post_title}”</p>
            <button type="button" onClick={() => void moderate("approve", "comment", c.id)}>Approve</button>{" "}
            <button type="button" onClick={() => void moderate("hide", "comment", c.id)}>Hide</button>{" "}
            <button type="button" onClick={() => void moderate("trust", "member", c.author_id)}>Trust author</button>
          </div>
        ))}
      </div>
      <div className="cm-card">
        <strong>Plans</strong>
        {tiers.map((tier) => (
          <div key={tier.slot}>
            <p><strong>{TIER_LABELS[tier.slot]}</strong></p>
            <label>Price label</label>
            <input
              value={tier.price_label}
              maxLength={40}
              placeholder="$19/month"
              onChange={(e) => setTiers(tiers.map((t) => t.slot === tier.slot ? { ...t, price_label: e.target.value } : t))}
            />
            <label>Benefits (one per line)</label>
            <textarea
              value={tier.benefits}
              rows={4}
              onChange={(e) => setTiers(tiers.map((t) => t.slot === tier.slot ? { ...t, benefits: e.target.value } : t))}
            />
            <label>
              <input
                type="checkbox"
                checked={tier.active === 1}
                onChange={(e) => setTiers(tiers.map((t) => t.slot === tier.slot ? { ...t, active: e.target.checked ? 1 : 0 } : t))}
              />{" "}Active
            </label>
            <button type="button" onClick={() => void saveTier(tier)}>Save {TIER_LABELS[tier.slot]}</button>
          </div>
        ))}
      </div>
      <div className="cm-card">
        <strong>Feed categories</strong>
        {categories.map((c) => (
          <p key={c.id}>
            {c.label}{" "}
            <button type="button" onClick={() => void removeCategory(c.id)}>Delete</button>
          </p>
        ))}
        <label htmlFor="cm-cat">New category</label>
        <input id="cm-cat" value={newCategory} maxLength={60} onChange={(e) => setNewCategory(e.target.value)} />
        <button type="button" onClick={() => void addCategory()}>Add category</button>
      </div>
    </div>
  );
}

export const pages = { "/community": CommunityAdmin };
