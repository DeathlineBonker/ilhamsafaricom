// Members tab (Admin Depth A): search, filter, sort, pagination, detail,
// tier/trusted/status actions, CSV export. Loads only when the tab opens.
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "./api";
import { TIER_LABELS, TIER_SLOTS } from "../rules";
import type { CourseRow, MemberDetail, MemberListResult } from "../rules";
import { Badge, EditorWindow, EmptyState, Row, SectionHeader, statusVariant, tierVariant, useConfirm } from "./ui";

export function MembersTab({ notify, selection, onSelect, onDirtyChange }: {
  notify: (msg: string) => void;
  selection: string;
  onSelect: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const initial = useRef(new URLSearchParams(window.location.hash.split("?")[1] ?? "")).current;
  const [search, setSearch] = useState(initial.get("q") ?? "");
  const [tier, setTier] = useState(initial.get("tier") ?? "");
  const [status, setStatus] = useState(initial.get("status") ?? "");
  const [sort, setSort] = useState(initial.get("sort") ?? "newest");
  const [page, setPage] = useState(Math.max(1, Number(initial.get("page")) || 1));
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [allFiltered, setAllFiltered] = useState(false);
  const [bulkTier, setBulkTier] = useState("premium");
  const [courseSearch, setCourseSearch] = useState("");
  const [granting, setGranting] = useState(false);
  const [courseResults, setCourseResults] = useState<CourseRow[]>([]);
  const [result, setResult] = useState<MemberListResult | null>(null);
  const [detail, setDetail] = useState<MemberDetail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [dialog, ask] = useConfirm();
  useEffect(() => { onDirtyChange(false); }, [onDirtyChange]);

  // Filter state in the URL hash query (#members/<id>?q=..&tier=..).
  useEffect(() => {
    const p = new URLSearchParams();
    if (search) p.set("q", search);
    if (tier) p.set("tier", tier);
    if (status) p.set("status", status);
    if (sort !== "newest") p.set("sort", sort);
    if (page > 1) p.set("page", String(page));
    const qs = p.toString();
    const base = `#members${selection ? `/${selection}` : ""}`;
    window.history.replaceState(null, "", qs ? `${base}?${qs}` : base);
  }, [search, tier, status, sort, page, selection]);

  const filter = useCallback(
    () => ({
      search: search.trim() || undefined,
      tier: tier || undefined,
      status: status || undefined,
      sort,
    }),
    [search, tier, status, sort],
  );
  const query = useCallback(
    () => ({ action: "list", ...filter(), page, page_size: 25 }),
    [filter, page],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setResult(await call<MemberListResult>("members", query()));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load members.");
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), search ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [load, search]);

  useEffect(() => {
    if (!selection) { setDetail(null); return; }
    if (detail?.user_id === selection) return;
    void call<MemberDetail | null>("members", { action: "detail", user_id: selection })
      .then(setDetail)
      .catch(() => setError("Could not load member."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  const act = async (body: Record<string, unknown>, msg: string) => {
    setBusy(String(body.action));
    try {
      const updated = await call<MemberDetail | null>("members", body);
      setDetail(updated); // null after Remove: membership deleted, close detail
      if (!updated) onSelect("");
      notify(msg);
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
    } finally {
      setBusy("");
    }
  };

  const assignTier = async (userId: string, slot: string, current?: string, name?: string) => {
    if (slot === current) return;
    // Guard instant-apply select (audit C10): confirm before changing a tier.
    if (!(await ask({
      title: `Change tier for ${name || "this member"}?`,
      body: `${TIER_LABELS[current as keyof typeof TIER_LABELS] ?? current} → ${TIER_LABELS[slot as keyof typeof TIER_LABELS] ?? slot}. Access changes immediately.`,
      confirmLabel: "Change tier",
    }))) {
      void load(); // reset the select to the real value
      return;
    }
    setBusy(`tier:${userId}`);
    try {
      await call("tiers", { action: "assign", user_id: userId, slot });
      notify(`Tier set to ${TIER_LABELS[slot as keyof typeof TIER_LABELS]}.`);
      if (detail?.user_id === userId) {
        setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: userId }));
      }
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Assign failed.");
    } finally {
      setBusy("");
    }
  };

  const selectedCount = allFiltered ? (result?.total ?? 0) : checked.size;

  const bulk = async (action: string, label: string, danger = false) => {
    if (!selectedCount) return;
    if (!(await ask({
      title: `${label} ${selectedCount} member${selectedCount === 1 ? "" : "s"}?`,
      body: action === "remove"
        ? "Their memberships and tiers are deleted. They may sign up again later as new Standard members. Use Ban to block them instead."
        : action === "ban"
          ? "They keep their accounts but cannot post, comment, use tier access, or rejoin until unbanned."
          : "This applies immediately to every selected member.",
      confirmLabel: label,
      danger,
    }))) return;
    setBusy(`bulk:${action}`);
    try {
      const out = await call<{ count: number }>("members", {
        action: "bulk",
        bulk_action: action,
        slot: action === "tier" ? bulkTier : undefined,
        ids: allFiltered ? undefined : [...checked],
        all_filtered: allFiltered || undefined,
        ...filter(),
      });
      notify(`${label}: ${out.count} member${out.count === 1 ? "" : "s"} updated.`);
      setChecked(new Set());
      setAllFiltered(false);
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Bulk action failed.");
    } finally {
      setBusy("");
    }
  };

  const searchCourses = async (q: string) => {
    setCourseSearch(q);
    if (!q.trim()) { setCourseResults([]); return; }
    try {
      const out = await call<{ courses: CourseRow[] }>("classroom", {
        action: "list-admin", search: q.trim(), page: 1, page_size: 8,
      });
      setCourseResults(out.courses);
    } catch { setCourseResults([]); }
  };

  const setOverride = async (courseId: string, grant: boolean, title?: string) => {
    if (!detail) return;
    setBusy(`override:${courseId}`);
    try {
      await call("tiers", {
        action: grant ? "override" : "revoke",
        user_id: detail.user_id,
        resource_type: "course",
        resource_id: courseId,
      });
      notify(grant ? `Access granted: ${title ?? "course"}.` : "Override revoked.");
      setCourseSearch("");
      setCourseResults([]);
      setGranting(false);
      setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Override failed.");
    } finally {
      setBusy("");
    }
  };

  const exportCsv = async () => {
    const total = result?.total ?? 0;
    if (!(await ask({
      title: `Export ${total} members?`,
      body: "Every member matching the current filter is exported. No cap.",
      confirmLabel: "Export CSV",
    }))) return;
    setBusy("export");
    try {
      const { csv, count } = await call<{ csv: string; count: number }>("members", {
        action: "export",
        ...filter(),
      });
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "members.csv";
      a.click();
      URL.revokeObjectURL(url);
      notify(`Exported ${count} of ${total} members.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Export failed.");
    } finally {
      setBusy("");
    }
  };

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.page_size)) : 1;

  return (
    <div className="cm-card sec-members">
      {dialog}
      <SectionHeader title={<>Members{result ? <span className="cm-muted"> ({result.total})</span> : ""}</>} />
      <div className="cm-filters">
        <input
          placeholder="Search name or email"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
        />
        <select value={tier} onChange={(e) => { setTier(e.target.value); setPage(1); }}>
          <option value="">All tiers</option>
          {TIER_SLOTS.map((slot) => (
            <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
          ))}
        </select>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="banned">Banned</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="name">Name</option>
        </select>
        <button type="button" className="cm-secondary" disabled={!!busy || !result?.total} onClick={() => void exportCsv()}>Export CSV{result ? ` (${result.total})` : ""}</button>
      </div>
      {error && <p className="cm-error">{error}</p>}
      {selectedCount > 0 && (
        <div className="cm-bulkbar">
          <strong>{selectedCount} selected</strong>
          {!allFiltered && result && result.total > checked.size && (
            <button type="button" className="cm-ghost" onClick={() => setAllFiltered(true)}>
              Select all {result.total} filtered
            </button>
          )}
          <select value={bulkTier} onChange={(e) => setBulkTier(e.target.value)} aria-label="Bulk tier">
            {TIER_SLOTS.map((slot) => (
              <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
            ))}
          </select>
          <button type="button" className="cm-secondary" disabled={!!busy}
            onClick={() => void bulk("tier", `Set tier to ${TIER_LABELS[bulkTier as keyof typeof TIER_LABELS]} for`)}>
            Apply tier
          </button>
          <button type="button" className="cm-secondary" disabled={!!busy} onClick={() => void bulk("trust", "Trust")}>Trust</button>
          <button type="button" className="cm-secondary" disabled={!!busy} onClick={() => void bulk("untrust", "Remove trust from")}>Untrust</button>
          <button type="button" className="cm-danger" disabled={!!busy} onClick={() => void bulk("ban", "Ban", true)}>Ban</button>
          <button type="button" className="cm-danger" disabled={!!busy} onClick={() => void bulk("remove", "Remove", true)}>Remove</button>
          <button type="button" className="cm-ghost" onClick={() => { setChecked(new Set()); setAllFiltered(false); }}>Clear</button>
        </div>
      )}
      <>
      {loading && !result && <p className="cm-muted">Loading members…</p>}
      {result && result.members.length === 0 && (
        <EmptyState>No members match.</EmptyState>
      )}
      {result && result.members.length > 0 && (
        <div className="cm-table-wrap">
        <table>
          <thead>
            <tr>
              <th><input type="checkbox" aria-label="Select page"
                checked={result.members.length > 0 && result.members.every((m) => checked.has(m.user_id))}
                onChange={(e) => { setAllFiltered(false); setChecked(e.target.checked ? new Set(result.members.map((m) => m.user_id)) : new Set()); }} /></th>
              <th>Name</th><th>Email</th><th>Status</th><th>Tier</th><th>Trusted</th><th>Joined</th><th />
            </tr>
          </thead>
          <tbody>
            {result.members.map((m) => (
              <tr key={m.user_id} className={`cm-clickable${m.user_id === selection ? " cm-row--selected" : ""}`}
                onClick={() => onSelect(m.user_id)}>
                <td onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" aria-label={`Select ${m.display_name || m.email}`}
                    checked={allFiltered || checked.has(m.user_id)}
                    onChange={() => {
                      setAllFiltered(false);
                      setChecked((prev) => {
                        const next = new Set(prev);
                        if (next.has(m.user_id)) next.delete(m.user_id); else next.add(m.user_id);
                        return next;
                      });
                    }} />
                </td>
                <td>{m.display_name || "—"}</td>
                <td>{m.email || "—"}</td>
                <td><Badge variant={statusVariant(m.status)}>{m.status}</Badge></td>
                <td>
                  <select value={m.tier} disabled={!!busy} onClick={(e) => e.stopPropagation()} aria-label={`Tier for ${m.display_name || m.email}`} onChange={(e) => void assignTier(m.user_id, e.target.value, m.tier, m.display_name || m.email)}>
                    {TIER_SLOTS.map((slot) => (
                      <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
                    ))}
                  </select>
                </td>
                <td>{m.trusted ? <Badge variant="sage">Trusted</Badge> : "—"}</td>
                <td>{m.joined_at.slice(0, 10)}</td>
                <td>
                  <button
                    type="button"
                    className="cm-ghost"
                    disabled={!!busy}
                    onClick={(e) => { e.stopPropagation(); onSelect(m.user_id); }}
                  >
                    Manage
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
      {result && totalPages > 1 && (
        <p className="cm-pager">
          <button type="button" className="cm-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>← Prev</button>
          <span> Page {page} of {totalPages} </span>
          <button type="button" className="cm-ghost" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Next →</button>
        </p>
      )}
        </>
      {detail && (
        <EditorWindow title={detail.display_name || detail.email || "Member"} onClose={() => onSelect("")}>
          <div>
            <h3>
              {detail.display_name || detail.email || "Member"}{" "}
              <Badge variant={statusVariant(detail.status)}>{detail.status}</Badge>
              <Badge variant={tierVariant(detail.tier)}>{TIER_LABELS[detail.tier as keyof typeof TIER_LABELS] ?? detail.tier}</Badge>
              {detail.trusted ? <Badge variant="sage">Trusted</Badge> : null}
            </h3>
            <p className="cm-muted" style={{ marginTop: 4 }}>
              {detail.email} · joined {detail.joined_at.slice(0, 10)}
              {" · "}{detail.post_count} posts · {detail.comment_count} comments · {detail.lessons_done} lessons done
            </p>

            <h4>Tier &amp; trust</h4>
            <div className="cm-actions">
              <select value={detail.tier} disabled={!!busy} aria-label="Member tier"
                onChange={(e) => void assignTier(detail.user_id, e.target.value, detail.tier, detail.display_name || detail.email)}>
                {TIER_SLOTS.map((slot) => (
                  <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
                ))}
              </select>
              <button type="button" className="cm-secondary" disabled={!!busy}
                onClick={() => void act(
                  { action: "trusted", user_id: detail.user_id, trusted: !detail.trusted },
                  detail.trusted ? "Trust removed." : "Member trusted.",
                )}>
                {detail.trusted ? "Remove trust" : "Trust member"}
              </button>
              {detail.status === "banned" && (
                <button type="button" className="cm-secondary" disabled={!!busy}
                  onClick={() => void act({ action: "status", user_id: detail.user_id, status: "active" }, "Member unbanned.")}>
                  Unban
                </button>
              )}
            </div>

            <h4>Course overrides</h4>
            {granting ? (
              <div>
                <p className="cm-muted">Search a course above this member's tier, then grant access. Revoke any time.</p>
                <div className="cm-filters">
                  <input placeholder="Search a course to grant…" value={courseSearch} autoFocus
                    aria-label="Search a course to grant"
                    onChange={(e) => void searchCourses(e.target.value)} />
                  <button type="button" className="cm-ghost" onClick={() => {
                    setGranting(false); setCourseSearch(""); setCourseResults([]);
                  }}>← Back to overrides</button>
                </div>
                {courseSearch.trim() && courseResults.length === 0 && (
                  <EmptyState>No courses match "{courseSearch}".</EmptyState>
                )}
                {courseResults.map((c) => (
                  <Row
                    key={c.id}
                    title={c.title}
                    badges={<Badge variant={tierVariant(c.required_tier)}>{TIER_LABELS[c.required_tier]}</Badge>}
                    meta={<>{c.lesson_count} lessons</>}
                    actions={(
                      <button type="button" className="cm-secondary" disabled={!!busy}
                        onClick={() => void setOverride(c.id, true, c.title)}>
                        Grant access
                      </button>
                    )}
                  />
                ))}
              </div>
            ) : (
              <div>
                {detail.overrides.length === 0 && (
                  <EmptyState>No overrides. Grant a course above this member's tier when they need it.</EmptyState>
                )}
                {detail.overrides.map((o) => (
                  <Row
                    key={`${o.resource_type}:${o.resource_id}`}
                    title={o.resource_title || o.resource_id}
                    badges={<Badge variant="gold">{o.resource_type}</Badge>}
                    actions={(
                      <button type="button" className="cm-ghost" disabled={!!busy}
                        onClick={() => void setOverride(o.resource_id, false)}>
                        Revoke
                      </button>
                    )}
                  />
                ))}
                <div className="cm-actions">
                  <button type="button" className="cm-secondary" disabled={!!busy}
                    onClick={() => setGranting(true)}>
                    Grant course access
                  </button>
                </div>
              </div>
            )}

            <div className="cm-danger-zone">
            <h4>Danger zone</h4>
            <p className="cm-muted">
              <strong>Ban</strong> blocks this member: no posting, commenting, tier access, or rejoining until you unban.{" "}
              <strong>Remove</strong> deletes the membership and tier; they may sign up again later as a new Standard member.
            </p>
            <div className="cm-actions">
              {detail.status !== "banned" && (
                <button type="button" className="cm-danger" disabled={!!busy}
                  onClick={async () => {
                    if (await ask({ title: "Ban this member?", body: "They keep their account but cannot post, comment, use tier access, or rejoin until you unban them.", confirmLabel: "Ban member", danger: true }))
                      void act({ action: "status", user_id: detail.user_id, status: "banned" }, "Member banned.");
                  }}>
                  Ban member
                </button>
              )}
              <button type="button" className="cm-danger" disabled={!!busy}
                onClick={async () => {
                  if (await ask({ title: "Remove this member?", body: "Their membership and tier are deleted. They may sign up again later as a new Standard member. Use Ban instead to block them.", confirmLabel: "Remove member", danger: true }))
                    void act({ action: "status", user_id: detail.user_id, status: "removed" }, "Member removed.");
                }}>
                Remove member
              </button>
              <button type="button" className="cm-ghost" onClick={() => onSelect("")}>Close</button>
            </div>
            </div>
          </div>
        </EditorWindow>
      )}
    </div>
  );
}
