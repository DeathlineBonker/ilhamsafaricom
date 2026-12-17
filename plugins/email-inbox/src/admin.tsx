import { useCallback, useEffect, useState } from "react";
import { type EmailMessageRecord, type InboxStats } from "./rules";
import { EmailFrame } from "./email-frame";
import pluginAdminCss from "../../../src/styles/plugin-admin.css?raw";

const BASE = "/_emdash/api/plugins/email-inbox";
const HEADERS = { "Content-Type": "application/json", "X-EmDash-Request": "1" };
type InboxRow = Omit<EmailMessageRecord, "text_body" | "html_body" | "headers_json"> & { attachment_count?: number };
type OpenMessage = {
  found: boolean;
  message?: EmailMessageRecord & { headers: Record<string, string> };
  attachments?: Array<{ id: string; filename: string; content_type: string; size_bytes: number }>;
};

async function call<T>(route: string, body: unknown): Promise<T> {
  const response = await fetch(`${BASE}/${route}`, {
    credentials: "same-origin",
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(body ?? {}),
  });
  const doc = (await response.json().catch(() => null)) as { success?: boolean; data?: T; error?: { message?: string } } | null;
  if (!response.ok || !doc?.success) throw new Error(doc?.error?.message || `Request failed (${response.status})`);
  return doc.data as T;
}

const dateLabel = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(date)
    : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
};

const fullDateLabel = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "medium" }).format(date);
};

const css = `
main:has(.ei-root){padding:0 !important;overflow:hidden !important;}
.ei-root{
  container-type: inline-size;
  --ei-bg: var(--color-kumo-base);
  --ei-surface: var(--color-kumo-elevated);
  --ei-surface-hover: var(--color-kumo-fill-hover);
  --ei-surface-active: rgba(196, 113, 74, 0.14);
  --ei-border: var(--color-kumo-hairline);
  --ei-text: var(--text-color-kumo-default);
  --ei-muted: var(--text-color-kumo-subtle);
  --ei-brand: var(--color-kumo-brand, #c4714a);
  --ei-brand-tint: rgba(196, 113, 74, 0.12);
  --ei-red: #e05252;
  font-family: inherit;
  color: var(--ei-text);
  background: var(--ei-bg);
  border: 0;
  border-radius: 0;
  margin: 0;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  overflow: hidden;
  height: calc(100svh - 58px);
  min-height: 0;
  display: flex;
  position: relative;
}
.ei-drawer-backdrop{display:none}
.ei-side{
  width: 220px;
  flex-shrink: 0;
  border-right: 1px solid var(--ei-border);
  background: var(--ei-surface);
  padding: 16px 10px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.ei-side-title{font-size: 15px; font-weight: 600; padding: 0 10px; margin: 0; color: var(--ei-text); display: flex; align-items: center; justify-content: space-between;}
.ei-nav{display: flex; flex-direction: column; gap: 2px;}
.ei-filter{
  width: 100%;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ei-text);
  font-size: 13.5px;
  cursor: pointer;
  text-align: left;
  transition: background 0.15s ease;
}
.ei-filter:hover{background: var(--ei-surface-hover);}
.ei-filter[aria-current="true"]{background: var(--ei-surface-active); color: var(--ei-brand); font-weight: 600;}
.ei-count{font-size: 11.5px; opacity: 0.7; padding: 2px 6px; border-radius: 10px; background: rgba(255,255,255,0.06);}
.ei-aliases-head{font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ei-muted); padding: 0 10px; margin: 0;}
.ei-aliases-list{display: flex; flex-direction: column; gap: 1px;}
.ei-list{
  width: 360px;
  flex-shrink: 0;
  border-right: 1px solid var(--ei-border);
  display: flex;
  flex-direction: column;
  background: var(--ei-bg);
  min-width: 0;
}
.ei-list-top{
  padding: 12px;
  border-bottom: 1px solid var(--ei-border);
  display: flex;
  gap: 8px;
  align-items: center;
  background: var(--ei-surface);
}
.ei-menu-btn{
  display: none;
  background: transparent;
  border: 1px solid var(--ei-border);
  color: var(--ei-text);
  border-radius: 6px;
  padding: 6px 10px;
  cursor: pointer;
}
.ei-search{
  flex: 1;
  min-width: 0;
  padding: 7px 11px;
  background: var(--color-kumo-control);
  border: 1px solid var(--ei-border);
  border-radius: 6px;
  color: var(--ei-text);
  font-size: 13px;
}
.ei-search:focus{outline: 1px solid var(--ei-brand);}
.ei-btn{
  background: var(--ei-surface);
  border: 1px solid var(--ei-border);
  color: var(--ei-text);
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 12.5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: all 0.15s ease;
}
.ei-btn:hover{background: var(--ei-surface-hover); border-color: var(--ei-brand);}
.ei-btn-danger{color: var(--ei-red); border-color: rgba(224,82,82,0.3);}
.ei-btn-danger:hover{background: rgba(224,82,82,0.1); border-color: var(--ei-red);}
.ei-btn-icon{padding: 6px 8px; font-size: 14px;}
.ei-bulk-bar{
  padding: 8px 12px;
  background: rgba(196,113,74,0.08);
  border-bottom: 1px solid var(--ei-border);
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  flex-wrap: wrap;
}
.ei-rows{flex: 1; overflow-y: auto; display: flex; flex-direction: column;}
.ei-row{
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 11px 12px;
  border: 0;
  border-bottom: 1px solid var(--ei-border);
  background: transparent;
  color: var(--ei-text);
  cursor: pointer;
  text-align: left;
  transition: background 0.12s ease;
  position: relative;
}
.ei-row:hover{background: var(--ei-surface-hover);}
.ei-row[aria-current="true"]{background: var(--ei-surface-active);}
.ei-row.unread{font-weight: 600;}
.ei-row.unread::before{
  content: "";
  position: absolute;
  left: 3px;
  top: 14px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ei-brand);
}
.ei-row-check{margin-top: 3px; cursor: pointer; accent-color: var(--ei-brand);}
.ei-row-main{flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px;}
.ei-row-header{display: flex; justify-content: space-between; align-items: baseline; gap: 6px;}
.ei-row-sender{font-size: 13.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;}
.ei-row-time{font-size: 11.5px; color: var(--ei-muted); flex-shrink: 0;}
.ei-row-subject{font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--ei-text);}
.ei-row-snippet{font-size: 11.5px; color: var(--ei-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;}
.ei-row-alias{display: inline-block; font-size: 10.5px; padding: 1px 5px; border-radius: 4px; background: rgba(255,255,255,0.06); color: var(--ei-muted); margin-right: 4px;}
.ei-reader{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--ei-bg);
  overflow-y: auto;
}
.ei-reader-top{
  padding: 12px 18px;
  border-bottom: 1px solid var(--ei-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  background: var(--ei-surface);
}
.ei-reader-back{
  display: none;
  background: transparent;
  border: 1px solid var(--ei-border);
  color: var(--ei-text);
  border-radius: 6px;
  padding: 6px 11px;
  font-size: 12.5px;
  cursor: pointer;
}
.ei-reader-actions{display: flex; gap: 6px; align-items: center;}
.ei-reader-content{padding: 20px; flex: 1 0 auto; min-width: 0; display: flex; flex-direction: column; gap: 16px;}
.ei-subject-row{display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;}
.ei-subject{font-size: 19px; font-weight: 600; margin: 0; color: var(--ei-text); line-height: 1.3; word-break: break-word;}
.ei-sender-card{
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--ei-border);
}
.ei-avatar{
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--ei-brand);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  font-size: 15px;
  flex-shrink: 0;
  text-transform: uppercase;
}
.ei-sender-meta{flex: 1; min-width: 0;}
.ei-sender-line{display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap;}
.ei-sender-name{font-size: 14px; font-weight: 600; color: var(--ei-text);}
.ei-sender-date{font-size: 12px; color: var(--ei-muted);}
.ei-to-pill{
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--ei-muted);
  background: transparent;
  border: 0;
  padding: 2px 0;
  cursor: pointer;
}
.ei-to-pill:hover{color: var(--ei-text);}
.ei-details-box{
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--ei-surface);
  border: 1px solid var(--ei-border);
  font-size: 11.5px;
  line-height: 1.6;
  display: grid;
  grid-template-columns: 60px 1fr;
  gap: 4px 8px;
}
.ei-details-lbl{color: var(--ei-muted); font-weight: 500;}
.ei-details-val{word-break: break-all;}
.ei-frame{
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  flex-shrink: 0;
  display: block;
  border: 0;
  border-radius: 6px;
  background: var(--ei-bg);
}
.ei-body-text{
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.6;
  font-size: 13.5px;
  color: var(--ei-text);
  padding: 6px 0;
}
.ei-attachments{
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid var(--ei-border);
}
.ei-attach-item{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--ei-surface);
  border: 1px solid var(--ei-border);
  font-size: 12.5px;
}
.ei-empty{padding: 40px 20px; text-align: center; color: var(--ei-muted); font-size: 13px;}
.ei-error{color: var(--ei-red); padding: 10px 12px; font-size: 12.5px; border-bottom: 1px solid var(--ei-border); background: rgba(224,82,82,0.08);}

@container (max-width: 1024px){
  .ei-side{
    position: fixed;
    left: 0;
    top: 0;
    bottom: 0;
    width: min(280px, 85vw);
    z-index: 70;
    box-shadow: 2px 0 16px rgba(0,0,0,0.5);
    transform: translateX(-100%);
    transition: transform 0.2s ease;
  }
  .ei-side[data-open="true"]{transform: translateX(0);}
  .ei-drawer-backdrop[data-open="true"]{
    display: block;
    position: fixed;
    inset: 0;
    background: rgba(0,0,0,0.6);
    z-index: 65;
  }
  .ei-menu-btn{display: inline-flex;}
  .ei-list{
    width: 100%;
    flex: 1;
    border-right: 0;
  }
  .ei-list[data-reading="true"]{display: none;}
  .ei-reader{
    display: none;
    width: 100%;
    flex: 1;
  }
  .ei-reader[data-reading="true"]{display: flex;}
  .ei-reader-back{display: inline-flex;}
}
` + pluginAdminCss;

function InboxAdmin() {
  const [rows, setRows] = useState<InboxRow[]>([]);
  const [stats, setStats] = useState<InboxStats | null>(null);
  const [active, setActive] = useState<OpenMessage | null>(null);
  const [view, setView] = useState("inbox");
  const [query, setQuery] = useState("");
  const [recipient, setRecipient] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isDark, setIsDark] = useState(true);
  // Only one menu at a time on phones: when the admin menu opens, close the inbox menu.
  useEffect(() => {
    const adminOpen = () => !!document.querySelector('nav[data-mobile="true"][data-state="expanded"]');
    const check = () => { if (adminOpen()) setDrawerOpen(false); };
    const obs = new MutationObserver(check);
    obs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-state"], childList: true });
    return () => obs.disconnect();
  }, []);
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawerOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]);
  useEffect(() => {
    const read = () => {
      const m = document.documentElement.getAttribute("data-mode");
      setIsDark(m ? m === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches);
    };
    read();
    const obs = new MutationObserver(read);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode", "class"] });
    return () => obs.disconnect();
  }, []);
  const [showDetails, setShowDetails] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [list, stat] = await Promise.all([
        call<{ items: InboxRow[]; total: number }>("list", {
          search: query || undefined,
          recipient: recipient || undefined,
          unread_only: view === "unread" || undefined,
          starred_only: view === "starred" || undefined,
          archived: view === "archive",
          limit: 50,
          offset: 0,
        }),
        call<InboxStats>("stats", {}),
      ]);
      setRows(list.items);
      setStats(stat);
      if (active?.message) {
        const found = list.items.find((x) => x.id === active.message?.id);
        if (!found) setActive(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load inbox");
    } finally {
      setLoading(false);
    }
  }, [query, recipient, view]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (row: InboxRow) => {
    setError("");
    setShowDetails(false);
    try {
      const message = await call<OpenMessage>("get", { id: row.id });
      setActive(message);
      setRows((old) => old.map((x) => (x.id === row.id ? { ...x, is_unread: 0 } : x)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open message");
    }
  };

  const mark = async (input: Record<string, unknown>, targetId?: string) => {
    const id = targetId ?? active?.message?.id;
    if (!id) return;
    try {
      await call("mark", { id, ...input });
      await load();
      if (active?.message?.id === id) {
        const updated = await call<OpenMessage>("get", { id, mark_as_read: false });
        setActive(updated);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    }
  };

  const deleteForever = async (ids: string[]) => {
    if (!ids.length) return;
    const confirmMsg = ids.length === 1 ? "Permanently delete this email and its attachments?" : `Permanently delete ${ids.length} emails and their attachments?`;
    if (!window.confirm(confirmMsg)) return;
    try {
      await call("delete", { ids });
      setSelectedIds([]);
      if (active?.message && ids.includes(active.message.id)) {
        setActive(null);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  };

  const markBulk = async (input: Record<string, unknown>) => {
    if (!selectedIds.length) return;
    try {
      await call("mark", { ids: selectedIds, ...input });
      setSelectedIds([]);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Bulk update failed");
    }
  };

  const toggleSelect = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === rows.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(rows.map((r) => r.id));
    }
  };

  const download = async (id: string) => {
    try {
      const doc = await call<{
        found: boolean;
        available?: boolean;
        attachment?: { filename: string; content_type: string; content_base64: string };
        reason?: string;
      }>("attachment", { id });
      if (!doc.available || !doc.attachment) throw new Error(doc.reason || "Attachment unavailable");
      const raw = atob(doc.attachment.content_base64);
      const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: doc.attachment.content_type }));
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.attachment.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed");
    }
  };

  const views = [
    { id: "inbox", label: "Inbox", icon: "📥", count: stats?.total },
    { id: "unread", label: "Unread", icon: "✉️", count: stats?.unread },
    { id: "starred", label: "Starred", icon: "★", count: stats?.starred },
    { id: "archive", label: "Archive", icon: "📁", count: stats?.archived },
  ];

  const senderInitial = active?.message?.sender_name?.trim()[0] || active?.message?.sender?.trim()[0] || "?";

  return (
    <>
      <style>{css}</style>
      <section className="ei-root" aria-label="Email inbox">
        <div className="ei-drawer-backdrop" data-open={drawerOpen} onClick={() => setDrawerOpen(false)} />
        <aside className="ei-side" data-open={drawerOpen}>
          <h2 className="ei-side-title">
            <span>Email inbox</span>
            <button className="ei-btn ei-btn-icon" onClick={() => void load()} title="Refresh">↻</button>
          </h2>
          <nav className="ei-nav">
            {views.map((v) => (
              <button
                key={v.id}
                className="ei-filter"
                aria-current={view === v.id}
                onClick={() => {
                  setView(v.id);
                  setActive(null);
                  setDrawerOpen(false);
                }}
              >
                <span>{v.icon} {v.label}</span>
                <span className="ei-count">{v.count ?? "—"}</span>
              </button>
            ))}
          </nav>
          <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
            <h3 className="ei-aliases-head">Recipient aliases</h3>
            <button
              className="ei-filter"
              aria-current={!recipient}
              onClick={() => {
                setRecipient("");
                setDrawerOpen(false);
              }}
            >
              <span>All aliases</span>
            </button>
            <div className="ei-aliases-list">
              {stats?.by_alias.slice(0, 40).map((a) => (
                <button
                  key={a.alias}
                  className="ei-filter"
                  aria-current={recipient === a.alias}
                  onClick={() => {
                    setRecipient(a.alias);
                    setDrawerOpen(false);
                  }}
                >
                  <span>{a.alias}</span>
                  <span className="ei-count">{a.unread}/{a.total}</span>
                </button>
              ))}
            </div>
          </div>
        </aside>

        <div className="ei-list" data-reading={Boolean(active?.message)}>
          <div className="ei-list-top">
            <button className="ei-menu-btn" onClick={() => {
              const adminNav = document.querySelector('nav[data-mobile="true"][data-state="expanded"]');
              if (adminNav) document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
              setDrawerOpen(true);
            }} aria-label="Open inbox menu">☰</button>
            <input
              className="ei-search"
              aria-label="Search email"
              maxLength={500}
              placeholder="Search sender, subject, content…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {error && <div className="ei-error" role="alert">{error}</div>}
          {selectedIds.length > 0 && (
            <div className="ei-bulk-bar">
              <input
                type="checkbox"
                checked={selectedIds.length === rows.length && rows.length > 0}
                onChange={toggleSelectAll}
                aria-label="Select all"
              />
              <span>{selectedIds.length} selected</span>
              <button className="ei-btn" onClick={() => void markBulk({ is_unread: false })}>Mark read</button>
              <button className="ei-btn" onClick={() => void markBulk({ is_unread: true })}>Mark unread</button>
              <button className="ei-btn" onClick={() => void markBulk({ is_archived: view !== "archive" })}>
                {view === "archive" ? "Restore" : "Archive"}
              </button>
              <button className="ei-btn ei-btn-danger" onClick={() => void deleteForever(selectedIds)}>
                🗑️ Delete ({selectedIds.length})
              </button>
            </div>
          )}
          <div className="ei-rows">
            {loading && !rows.length ? (
              <p className="ei-empty">Loading messages…</p>
            ) : rows.length ? (
              rows.map((row) => (
                <div
                  key={row.id}
                  className={`ei-row ${row.is_unread ? "unread" : ""}`}
                  aria-current={active?.message?.id === row.id}
                  onClick={() => void open(row)}
                >
                  <input
                    type="checkbox"
                    className="ei-row-check"
                    checked={selectedIds.includes(row.id)}
                    onClick={(e) => toggleSelect(row.id, e)}
                    onChange={() => {}}
                  />
                  <div className="ei-row-main">
                    <div className="ei-row-header">
                      <span className="ei-row-sender">{row.sender_name || row.sender}</span>
                      <span className="ei-row-time">{dateLabel(row.received_at)}</span>
                    </div>
                    <span className="ei-row-subject">
                      {row.is_starred ? "★ " : ""}
                      {row.subject || "(No subject)"}
                    </span>
                    <span className="ei-row-snippet">
                      <span className="ei-row-alias">{row.recipient_alias}</span>
                      {row.snippet}
                    </span>
                  </div>
                </div>
              ))
            ) : (
              <p className="ei-empty">No messages in this view.</p>
            )}
          </div>
        </div>

        <article className="ei-reader" data-reading={Boolean(active?.message)}>
          {active?.message ? (
            <>
              <div className="ei-reader-top">
                <button className="ei-reader-back" onClick={() => setActive(null)}>
                  ← Back
                </button>
                <div className="ei-reader-actions">
                  <button
                    className="ei-btn"
                    onClick={() => void mark({ is_starred: !active.message?.is_starred })}
                    title={active.message.is_starred ? "Unstar" : "Star"}
                  >
                    {active.message.is_starred ? "★ Starred" : "☆ Star"}
                  </button>
                  <button
                    className="ei-btn"
                    onClick={() => void mark({ is_unread: true })}
                    title="Mark unread"
                  >
                    ✉️ Unread
                  </button>
                  <button
                    className="ei-btn"
                    onClick={() => void mark({ is_archived: !active.message?.is_archived })}
                    title={active.message.is_archived ? "Restore to inbox" : "Archive"}
                  >
                    {active.message.is_archived ? "Restore" : "Archive"}
                  </button>
                  <button
                    className="ei-btn ei-btn-danger"
                    onClick={() => { if (active.message) void deleteForever([active.message.id]); }}
                    title="Delete permanently"
                  >
                    🗑️ Delete
                  </button>
                </div>
              </div>
              <div className="ei-reader-content">
                <div className="ei-subject-row">
                  <h1 className="ei-subject">{active.message.subject || "(No subject)"}</h1>
                </div>
                <div className="ei-sender-card">
                  <div className="ei-avatar">{senderInitial}</div>
                  <div className="ei-sender-meta">
                    <div className="ei-sender-line">
                      <span className="ei-sender-name">{active.message.sender_name || active.message.sender}</span>
                      <span className="ei-sender-date">{fullDateLabel(active.message.received_at)}</span>
                    </div>
                    <div>
                      <button className="ei-to-pill" onClick={() => setShowDetails((x) => !x)}>
                        to {active.message.recipient} {showDetails ? "▲" : "▼"}
                      </button>
                    </div>
                    {showDetails && (
                      <div className="ei-details-box">
                        <span className="ei-details-lbl">From:</span>
                        <span className="ei-details-val">
                          {active.message.sender_name ? `${active.message.sender_name} <${active.message.sender}>` : active.message.sender}
                        </span>
                        <span className="ei-details-lbl">To:</span>
                        <span className="ei-details-val">{active.message.recipient}</span>
                        <span className="ei-details-lbl">Date:</span>
                        <span className="ei-details-val">{fullDateLabel(active.message.received_at)}</span>
                        {active.message.reply_to && (
                          <>
                            <span className="ei-details-lbl">Reply-to:</span>
                            <span className="ei-details-val">{active.message.reply_to}</span>
                          </>
                        )}
                        <span className="ei-details-lbl">ID:</span>
                        <span className="ei-details-val">{active.message.message_id}</span>
                      </div>
                    )}
                  </div>
                </div>

                {(active.attachments?.length ?? 0) > 0 && (
                  <div className="ei-attachments">
                    <strong style={{ fontSize: 13, color: "var(--ei-muted)" }}>
                      {active.attachments?.length} attachment{(active.attachments?.length ?? 0) > 1 ? "s" : ""}
                    </strong>
                    {active.attachments?.map((a) => (
                      <div className="ei-attach-item" key={a.id}>
                        <div>
                          <strong>{a.filename}</strong>
                          <span style={{ fontSize: 11.5, opacity: 0.7, marginLeft: 8 }}>
                            {a.content_type} · {Math.ceil(a.size_bytes / 1024)} KB
                          </span>
                        </div>
                        {a.size_bytes <= 2 * 1024 * 1024 ? (
                          <button className="ei-btn" onClick={() => void download(a.id)}>
                            Download
                          </button>
                        ) : (
                          <span style={{ fontSize: 11.5, opacity: 0.6 }}>Storage only (over 2 MiB)</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {active.message.html_body ? (
                  <EmailFrame html={active.message.html_body} dark={isDark} />
                ) : (
                  <div className="ei-body-text">{active.message.text_body || active.message.snippet}</div>
                )}
              </div>
            </>
          ) : (
            <div className="ei-empty" style={{ margin: "auto" }}>
              <p style={{ fontSize: 16, fontWeight: 500 }}>Select a message to read</p>
              <p style={{ fontSize: 12.5, opacity: 0.7 }}>Use search and aliases to filter your inbox.</p>
            </div>
          )}
        </article>
      </section>
    </>
  );
}

export const pages = { "/inbox": InboxAdmin };
