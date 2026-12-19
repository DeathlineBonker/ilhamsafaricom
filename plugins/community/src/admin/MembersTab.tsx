// Members tab (Admin Depth A): search, filter, sort, pagination, detail,
// tier/trusted/status actions, CSV export. Loads only when the tab opens.
import { useCallback, useEffect, useRef, useState } from "react";
import { longDate, dateTime } from "../dates";
import { call, callCached } from "./api";
import { TIER_LABELS, TIER_SLOTS, tierSlotForGate } from "../rules";
import { tierRank } from "../constants";
import type { CourseRow, MemberDetail, MemberListResult } from "../rules";
import { Badge, Disclosure, EmptyState, Row, SectionHeader, SidePanel, WindowTabs, statusVariant, tierVariant, useConfirm, Skeleton } from "./ui";
import { closeDialog, openDialog } from "../dialog";

/** Honest display label from the membership role; never drives a
 *  decision. Staff/editor are not "(Admin)".
 *  Show/hide decisions come from summary.capabilities via props. */
const TEAM_ROLE_LABEL: Record<string, string> = {
  staff: "Staff", editor: "Editor", admin: "Admin",
};
const teamRoleLabel = (role: string | undefined): string | null =>
  role ? TEAM_ROLE_LABEL[role] ?? null : null;
const TEAM_RANK: Record<string, number> = {
  member: 0, staff: 1, editor: 2, admin: 3,
};

export function MembersTab({ notify, selection, onSelect, onDirtyChange, isOwner = false, isAdmin = false, canExport = false, canBanPermanent = false }: {
  notify: (msg: string) => void;
  isOwner?: boolean;
  isAdmin?: boolean;
  canExport?: boolean;
  /** Staff+ may ban members permanently (Kontrak D §9.3); moderators max 7 days. */
  canBanPermanent?: boolean;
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
  // Explicit grant duration for assign + bulk tier (A2): 30d default,
  // lifetime only when deliberately picked — never silent.
  const [grantDuration, setGrantDuration] = useState("30");
  const grantDurationDays = grantDuration === "lifetime" ? null : Number(grantDuration);
  const grantDurationLabel = grantDuration === "lifetime" ? "lifetime" : `${grantDuration} days`;
  const [courseSearch, setCourseSearch] = useState("");
  const [granting, setGranting] = useState(false);
  const [allCourses, setAllCourses] = useState<CourseRow[] | null>(null);
  const [grantPick, setGrantPick] = useState("");
  // One Remove action, choice inside the dialog (Stage 8): remove vs ban
  // was two confusing buttons. target: single member or bulk selection.
  const [removing, setRemoving] = useState<null | { bulk: boolean }>(null);
  const removeDialogRef = useRef<HTMLDialogElement>(null);
  // One dialog wiring (dialog.ts): top layer above the SidePanel,
  // Escape/backdrop request removal-cancel (veto default close;
  // unmount cleanup closes), one press closes only this dialog.
  useEffect(() => {
    if (!removing) return;
    const dlg = removeDialogRef.current;
    if (!dlg) return;
    openDialog(dlg, { onRequestClose: () => { setRemoving(null); return false; } });
    return () => closeDialog(dlg);
  }, [removing]);
  const [removeMode, setRemoveMode] = useState<"remove" | "ban">("remove");
  const [hideContent, setHideContent] = useState(true);
  const [reason, setReason] = useState("");
  const [banDays, setBanDays] = useState("7");
  const [sanctionKind, setSanctionKind] = useState<"warn" | "mute" | "timeout">("warn");
  const [sanctionHours, setSanctionHours] = useState("24");
  const [modCategory, setModCategory] = useState("");
  const [categories, setCategories] = useState<{ id: string; label: string }[]>([]);
  const [moderators, setModerators] = useState<{ user_id: string; category_id: string; display_name: string; category_label: string }[]>([]);
  const [teamError, setTeamError] = useState("");
  const loadTeam = useCallback(async () => {
    const failures: string[] = [];
    try {
      const r = await call<{ moderators: typeof moderators }>(
        "members", { action: "moderators" });
      setModerators(r.moderators);
    } catch { failures.push("moderator list"); }
    if (isAdmin) {
      try {
        setCategories(await call<{ id: string; label: string }[]>(
          "categories", { action: "list" }));
      } catch { failures.push("category list"); }
    }
    setTeamError(failures.length
      ? `Could not load ${failures.join(" and ")} — moderator assignment may be incomplete.`
      : "");
  }, [isAdmin]);
  useEffect(() => { void loadTeam(); }, [loadTeam]);
  const [result, setResult] = useState<MemberListResult | null>(null);
  const [detail, setDetail] = useState<MemberDetail | null>(null);
  const [detailTab, setDetailTab] = useState("profile");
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
    setDetailTab("profile");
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

  const closeDetail = () => {
    setReason("");
    setGranting(false);
    onSelect("");
  };

  // Raising a team role to Editor/Admin is confirmed first; lowering
  // or returning to Member applies directly. Cancel = no API call
  // and the select returns to the current role.
  const setTeamRole = async (role: string, el: HTMLSelectElement) => {
    if (!detail) return;
    const current = detail.role ?? "member";
    if (role === current) return;
    if ((role === "editor" || role === "admin")
      && (TEAM_RANK[role] ?? 0) > (TEAM_RANK[current] ?? 0)) {
      el.value = current;
      const label = TEAM_ROLE_LABEL[role];
      const ok = await ask({
        title: `Make ${detail.display_name || detail.email || "this member"} ${label}?`,
        body: role === "editor"
          ? "Editors can manage classroom content (courses, modules, lessons). "
            + "You can lower the role again any time."
          : "Admins can manage members, moderation and community settings. "
            + "Owner-only actions stay with the owner. You can lower the role again any time.",
        confirmLabel: `Make ${label}`,
      });
      if (!ok) return;
    }
    await act(
      { action: "set-role", user_id: detail.user_id, role, reason: reason || undefined },
      "Team role updated.",
    );
    setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
  };

  const assignTier = async (userId: string, slot: string, current?: string, name?: string) => {
    if (slot === current) return;
    // Guard instant-apply select (audit C10): confirm before changing a tier.
    if (!(await ask({
      title: `Change tier for ${name || "this member"}?`,
      body: slot === "standard"
        ? `${TIER_LABELS[current as keyof typeof TIER_LABELS] ?? current} → Standard. All paid access is revoked immediately.`
        : `Grant ${TIER_LABELS[slot as keyof typeof TIER_LABELS] ?? slot} for ${grantDurationLabel}. One active plan: same plan extends, upgrade converts remaining value to credit days, a lower plan is scheduled after the current expiry. Use Revoke plan to reset now.`,
      confirmLabel: "Change tier",
    }))) {
      void load(); // reset the select to the real value
      return;
    }
    setBusy(`tier:${userId}`);
    try {
      await call("tiers", { action: "assign", user_id: userId, slot, duration_days: grantDurationDays });
      notify(slot === "standard" ? "Tier reset to Standard." : `${TIER_LABELS[slot as keyof typeof TIER_LABELS]} granted for ${grantDurationLabel}.`);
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

  const bulk = async (action: string, label: string, danger = false, confirmed = false) => {
    if (!selectedCount) return;
    if (!confirmed && !(await ask({
      title: `${label} ${selectedCount} member${selectedCount === 1 ? "" : "s"}?`,
      body: action === "remove"
        ? "Their memberships and tiers are deleted. They may join again later as new Standard members. Use Ban to block them instead."
        : action === "ban"
          ? "They keep their accounts but cannot post, comment, use tier access, or rejoin until unbanned."
          : "This applies immediately to every selected member.",
      confirmLabel: label,
      danger,
    }))) return;
    setBusy(`bulk:${action}`);
    try {
      const out = await call<{ count: number }>("members", {
        action: "bulk", hide_content: hideContent,
        reason: reason || undefined,
        ban_days: action === "ban" ? (banDays === "permanent" ? null : Number(banDays)) : undefined,
        bulk_action: action,
        slot: action === "tier" ? bulkTier : undefined,
        duration_days: action === "tier" ? grantDurationDays : undefined,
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

  // Grant picker (Stage 8): list every course, pick one, click Grant.
  // No search box unless the catalogue is large (>20). Cached read.
  const openGrant = async () => {
    setGranting(true);
    setGrantPick("");
    setCourseSearch("");
    if (allCourses) return;
    try {
      const out = await callCached<{ courses: CourseRow[]; total: number }>(
        "courses:all", "classroom",
        { action: "list-admin", page: 1, page_size: 100 },
      );
      setAllCourses(out.courses);
    } catch { setAllCourses([]); }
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
      setGrantPick("");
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
      body: "Every member matching the current filter is exported, including emails. Owner/admin only; this export is written to the audit log with your name.",
      confirmLabel: "Export CSV",
    }))) return;
    setBusy("export");
    try {
      const { csv, count } = await call<{ csv: string; count: number }>("members", {
        action: "export",
        reason: reason || undefined,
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
  const activeFilters = [
    tier ? TIER_LABELS[tier as keyof typeof TIER_LABELS] ?? tier : "",
    status ? status[0].toUpperCase() + status.slice(1) : "",
    sort !== "newest" ? (sort === "oldest" ? "Oldest first" : "Name") : "",
  ].filter(Boolean);

  return (
    <div className="cm-card sec-members">
      {dialog}
      <SectionHeader title={<>Members{result ? <span className="cm-muted"> ({result.total})</span> : ""}</>} />
      <div className="cm-filters cm-members-search">
        <input
          placeholder="Search name or email"
          aria-label="Search name or email"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
        />
      </div>
      <div className="cm-filter-details">
      <Disclosure title="Filters"
        hint={activeFilters.length ? activeFilters.join(" · ") : undefined}>
      <div className="cm-filters">
        <select value={tier} aria-label="Filter by tier" onChange={(e) => { setTier(e.target.value); setPage(1); }}>
          <option value="">All tiers</option>
          {TIER_SLOTS.map((slot) => (
            <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
          ))}
        </select>
        <select value={status} aria-label="Filter by status" onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="banned">Banned</option>
        </select>
        <select value={sort} aria-label="Sort members" onChange={(e) => setSort(e.target.value)}>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="name">Name</option>
        </select>
        {canExport
          ? <button type="button" className="cm-secondary" disabled={!!busy || !result?.total} onClick={() => void exportCsv()}>Export CSV{result ? ` (${result.total})` : ""}</button>
          : <span className="cm-muted" title="Export contains member emails">Export is owner/admin only</span>}
      </div>
      </Disclosure>
      </div>
      {error && <p className="cm-error">{error}</p>}
      {teamError && <p className="cm-error">{teamError}{" "}
        <button type="button" className="cm-ghost" onClick={() => void loadTeam()}>Retry</button></p>}
      {!isOwner && <p className="cm-muted">Tier grants are owner-only — you can moderate members, but changing paid access needs the community owner.</p>}
      {selectedCount > 0 && (
        <div className="cm-bulkbar">
          <strong>{selectedCount} selected</strong>
          {!allFiltered && result && result.total > checked.size && (
            <button type="button" className="cm-ghost" onClick={() => setAllFiltered(true)}>
              Select all {result.total} filtered
            </button>
          )}
          <select value={bulkTier} disabled={!isOwner} onChange={(e) => setBulkTier(e.target.value)} aria-label="Bulk tier">
            {TIER_SLOTS.map((slot) => (
              <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
            ))}
          </select>
          <button type="button" className="cm-secondary" disabled={!!busy || !isOwner}
            title={!isOwner ? "Owner only" : undefined}
            onClick={() => void bulk("tier", bulkTier === "standard"
              ? "Reset tier to Standard for"
              : `Grant ${TIER_LABELS[bulkTier as keyof typeof TIER_LABELS]} (${grantDurationLabel}) to`)}>
            Apply tier
          </button>
          <button type="button" className="cm-secondary" disabled={!!busy} onClick={() => void bulk("trust", "Trust")}>Trust</button>
          <button type="button" className="cm-secondary" disabled={!!busy} onClick={() => void bulk("untrust", "Remove trust from")}>Untrust</button>
          <button type="button" className="cm-danger" disabled={!!busy}
            onClick={() => { setRemoveMode("remove"); setRemoving({ bulk: true }); }}>Remove…</button>
          <button type="button" className="cm-ghost" onClick={() => { setChecked(new Set()); setAllFiltered(false); }}>Clear</button>
        </div>
      )}
      <>
      {loading && !result && <Skeleton label="Loading members…" />}
      {result && result.members.length === 0 && (
        <EmptyState>No members match.</EmptyState>
      )}
      {result && result.members.length > 0 && (
        <div className="cm-table-wrap">
        <table className="cm-members-table">
          <thead>
            <tr>
              <th><input type="checkbox" className="cm-row-check" aria-label="Select page"
                checked={result.members.length > 0 && result.members.every((m) => checked.has(m.user_id))}
                onChange={(e) => { setAllFiltered(false); setChecked(e.target.checked ? new Set(result.members.map((m) => m.user_id)) : new Set()); }} /></th>
              <th>Name</th><th>Email</th><th>Status</th><th>Tier</th><th>Trusted</th><th>Joined</th><th />
            </tr>
          </thead>
          <tbody>
            {result.members.map((m) => (
              <tr key={m.user_id} className={`cm-clickable${m.user_id === selection ? " cm-row--selected" : ""}`}
                onClick={() => onSelect(m.user_id)}>
                <td className="cm-members-check" data-label="" onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" className="cm-row-check" aria-label={`Select ${m.display_name || m.email}`}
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
                <td data-label="Name">{m.display_name || "—"}{m.is_owner ? " 👑 Owner" : teamRoleLabel(m.role) ? ` (${teamRoleLabel(m.role)})` : ""}</td>
                <td data-label="Email">{m.email || "—"}</td>
                <td data-label="Status"><Badge variant={statusVariant(m.status)}>{m.status}</Badge></td>
                <td data-label="Tier">
                  <select value={m.tier} disabled={!!busy || !isOwner} title={!isOwner ? "Tier changes are owner-only" : undefined} onClick={(e) => e.stopPropagation()} aria-label={`Tier for ${m.display_name || m.email}`} onChange={(e) => void assignTier(m.user_id, e.target.value, m.tier, m.display_name || m.email)}>
                    {TIER_SLOTS.map((slot) => (
                      <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
                    ))}
                  </select>
                </td>
                <td data-label="Trusted">{m.trusted ? <Badge variant="sage">Trusted</Badge> : "—"}</td>
                <td data-label="Joined">{longDate(m.joined_at)}</td>
                <td data-label="">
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
          <button type="button" className="cm-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">‹</button>
          <span> Page {page} of {totalPages} </span>
          <button type="button" className="cm-ghost" disabled={page >= totalPages} onClick={() => setPage(page + 1)} aria-label="Next page">›</button>
        </p>
      )}
        </>
      {detail && (
        <SidePanel title={detail.display_name || detail.email || "Member"} onClose={closeDetail}>
          <div>
            <h3>
              {detail.display_name || detail.email || "Member"}{" "}
              <Badge variant={statusVariant(detail.status)}>{detail.status}</Badge>
              <Badge variant={tierVariant(detail.tier)}>{TIER_LABELS[detail.tier as keyof typeof TIER_LABELS] ?? detail.tier}</Badge>
              {detail.trusted ? <Badge variant="sage">Trusted</Badge> : null}
              {detail.is_owner ? <Badge variant="sage">Owner</Badge> : teamRoleLabel(detail.role) ? <Badge variant="muted">{teamRoleLabel(detail.role)}</Badge> : null}
            </h3>
            <p className="cm-muted" style={{ marginTop: 4 }}>
              {detail.email} · joined {longDate(detail.joined_at)}{detail.tier!=='standard' ? detail.tier_expires_at ? ` · ${detail.tier} until ${longDate(detail.tier_expires_at)}` : ` · Lifetime ${detail.tier}` : ' · Standard'}{detail.pending_tier ? ` · then ${detail.pending_tier} from ${longDate(detail.pending_starts_at!)}` : ''}
              {" · "}{detail.post_count} posts · {detail.comment_count} comments · {detail.lessons_done} lessons done
            </p>

            <WindowTabs
              tabs={[["profile", "Profile & tier"], ["moderation", "Moderation"], ["access", "Access"]]}
              active={detailTab} onChange={setDetailTab} />
            {detailTab === "profile" && (
              <>
            <h4>Team role</h4>
            <div className="cm-actions">
              <select value={detail.is_owner ? "owner" : (detail.role ?? "member")}
                disabled={!!busy || !isOwner || !!detail.is_owner}
                title={!isOwner ? "Team roles are owner-only" : undefined}
                aria-label="Team role"
                onChange={(e) => {
                  const el = e.currentTarget;
                  void setTeamRole(e.target.value, el);
                }}>
                {detail.is_owner && <option value="owner">Owner</option>}
                <option value="member">Member</option>
                <option value="staff">Staff</option>
                <option value="editor">Editor (classroom)</option>
                <option value="admin">Admin</option>
              </select>
            </div>

            <h4>Tier &amp; trust</h4>
            <div className="cm-actions">
              <select value={detail.tier} disabled={!!busy || !isOwner} title={!isOwner ? "Tier changes are owner-only" : undefined} aria-label="Member tier"
                onChange={(e) => void assignTier(detail.user_id, e.target.value, detail.tier, detail.display_name || detail.email)}>
                {TIER_SLOTS.map((slot) => (
                  <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
                ))}
              </select>
              <select value={grantDuration} disabled={!!busy} aria-label="Grant duration"
                onChange={(e) => setGrantDuration(e.target.value)}>
                <option value="30">30 days</option>
                <option value="365">365 days</option>
                <option value="lifetime">Lifetime</option>
              </select>
              <button type="button" className="cm-secondary" disabled={!!busy}
                onClick={() => void act(
                  { action: "trusted", user_id: detail.user_id, trusted: !detail.trusted, reason: reason || undefined },
                  detail.trusted ? "Trust removed." : "Member trusted.",
                )}>
                {detail.trusted ? "Remove trust" : "Trust member"}
              </button>
              {detail.tier !== "standard" && (
                <button type="button" className="cm-danger" disabled={!!busy || !isOwner}
                  title={!isOwner ? "Owner only" : undefined} onClick={async () => {
                    if (!(await ask({title:"Revoke paid access?",body:"Tier returns to Standard immediately (refund is manual).",confirmLabel:"Revoke access",danger:true}))) return;
                    try {
                      await call("tiers",{action:"revoke-tier",user_id:detail.user_id});
                      notify("Access revoked.");
                      setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
                      void load();
                    } catch (e) {
                      const m = e instanceof Error ? e.message : "Could not revoke access.";
                      setError(m); notify(m);
                    }
                  }}>
                  Revoke plan
                </button>
              )}
              {detail.status === "banned" && (
                <button type="button" className="cm-secondary" disabled={!!busy}
                  onClick={() => void act({ action: "status", user_id: detail.user_id, status: "active" }, "Member unbanned.")}>
                  Unban
                </button>
              )}
            </div>

              </>
            )}
            {detailTab === "moderation" && (
              <>
            {detail.author_history && (
              <p className="cm-muted">History: {detail.author_history.posts_published} published posts · {detail.author_history.comments_published} comments · {detail.author_history.posts_hidden + detail.author_history.comments_hidden} hidden · {detail.author_history.reports_received} reports ({detail.author_history.reports_open} open) · {detail.author_history.sanctions} sanctions ({detail.author_history.warnings} warnings) · {detail.author_history.trusted ? "trusted" : `${detail.author_history.approved_count}/3 approvals`}</p>
            )}
            <h4>Warn / mute / timeout</h4>
            <div className="cm-filters">
              <input placeholder="Reason for sanction / ban / remove (audit log)"
                aria-label="Reason for moderation action"
                value={reason} onChange={(e) => setReason(e.target.value)}
                maxLength={500} style={{ flex: 1 }} />
            </div>
            {(detail.sanctions ?? []).map((sn) => (
              <Row key={sn.id} title={`${sn.kind}${sn.expires_at ? ` until ${longDate(sn.expires_at)}` : ""}`}
                meta={<>{sn.reason} · {dateTime(sn.created_at)}</>}
                actions={<button type="button" className="cm-ghost" disabled={!!busy}
                  onClick={() => void act({ action: "sanction-lift", sanction_id: sn.id, reason: reason || undefined }, "Sanction lifted.")
                    .then(() => call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }).then(setDetail))}>Lift</button>} />
            ))}
            <div className="cm-actions">
              <select value={sanctionKind} aria-label="Sanction kind" onChange={(e) => setSanctionKind(e.target.value as typeof sanctionKind)}>
                <option value="warn">Warn (record only)</option>
                <option value="mute">Mute (no post/comment)</option>
                <option value="timeout">Timeout (no post/comment/like/quest)</option>
              </select>
              {sanctionKind !== "warn" && (
                <select value={sanctionHours} aria-label="Sanction duration" onChange={(e) => setSanctionHours(e.target.value)}>
                  <option value="1">1 hour</option><option value="24">24 hours</option><option value="168">7 days</option>
                </select>
              )}
              <button type="button" className="cm-secondary" disabled={!!busy || !reason.trim()}
                title={!reason.trim() ? "Write a reason above first" : undefined}
                onClick={async () => {
                  await act({ action: "sanction", user_id: detail.user_id, sanction_kind: sanctionKind,
                    duration_hours: sanctionKind === "warn" ? null : Number(sanctionHours), reason },
                    sanctionKind === "warn" ? "Warning recorded." : sanctionKind === "mute" ? "Member muted." : "Member on timeout.");
                  setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
                }}>
                {sanctionKind === "warn" ? "Warn" : sanctionKind === "mute" ? "Mute" : "Timeout"}
              </button>
            </div>
            <h4>Moderator assignment</h4>
            {teamError && <p className="cm-error">{teamError}{" "}
              <button type="button" className="cm-ghost" onClick={() => void loadTeam()}>Retry</button></p>}
            <p className="cm-muted">
              {(detail.moderator_categories ?? []).length
                ? `Moderator for: ${(detail.moderator_categories ?? []).map((c) => c === "" ? "all categories (global)" : (categories.find((x) => x.id === c)?.label ?? c)).join(", ")}`
                : "Not a moderator."}
              {!isAdmin && " Only an admin or the owner can change assignments."}
            </p>
            {isAdmin && (
              <div className="cm-actions">
                <select value={modCategory} aria-label="Moderator scope" onChange={(e) => setModCategory(e.target.value)}>
                  <option value="">All categories (global)</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.label} only</option>)}
                </select>
                <button type="button" className="cm-secondary" disabled={!!busy}
                  onClick={async () => {
                    try {
                      const r = await call<{ moderators: typeof moderators }>("members",
                        { action: "moderator", user_id: detail.user_id, category_id: modCategory, assign: true, reason: reason || undefined });
                      setModerators(r.moderators); notify("Moderator assigned.");
                      setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
                    } catch (e) {
                      const m = e instanceof Error ? e.message : "Could not assign moderator.";
                      setError(m); notify(m);
                    }
                  }}>Assign moderator</button>
                {(detail.moderator_categories ?? []).map((c) => (
                  <button key={c || "global"} type="button" className="cm-ghost" disabled={!!busy}
                    onClick={async () => {
                      try {
                        const r = await call<{ moderators: typeof moderators }>("members",
                          { action: "moderator", user_id: detail.user_id, category_id: c, assign: false, reason: reason || undefined });
                        setModerators(r.moderators); notify("Moderator removed.");
                        setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
                      } catch (e) {
                        const m = e instanceof Error ? e.message : "Could not remove moderator.";
                        setError(m); notify(m);
                      }
                    }}>Remove {c === "" ? "global" : (categories.find((x) => x.id === c)?.label ?? c)}</button>
                ))}
              </div>
            )}
            {moderators.length > 0 && (
              <p className="cm-muted">Team: {moderators.map((m) => `${m.display_name || m.user_id} (${m.category_id ? m.category_label || m.category_id : "global"})`).join(" · ")}</p>
            )}

            <div className="cm-danger-zone">
            <h4>Danger zone</h4>
            <p className="cm-muted">
              Remove this member from the community. You choose in the next step
              whether they may join again later or stay blocked.
            </p>
            <div className="cm-actions">
              <button type="button" className="cm-danger" disabled={!!busy}
                onClick={() => { setRemoveMode("remove"); setRemoving({ bulk: false }); }}>
                Remove member…
              </button>
            </div>
            </div>
              </>
            )}
            {detailTab === "access" && (
              <>
            <h4>Course overrides</h4>
            {!isOwner && <p className="cm-muted">Overrides grant paid access for free — owner-only.</p>}
            {granting ? (
              <div>
                <p className="cm-muted">Pick a course to grant this member, then click Grant access.</p>
                {allCourses && allCourses.length > 20 && (
                  <div className="cm-filters">
                    <input placeholder="Filter courses…" value={courseSearch} autoFocus
                      aria-label="Filter courses"
                      onChange={(e) => setCourseSearch(e.target.value)} />
                  </div>
                )}
                {allCourses === null && <p className="cm-muted">Loading courses…</p>}
                {allCourses !== null && allCourses.length === 0 && (
                  <EmptyState>No courses yet. Create one in the Classroom tab first.</EmptyState>
                )}
                <div className="cm-picklist" role="radiogroup" aria-label="Course to grant">
                  {(allCourses ?? [])
                    .filter((c) => !courseSearch.trim() ||
                      c.title.toLowerCase().includes(courseSearch.trim().toLowerCase()))
                    .map((c) => {
                      const already = detail.overrides.some((o) => o.resource_id === c.id) ||
                        tierRank(detail.tier) >= tierRank(tierSlotForGate(c.gate_tier));
                      return (
                        <label key={c.id}
                          className={`cm-pickrow${grantPick === c.id ? " cm-pickrow--on" : ""}${already ? " cm-pickrow--off" : ""}`}>
                          <input type="radio" name="grant-course" value={c.id}
                            checked={grantPick === c.id} disabled={already || !!busy}
                            onChange={() => setGrantPick(c.id)} />
                          <span className="cm-pickrow-title">{c.title}</span>
                          <Badge variant={tierVariant(tierSlotForGate(c.gate_tier))}>{TIER_LABELS[tierSlotForGate(c.gate_tier)]}</Badge>
                          {c.status !== "published" && <Badge variant="muted">{c.status}</Badge>}
                          <span className="cm-muted">{already ? "Already has access" : `${c.lesson_count} lessons`}</span>
                        </label>
                      );
                    })}
                </div>
                <div className="cm-actions">
                  <button type="button" disabled={!grantPick || !!busy || !isOwner} title={!isOwner ? "Owner only" : undefined}
                    onClick={() => {
                      const c = (allCourses ?? []).find((x) => x.id === grantPick);
                      if (c) void setOverride(c.id, true, c.title);
                    }}>
                    Grant access
                  </button>
                  <button type="button" className="cm-ghost" onClick={() => setGranting(false)}>
                    Back to overrides
                  </button>
                </div>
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
                      <button type="button" className="cm-ghost" disabled={!!busy || !isOwner} title={!isOwner ? "Owner only" : undefined}
                        onClick={() => void setOverride(o.resource_id, false)}>
                        Revoke
                      </button>
                    )}
                  />
                ))}
                <div className="cm-actions">
                  <button type="button" className="cm-secondary" disabled={!!busy || !isOwner} title={!isOwner ? "Owner only" : undefined}
                    onClick={() => void openGrant()}>
                    Grant course access
                  </button>
                </div>
              </div>
            )}

              </>
            )}
          </div>
        </SidePanel>
      )}

      {removing && (
        <dialog ref={removeDialogRef} className="cm-dialog cm-sheet" aria-label="Remove member">
            <h3>{removing.bulk
              ? `Remove ${selectedCount} member${selectedCount === 1 ? "" : "s"}?`
              : `Remove ${detail?.display_name || detail?.email || "this member"}?`}</h3>
            <label className={`cm-pickrow${removeMode === "remove" ? " cm-pickrow--on" : ""}`}>
              <input type="radio" name="remove-mode" checked={removeMode === "remove"}
                onChange={() => setRemoveMode("remove")} />
              <span>
                <strong>Remove</strong>
                <span className="cm-pickrow-sub">Membership and tier are deleted. They may join again later as a new Standard member.</span>
              </span>
            </label>
            <label className={`cm-pickrow${removeMode === "ban" ? " cm-pickrow--on" : ""}`}>
              <input type="radio" name="remove-mode" checked={removeMode === "ban"}
                onChange={() => setRemoveMode("ban")} />
              <span>
                <strong>Ban</strong>
                <span className="cm-pickrow-sub">Blocked: no posting, commenting, tier access, or rejoining until you unban.</span>
              </span>
            </label>
            {removeMode === "ban" && (
              <label className="cm-pickrow"><span><strong>Ban duration</strong>
                <span className="cm-pickrow-sub">Moderators: max 7 days, reason required. Staff may ban members permanently; team only by the owner.</span></span>
                <select value={banDays} aria-label="Ban duration" onChange={(e) => setBanDays(e.target.value)}>
                  <option value="1">1 day</option><option value="7">7 days</option>
                  {canBanPermanent && <option value="30">30 days</option>}
                  {canBanPermanent && <option value="permanent">Permanent</option>}
                </select>
              </label>
            )}
            <label className="cm-pickrow">
              <input type="checkbox" checked={hideContent}
                onChange={(e) => setHideContent(e.target.checked)} />
              <span>
                <strong>Also hide their posts and comments</strong>
                <span className="cm-pickrow-sub">Recommended for spam. Hidden content can be approved back from the moderation queue.</span>
              </span>
            </label>
            <div className="cm-filters">
              <input placeholder="Reason (audit log)" aria-label="Reason for remove or ban"
                value={reason} onChange={(e) => setReason(e.target.value)}
                maxLength={500} style={{ flex: 1 }} />
            </div>
            <div className="cm-actions">
              <button type="button" className="cm-danger-solid" disabled={!!busy}
                onClick={() => {
                  const mode = removeMode;
                  const isBulk = removing.bulk;
                  setRemoving(null);
                  // bulk()/act() read `reason` synchronously above the
                  // first await, so clearing after dispatch is safe.
                  queueMicrotask(() => setReason(""));
                  if (isBulk) void bulk(mode, mode === "ban" ? "Ban" : "Remove", true, true);
                  else if (detail) void act(
                    { action: "status", user_id: detail.user_id, status: mode === "ban" ? "banned" : "removed", hide_content: hideContent,
                      reason: reason || undefined,
                      ban_days: mode === "ban" ? (banDays === "permanent" ? null : Number(banDays)) : undefined },
                    mode === "ban" ? "Member banned." : "Member removed.",
                  );
                }}>
                {removeMode === "ban" ? "Ban" : "Remove"}
              </button>
              <button type="button" className="cm-ghost" autoFocus onClick={() => { setRemoving(null); setReason(""); }}>Cancel</button>
            </div>
        </dialog>
      )}
    </div>
  );
}
