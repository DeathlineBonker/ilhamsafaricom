// Community dashboard, Slice 1: member count, editable name/description,
// locked slug, member list. English only, like every community surface.
import { useCallback, useEffect, useState } from "react";
import type { CommunitySummary } from "./rules";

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

function CommunityAdmin() {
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
                  <td>{m.joined_at.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export const pages = { "/community": CommunityAdmin };
