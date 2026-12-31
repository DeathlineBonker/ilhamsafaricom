// Members tab (Admin Depth A): search, filter, sort, pagination, detail,
// tier/trusted/status actions, CSV export. Loads only when the tab opens.
import { useCallback, useEffect, useRef, useState } from "react";
import { longDate, dateTime } from "../../../../src/lib/format";
import { call } from "./api";
import {
  MEMBERSHIP_ROLES, TIER_LABELS, TIER_SLOTS, tierSlotForGate,
} from "../rules";
import type { MembershipRole } from "../identity";
import type { CourseRow, MemberDetail, MemberListResult } from "../rules";
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import { Input } from "../../../../src/components/ui/input";
import { Label } from "../../../../src/components/ui/label";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "../../../../src/components/ui/table";
import { choiceDialog, confirmDialog } from "../confirm-dialog";
import { replaceUrl } from "../url-state";
import {
  Badge, DecisionDialog, Disclosure, EmptyState, ErrorAlert, Row,
  SectionHeader, SidePanel, Skeleton, WindowTabs, actionsClass,
  bulkBarClass, checkInputClass, dangerZoneClass, filtersClass,
  formatNumber, mutedClass, pagerClass, pickRowClass, statusVariant,
  tierVariant,
} from "./window";

/** Honest display label from the membership role; never drives a
 *  decision. Label, rank and options derive from MEMBERSHIP_ROLES
 *  (rules.ts, the one owner) — no local copy. Legacy rows may
 *  still carry role "admin"; they read as Editor, never Admin.
 *  Show/hide decisions come from summary.capabilities via props. */
const teamRoleValue = (role: string | undefined): MembershipRole =>
  role === "admin" ? "editor"
    : (MEMBERSHIP_ROLES as readonly string[]).includes(role ?? "")
      ? role as MembershipRole : "member";
const teamRoleLabel = (role: string | undefined): string | null => {
  const value = teamRoleValue(role);
  return value === "member" ? null
    : value === "moderator" ? "Team moderator"
    : value.charAt(0).toUpperCase() + value.slice(1);
};
const teamRank = (role: string): number =>
  MEMBERSHIP_ROLES.indexOf(teamRoleValue(role));

export function MembersTab({ notify, selection, onSelect, onDirtyChange, isOwner = false, isAdmin = false, canExport = false, canBanPermanent = false, active = true }: {
  notify: (msg: string) => void;
  isOwner?: boolean;
  isAdmin?: boolean;
  canExport?: boolean;
  /** Staff+ may ban members permanently (Kontrak D §9.3); moderators max 7 days. */
  canBanPermanent?: boolean;
  selection: string;
  onSelect: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  /** Keep-alive tab is visible again (Batch N stale refetch). */
  active?: boolean;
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
  // Grant picker pages/searches on the server (classroom list-admin
  // search) — no silent 100-course cap (pagination phase 3).
  const [grantCourses, setGrantCourses] = useState<CourseRow[] | null>(null);
  const [grantTotal, setGrantTotal] = useState(0);
  const [grantPage, setGrantPage] = useState(1);
  const grantSeq = useRef(0);
  const [grantPick, setGrantPick] = useState("");
  // One Remove action, choice inside the dialog (Stage 8): remove vs ban
  // was two confusing buttons. target: single member or bulk selection.
  const [removing, setRemoving] = useState<null | { bulk: boolean }>(null);
  // Remove/ban decision dialog: window DecisionDialog above the
  // SidePanel; Escape/backdrop cancel, one press closes only it.
  const [removeMode, setRemoveMode] = useState<"remove" | "ban">("remove");
  const [hideContent, setHideContent] = useState(true);
  // Reason per action (Fase 1 satu pintu): each control reads its
  // own field, so an audit reason typed for one action can never
  // ride along on another. `reason` is moderation/remove only.
  const [reason, setReason] = useState("");
  const [tierReason, setTierReason] = useState("");
  const [profileReason, setProfileReason] = useState("");
  const [bulkReason, setBulkReason] = useState("");
  const [exportReason, setExportReason] = useState("");
  // Bumped to reset the sidebar tier select after cancel/failure
  // (controlled value = detail.tier does not repaint the DOM).
  const [tierSelectKey, setTierSelectKey] = useState(0);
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
  const ask = confirmDialog;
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
    replaceUrl(qs ? `${base}?${qs}` : base);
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

  // Stale-response guard (search abort equivalent: call() takes no
  // AbortSignal, so only the latest request may write state).
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++loadSeq.current;
    setLoading(true);
    try {
      const out = await call<MemberListResult>("members", query());
      if (loadSeq.current !== mine) return;
      setResult(out);
      setError("");
      // Server clamps page: adopt it so a deep link ?page=999 lands
      // on the real last page in state + URL, never an empty list.
      if (out.page && out.page !== page) setPage(out.page);
    } catch (e) {
      if (loadSeq.current === mine)
        setError(e instanceof Error ? e.message : "Could not load members.");
    } finally {
      if (loadSeq.current === mine) setLoading(false);
    }
  }, [query, page]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), search ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [load, search]);

  const detailSeq = useRef(0);
  const loadDetail = useCallback(async (userId: string) => {
    const mine = ++detailSeq.current;
    try {
      const row = await call<MemberDetail | null>(
        "members", { action: "detail", user_id: userId });
      if (detailSeq.current === mine) setDetail(row);
    } catch {
      if (detailSeq.current === mine) setError("Could not load member.");
    }
  }, []);
  useEffect(() => {
    setDetailTab("profile");
    if (!selection) { detailSeq.current++; setDetail(null); return; }
    // Batch N: always refetch on selection — a cached detail from
    // an earlier visit/action is stale, never the answer.
    void loadDetail(selection);
  }, [selection, loadDetail]);
  // Batch N keep-alive: returning refetches list, team and the open
  // member detail instead of showing stale data.
  const wasActive = useRef(active);
  useEffect(() => {
    const returned = active && !wasActive.current;
    wasActive.current = active;
    if (!returned) return;
    void load(); void loadTeam();
    if (selection) void loadDetail(selection);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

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
    setTierReason("");
    setProfileReason("");
    setGranting(false);
    onSelect("");
  };

  // Raising a team role to Editor is confirmed first; lowering
  // or returning to Member applies directly. Cancel = no API call
  // and the select returns to the current role.
  const setTeamRole = async (role: string, el: HTMLSelectElement) => {
    if (!detail) return;
    const current = teamRoleValue(detail.role);
    if (role === current) return;
    if (role === "editor"
      && teamRank(role) > teamRank(current)) {
      el.value = current;
      const label = teamRoleLabel(role);
      const ok = await ask({
        title: `Make ${detail.display_name || detail.email || "this member"} ${label}?`,
        body: "Editors manage classroom, quests, calendar and content. Lower any time.",
        confirmLabel: `Make ${label}`,
      });
      if (!ok) return;
    }
    await act(
      { action: "set-role", user_id: detail.user_id, role, reason: profileReason || undefined },
      "Team role updated.",
    );
    setProfileReason("");
    setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
  };

  // Tier changes live ONLY in the sidebar (Fase 1 satu pintu):
  // the table shows a badge, there is no separate Revoke button.
  // Standard is one explicit choice — scheduled at expiry or end
  // paid access now — and the mode is always sent; the toast is
  // the server's explanation of the state it actually left.
  const assignTier = async (slot: string) => {
    if (!detail || slot === detail.tier) return;
    const name = detail.display_name || detail.email || "this member";
    const currentLabel = TIER_LABELS[detail.tier as keyof typeof TIER_LABELS] ?? detail.tier;
    const pendingPaid = detail.pending_tier && detail.pending_tier !== "standard"
      ? TIER_LABELS[detail.pending_tier as keyof typeof TIER_LABELS] ?? detail.pending_tier
      : null;
    let mode: "scheduled" | "immediate" = "scheduled";
    if (slot === "standard" && !detail.tier_expires_at) {
      // Lifetime paid plan: no expiry exists to schedule at, so
      // the only honest choice is ending paid access now.
      if (!(await ask({
        title: `End paid access now for ${name}?`,
        body: `Lifetime ${currentLabel} has no expiry, so Standard cannot be scheduled. Ending paid access now forfeits it${pendingPaid ? ` and ends the scheduled ${pendingPaid} plan` : ""}; refund is manual.`,
        confirmLabel: "End paid access now",
        danger: true,
      }))) { setTierSelectKey((k) => k + 1); return; }
      mode = "immediate";
    } else if (slot === "standard") {
      const expiry = longDate(detail.tier_expires_at!);
      const choice = await choiceDialog({
        title: `Move ${name} to Standard?`,
        body: `Standard at expiry (${expiry}) keeps ${currentLabel} paid access until then. End paid access now forfeits the remaining paid time${pendingPaid ? ` and ends the scheduled ${pendingPaid} plan` : ""}; refund is manual.${pendingPaid ? ` Scheduling Standard while the scheduled ${pendingPaid} plan exists is refused by the server so that plan is not lost.` : ""}`,
        confirmLabel: `Standard at expiry (${expiry})`,
        altLabel: "End paid access now",
        altDanger: true,
      });
      if (choice === "cancel") { setTierSelectKey((k) => k + 1); return; }
      mode = choice === "alt" ? "immediate" : "scheduled";
    } else if (!(await ask({
      title: `Change tier for ${name}?`,
      body: `Grant ${TIER_LABELS[slot as keyof typeof TIER_LABELS] ?? slot} for ${grantDurationLabel}. Same plan extends; upgrade converts remainder to credit; downgrade starts at expiry. If this would drop a scheduled paid plan, the server refuses and explains instead of overwriting it.`,
      confirmLabel: "Change tier",
    }))) { setTierSelectKey((k) => k + 1); return; }
    setBusy(`tier:${detail.user_id}`);
    try {
      const out = await call<{ explanation: string }>("tiers", {
        action: "assign", user_id: detail.user_id, slot,
        duration_days: grantDurationDays, mode,
        reason: tierReason || undefined,
      });
      notify(out.explanation);
      setTierReason("");
      setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Assign failed.");
      setTierSelectKey((k) => k + 1);
    } finally {
      setBusy("");
    }
  };

  const selectedCount = allFiltered ? (result?.total ?? 0) : checked.size;

  const bulk = async (action: string, label: string, danger = false, confirmed = false, reasonOverride?: string) => {
    if (!selectedCount) return;
    // Bulk Standard = the same explicit choice as the sidebar
    // (Fase 2): scheduled at each expiry, or end paid access now.
    // The mode is always sent; the server refuses bulk Standard
    // without it instead of silently revoking immediately.
    let bulkMode: "scheduled" | "immediate" | undefined;
    if (action === "tier" && bulkTier === "standard" && !confirmed) {
      const choice = await choiceDialog({
        title: `Move ${selectedCount} member${selectedCount === 1 ? "" : "s"} to Standard?`,
        body: "Standard at expiry keeps each member's paid access until their own plan ends (members with a scheduled paid plan or lifetime access are refused per member and reported). End paid access now forfeits remaining paid time and any scheduled paid plan for every selected member; refund is manual.",
        confirmLabel: "Standard at expiry",
        altLabel: "End paid access now",
        altDanger: true,
      });
      if (choice === "cancel") return;
      bulkMode = choice === "alt" ? "immediate" : "scheduled";
      confirmed = true;
    }
    if (!confirmed && !(await ask({
      title: `${label} ${selectedCount} member${selectedCount === 1 ? "" : "s"}?`,
      body: action === "remove"
        ? "Their memberships and tiers are deleted. They may join again later as new Standard members. Use Ban to block them instead."
        : action === "ban"
          ? "They keep their accounts but cannot post, comment, use tier access, or rejoin until unbanned."
          : action === "trust"
            ? "Their queued posts and comments are approved; future posts publish immediately."
            : action === "untrust"
              ? "Future posts may wait for approval again. Published content stays published."
              : "This applies immediately to every selected member.",
      confirmLabel: label,
      danger,
    }))) return;
    setBusy(`bulk:${action}`);
    try {
      const out = await call<{ count: number; failed?: number;
        results?: { user_id: string; ok: boolean; error?: string }[] }>("members", {
        action: "bulk", hide_content: hideContent,
        reason: (reasonOverride ?? bulkReason) || undefined,
        ban_days: action === "ban" ? (banDays === "permanent" ? null : Number(banDays)) : undefined,
        bulk_action: action,
        slot: action === "tier" ? bulkTier : undefined,
        mode: bulkMode,
        duration_days: action === "tier" ? grantDurationDays : undefined,
        ids: allFiltered ? undefined : [...checked],
        all_filtered: allFiltered || undefined,
        ...filter(),
      });
      const firstFailure = out.results?.find((r) => !r.ok);
      notify(out.failed
        ? `${label}: ${out.count} updated, ${out.failed} refused${firstFailure?.error ? ` — ${firstFailure.error}` : ""}`
        : `${label}: ${out.count} member${out.count === 1 ? "" : "s"} updated.`);
      setBulkReason("");
      setChecked(new Set());
      setAllFiltered(false);
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Bulk action failed.");
    } finally {
      setBusy("");
    }
  };

  // Grant picker: server search + paging via classroom list-admin
  // (search forwarded by manage-routes). Every course is reachable:
  // search narrows, "Show more courses" appends the next page.
  const loadGrantCourses = useCallback(async (search: string, page: number) => {
    const mine = ++grantSeq.current;
    try {
      const out = await call<{ courses: CourseRow[]; total: number; page: number }>(
        "classroom",
        { action: "list-admin", search: search.trim() || undefined, page, page_size: 25,
          // Server gate answer for this member (member_has_access).
          user_id: detail?.user_id },
      );
      if (grantSeq.current !== mine) return;
      setGrantTotal(out.total);
      setGrantPage(out.page);
      setGrantCourses((prev) => page > 1 && prev
        ? [...prev, ...out.courses.filter((c) => !prev.some((x) => x.id === c.id))]
        : out.courses);
    } catch (e) {
      if (grantSeq.current === mine)
        setError(e instanceof Error ? e.message : "Could not load courses.");
    }
  }, [detail?.user_id]);
  const openGrant = () => {
    setGranting(true);
    setGrantPick("");
    setCourseSearch("");
    setGrantCourses(null);
    void loadGrantCourses("", 1);
  };
  useEffect(() => {
    if (!granting) return;
    const t = window.setTimeout(() => void loadGrantCourses(courseSearch, 1), 300);
    return () => window.clearTimeout(t);
    // openGrant already loaded page 1 for the empty search.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseSearch, granting]);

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
      body: "Filtered members, incl. emails. Logged in audit with your name.",
      confirmLabel: "Export CSV",
    }))) return;
    setBusy("export");
    try {
      const { csv, count } = await call<{ csv: string; count: number }>("members", {
        action: "export",
        reason: exportReason || undefined,
        ...filter(),
      });
      setExportReason("");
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
    <Card>
      <SectionHeader title={<>Members{result ? <span className={mutedClass}> ({formatNumber(result.total)})</span> : ""}{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Label htmlFor="members-search">Search</Label>
        <Input
          id="members-search"
          placeholder="Search name or email"
          className="min-w-56 flex-1"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
        />
      </div>
      <div className="mt-3">
      <Disclosure title="Filters"
        hint={activeFilters.length ? activeFilters.join(" · ") : undefined}>
      <div className={filtersClass}>
        <Label htmlFor="members-filter-tier">Tier</Label>
        <NativeSelect id="members-filter-tier" value={tier} onChange={(e) => { setTier(e.target.value); setPage(1); }}>
          <option value="">All tiers</option>
          {TIER_SLOTS.map((slot) => (
            <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
          ))}
        </NativeSelect>
        <Label htmlFor="members-filter-status">Status</Label>
        <NativeSelect id="members-filter-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="banned">Banned</option>
        </NativeSelect>
        <Label htmlFor="members-sort">Sort</Label>
        <NativeSelect id="members-sort" value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }}>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="name">Name</option>
        </NativeSelect>
        {canExport
          ? <>
              <Label htmlFor="members-export-reason">Export reason</Label>
              <Input id="members-export-reason" placeholder="Reason (audit log)"
                value={exportReason} onChange={(e) => setExportReason(e.target.value)}
                maxLength={500} />
              <Button type="button" variant="outline" size="sm" disabled={!!busy || !result?.total} onClick={() => void exportCsv()}>Export CSV{result ? ` (${formatNumber(result.total)})` : ""}</Button>
            </>
          : <Badge variant="muted">Export: owner/admin only</Badge>}
      </div>
      </Disclosure>
      </div>
      {error && !detail && <ErrorAlert>{error}{" "}
        <Button type="button" variant="outline" size="sm"
          onClick={() => void load()}>Retry</Button>
      </ErrorAlert>}
      {teamError && !detail && <ErrorAlert>{teamError}{" "}
        <Button type="button" variant="outline" size="sm" onClick={() => void loadTeam()}>Retry</Button></ErrorAlert>}
      {selectedCount > 0 && (
        <div className={bulkBarClass}>
          <strong>{formatNumber(selectedCount)} selected</strong>
          {!allFiltered && result && result.total > checked.size && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setAllFiltered(true)}>
              Select all {formatNumber(result.total)} filtered
            </Button>
          )}
          <Label htmlFor="members-bulk-tier">Bulk tier</Label>
          <NativeSelect id="members-bulk-tier" value={bulkTier} disabled={!isOwner} onChange={(e) => setBulkTier(e.target.value)}>
            {TIER_SLOTS.map((slot) => (
              <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
            ))}
          </NativeSelect>
          <Button type="button" variant="outline" size="sm" disabled={!!busy || !isOwner}
            title={!isOwner ? "Owner only" : undefined}
            onClick={() => void bulk("tier", bulkTier === "standard"
              ? "Move to Standard"
              : `Grant ${TIER_LABELS[bulkTier as keyof typeof TIER_LABELS]} (${grantDurationLabel}) to`)}>
            Apply tier
          </Button>
          <Label htmlFor="members-bulk-reason">Bulk reason</Label>
          <Input id="members-bulk-reason" placeholder="Reason (audit log)"
            value={bulkReason} onChange={(e) => setBulkReason(e.target.value)}
            maxLength={500} />
          <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => void bulk("trust", "Trust")}>Trust members</Button>
          <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => void bulk("untrust", "Remove trust from")}>Remove trust</Button>
          <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={!!busy}
            onClick={() => { setRemoveMode("remove"); setRemoving({ bulk: true }); }}>Remove…</Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => { setChecked(new Set()); setAllFiltered(false); }}>Clear</Button>
        </div>
      )}
      <>
      {loading && !result && !error && <Skeleton label="Loading members…" />}
      {result && result.members.length === 0 && (
        <EmptyState>No members match.</EmptyState>
      )}
      {result && result.members.length > 0 && (
        <Table data-members-table className="min-w-[680px]">
          <TableHeader>
            <TableRow>
              <TableHead><input type="checkbox" className={checkInputClass} aria-label="Select page"
                checked={result.members.length > 0 && result.members.every((m) => checked.has(m.user_id))}
                onChange={(e) => { setAllFiltered(false); setChecked(e.target.checked ? new Set(result.members.map((m) => m.user_id)) : new Set()); }} /></TableHead>
              <TableHead>Name</TableHead><TableHead>Email</TableHead><TableHead>Status</TableHead><TableHead>Tier</TableHead><TableHead>Trusted</TableHead><TableHead>Joined</TableHead><TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.members.map((m) => (
              <TableRow key={m.user_id} data-state={m.user_id === selection ? "selected" : undefined}
                className="cursor-pointer"
                onClick={() => onSelect(m.user_id)}>
                <TableCell data-label="" onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" className={checkInputClass} aria-label={`Select ${m.display_name || m.email}`}
                    checked={allFiltered || checked.has(m.user_id)}
                    onChange={() => {
                      setAllFiltered(false);
                      setChecked((prev) => {
                        const next = new Set(prev);
                        if (next.has(m.user_id)) next.delete(m.user_id); else next.add(m.user_id);
                        return next;
                      });
                    }} />
                </TableCell>
                <TableCell data-label="Name">{m.display_name || "—"}{m.is_owner ? <> <span title="Owner"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true" style={{ verticalAlign: "-2px" }}><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-1.5 10h-15z" /><path d="M5 21h14" /></svg><span className="sr-only">Owner</span></span></> : teamRoleLabel(m.role) ? <> <Badge variant="muted">{teamRoleLabel(m.role)}</Badge></> : ""}</TableCell>
                <TableCell data-label="Email">{m.email || "—"}</TableCell>
                <TableCell data-label="Status"><Badge variant={statusVariant(m.status)}>{m.status}</Badge></TableCell>
                <TableCell data-label="Tier">
                  {/* Badge only: tier changes happen in the member
                      sidebar, where duration + mode are visible. */}
                  <Badge variant={tierVariant(m.tier)}>{TIER_LABELS[m.tier as keyof typeof TIER_LABELS] ?? m.tier}</Badge>
                </TableCell>
                <TableCell data-label="Trusted">{m.trusted ? <Badge variant="sage">Trusted</Badge> : "—"}</TableCell>
                <TableCell data-label="Joined">{longDate(m.joined_at)}</TableCell>
                <TableCell data-label="">
                  <Button
                    type="button" variant="ghost" size="sm"
                    disabled={!!busy}
                    onClick={(e) => { e.stopPropagation(); onSelect(m.user_id); }}
                  >
                    Manage
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {result && totalPages > 1 && (
        <p className={pagerClass}>
          <Button type="button" variant="ghost" size="sm" disabled={(result.page ?? page) <= 1} onClick={() => setPage((result.page ?? page) - 1)} aria-label="Previous page">‹</Button>
          <span> Page {result.page ?? page} of {totalPages} · {formatNumber(result.total)} members </span>
          <Button type="button" variant="ghost" size="sm" disabled={(result.page ?? page) >= totalPages} onClick={() => setPage((result.page ?? page) + 1)} aria-label="Next page">›</Button>
        </p>
      )}
        </>
      {detail && (
        <SidePanel title={detail.display_name || detail.email || "Member"} onClose={closeDetail}>
          <div>
            {error && <ErrorAlert>{error}</ErrorAlert>}
            <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold">
              {detail.display_name || detail.email || "Member"}{" "}
              <Badge variant={statusVariant(detail.status)}>{detail.status}</Badge>
              <Badge variant={tierVariant(detail.tier)}>{TIER_LABELS[detail.tier as keyof typeof TIER_LABELS] ?? detail.tier}</Badge>
              {detail.trusted ? <Badge variant="sage">Trusted</Badge> : null}
              {detail.is_owner ? <Badge variant="sage">Owner</Badge> : teamRoleLabel(detail.role) ? <Badge variant="muted">{teamRoleLabel(detail.role)}</Badge> : null}
            </h3>
            <p className={mutedClass} style={{ marginTop: 4 }}>
              {detail.email} · joined {longDate(detail.joined_at)}{detail.tier!=='standard' ? detail.tier_expires_at ? ` · ${detail.tier} until ${longDate(detail.tier_expires_at)}` : ` · Lifetime ${detail.tier}` : ' · Standard'}{detail.pending_tier ? ` · then ${detail.pending_tier} from ${longDate(detail.pending_starts_at!)}` : ''}
              {" · "}{formatNumber(detail.post_count)} posts · {formatNumber(detail.comment_count)} comments · {formatNumber(detail.lessons_done)} lessons done
            </p>

            <WindowTabs
              tabs={[["profile", "Profile & tier"], ["moderation", "Moderation"], ["access", "Access"]]}
              active={detailTab} onChange={setDetailTab} />
            {detailTab === "profile" && (
              <>
            <h4 className="mb-2 mt-6 text-sm font-semibold">Team role</h4>
            <p className={mutedClass}>
              Team moderator moderates every category. A category
              moderator (Moderation tab) only moderates their assigned
              categories and is not a team role.
            </p>
            <div className={actionsClass}>
              <Label htmlFor="members-team-role">Team role</Label>
              <NativeSelect id="members-team-role" value={detail.is_owner ? "owner" : teamRoleValue(detail.role)}
                disabled={!!busy || !isOwner || !!detail.is_owner}
                title={!isOwner ? "Owner only" : undefined}
                aria-label="Team role"
                onChange={(e) => {
                  const el = e.currentTarget;
                  void setTeamRole(e.target.value, el);
                }}>
                {detail.is_owner && <option value="owner">Owner</option>}
                {MEMBERSHIP_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {role === "moderator" ? "Moderator (team — all categories)"
                      : role.charAt(0).toUpperCase() + role.slice(1)}
                  </option>
                ))}
              </NativeSelect>
            </div>

            <h4 className="mb-2 mt-6 text-sm font-semibold">Tier &amp; trust</h4>
            <p className={mutedClass}>
              Tier changes only here. Choosing Standard asks when it
              starts: at expiry, or end paid access now. Trust member
              approves their queued posts and comments; future posts
              publish immediately.
            </p>
            <div className={actionsClass}>
              <Label htmlFor="members-tier">Tier</Label>
              <NativeSelect key={tierSelectKey} id="members-tier" value={detail.tier} disabled={!!busy || !isOwner} title={!isOwner ? "Owner only" : undefined}
                onChange={(e) => void assignTier(e.target.value)}>
                {TIER_SLOTS.map((slot) => (
                  <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
                ))}
              </NativeSelect>
              <Label htmlFor="members-grant-duration">Duration</Label>
              <NativeSelect id="members-grant-duration" value={grantDuration} disabled={!!busy}
                onChange={(e) => setGrantDuration(e.target.value)}>
                <option value="30">30 days</option>
                <option value="365">365 days</option>
                <option value="lifetime">Lifetime</option>
              </NativeSelect>
              <Label htmlFor="members-tier-reason">Tier reason</Label>
              <Input id="members-tier-reason" placeholder="Reason for tier change (audit log)"
                value={tierReason} onChange={(e) => setTierReason(e.target.value)}
                maxLength={500} />
              <Label htmlFor="members-profile-reason">Role/trust reason</Label>
              <Input id="members-profile-reason" placeholder="Reason for role/trust change (audit log)"
                value={profileReason} onChange={(e) => setProfileReason(e.target.value)}
                maxLength={500} />
              <Button type="button" variant="outline" size="sm" disabled={!!busy}
                onClick={() => void act(
                  { action: "trusted", user_id: detail.user_id, trusted: !detail.trusted, reason: profileReason || undefined },
                  detail.trusted ? "Trust removed; published content stays published." : "Member trusted; their queued items are approved.",
                ).then(() => setProfileReason(""))}>
                {detail.trusted ? "Remove trust" : "Trust member"}
              </Button>
              {detail.status === "banned" && (
                <Button type="button" variant="outline" size="sm" disabled={!!busy}
                  onClick={() => void act({ action: "status", user_id: detail.user_id, status: "active" }, "Member unbanned.")}>
                  Unban
                </Button>
              )}
            </div>

              </>
            )}
            {detailTab === "moderation" && (
              <>
            {detail.author_history && (
              <p className={mutedClass}>History: {detail.author_history.posts_published} posts · {detail.author_history.comments_published} comments · {detail.author_history.posts_hidden + detail.author_history.comments_hidden} hidden · {detail.author_history.reports_received} reports ({detail.author_history.reports_open} open) · {detail.author_history.sanctions} sanctions ({detail.author_history.warnings} warnings) · {detail.author_history.trusted ? "trusted" : `${detail.author_history.approved_count}/3 approvals`}</p>
            )}
            <h4 className="mb-2 mt-6 text-sm font-semibold">Warn / mute / timeout</h4>
            <div className={filtersClass}>
              <Label htmlFor="members-reason">Reason</Label>
              <Input id="members-reason" placeholder="Reason for sanction / ban / remove (audit log)"
                className="min-w-56 flex-1"
                value={reason} onChange={(e) => setReason(e.target.value)}
                maxLength={500} />
            </div>
            {(detail.sanctions ?? []).map((sn) => (
              <Row key={sn.id} title={`${sn.kind}${sn.expires_at ? ` until ${longDate(sn.expires_at)}` : ""}`}
                meta={<>{sn.reason} · {dateTime(sn.created_at)}</>}
                actions={<Button type="button" variant="ghost" size="sm" disabled={!!busy}
                  onClick={() => void act({ action: "sanction-lift", sanction_id: sn.id, reason: reason || undefined }, "Sanction lifted.")
                    .then(() => call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }).then(setDetail))}>Lift</Button>} />
            ))}
            <div className={actionsClass}>
              <Label htmlFor="members-sanction-kind">Sanction</Label>
              <NativeSelect id="members-sanction-kind" value={sanctionKind} onChange={(e) => setSanctionKind(e.target.value as typeof sanctionKind)}>
                <option value="warn">Warn (record only)</option>
                <option value="mute">Mute (no post/comment)</option>
                <option value="timeout">Timeout (no post/comment/like/quest)</option>
              </NativeSelect>
              {sanctionKind !== "warn" && (<>
                <Label htmlFor="members-sanction-duration">Duration</Label>
                <NativeSelect id="members-sanction-duration" value={sanctionHours} onChange={(e) => setSanctionHours(e.target.value)}>
                  <option value="1">1 hour</option><option value="24">24 hours</option><option value="168">7 days</option>
                </NativeSelect>
              </>)}
              <Button type="button" variant="outline" size="sm" disabled={!!busy || !reason.trim()}
                title={!reason.trim() ? "Write a reason above first" : undefined}
                onClick={async () => {
                  await act({ action: "sanction", user_id: detail.user_id, sanction_kind: sanctionKind,
                    duration_hours: sanctionKind === "warn" ? null : Number(sanctionHours), reason },
                    sanctionKind === "warn" ? "Warning recorded." : sanctionKind === "mute" ? "Member muted." : "Member on timeout.");
                  setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
                }}>
                {sanctionKind === "warn" ? "Warn" : sanctionKind === "mute" ? "Mute" : "Timeout"}
              </Button>
            </div>
            <h4 className="mb-2 mt-6 text-sm font-semibold">Category moderator assignment</h4>
            {teamError && <ErrorAlert>{teamError}{" "}
              <Button type="button" variant="outline" size="sm" onClick={() => void loadTeam()}>Retry</Button></ErrorAlert>}
            <p className={mutedClass}>
              {(detail.moderator_categories ?? []).length
                ? `Category moderator for: ${(detail.moderator_categories ?? []).map((c) => c === "" ? "all categories (global)" : (categories.find((x) => x.id === c)?.label ?? c)).join(", ")}. This assignment does not change their team role.`
                : "Not a category moderator. This assignment does not change their team role."}
              {!isAdmin && <> <Badge variant="muted">Admin/owner only</Badge></>}
            </p>
            {isAdmin && (
              <div className={actionsClass}>
                <Label htmlFor="members-mod-scope">Scope</Label>
                <NativeSelect id="members-mod-scope" value={modCategory} onChange={(e) => setModCategory(e.target.value)}>
                  <option value="">All categories (global category moderator)</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.label} only</option>)}
                </NativeSelect>
                <Button type="button" variant="outline" size="sm" disabled={!!busy}
                  onClick={async () => {
                    try {
                      const r = await call<{ moderators: typeof moderators }>("members",
                        { action: "moderator", user_id: detail.user_id, category_id: modCategory, assign: true, reason: reason || undefined });
                      setModerators(r.moderators); notify("Category moderator assigned.");
                      setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
                    } catch (e) {
                      const m = e instanceof Error ? e.message : "Could not assign moderator.";
                      setError(m); notify(m);
                    }
                  }}>Assign category moderator</Button>
                {(detail.moderator_categories ?? []).map((c) => (
                  <Button key={c || "global"} type="button" variant="ghost" size="sm" disabled={!!busy}
                    onClick={async () => {
                      try {
                        const r = await call<{ moderators: typeof moderators }>("members",
                          { action: "moderator", user_id: detail.user_id, category_id: c, assign: false, reason: reason || undefined });
                        setModerators(r.moderators); notify("Category moderator removed.");
                        setDetail(await call<MemberDetail | null>("members", { action: "detail", user_id: detail.user_id }));
                      } catch (e) {
                        const m = e instanceof Error ? e.message : "Could not remove moderator.";
                        setError(m); notify(m);
                      }
                    }}>Remove {c === "" ? "global" : (categories.find((x) => x.id === c)?.label ?? c)}</Button>
                ))}
              </div>
            )}
            {moderators.length > 0 && (
              <p className={mutedClass}>Category moderators: {moderators.map((m) => `${m.display_name || m.user_id} (${m.category_id ? m.category_label || m.category_id : "global"})`).join(" · ")}</p>
            )}

            <div className={dangerZoneClass}>
            <h4 className="mb-2 mt-6 text-sm font-semibold">Danger zone</h4>
            <div className={actionsClass}>
              <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={!!busy}
                onClick={() => { setRemoveMode("remove"); setRemoving({ bulk: false }); }}>
                Remove member…
              </Button>
            </div>
            </div>
              </>
            )}
            {detailTab === "access" && (
              <>
            <h4 className="mb-2 mt-6 text-sm font-semibold">Course overrides{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</h4>
            {granting ? (
              <div>
                <div className={filtersClass}>
                  <Label htmlFor="members-course-filter">Search courses</Label>
                  <Input id="members-course-filter" placeholder="Search courses…" value={courseSearch} autoFocus
                    className="min-w-56 flex-1"
                    onChange={(e) => setCourseSearch(e.target.value)} />
                </div>
                {grantCourses === null && !error && <Skeleton label="Loading courses…" />}
                {grantCourses !== null && grantCourses.length === 0 && (
                  <EmptyState>{courseSearch.trim() ? "No courses match." : "No courses yet."}</EmptyState>
                )}
                <div className="mt-3 flex flex-col gap-2" role="radiogroup" aria-label="Course to grant">
                  {(grantCourses ?? [])
                    .map((c) => {
                      const already = detail.overrides.some((o) => o.resource_id === c.id) ||
                        c.member_has_access === true;
                      return (
                        <label key={c.id}
                          className={pickRowClass(grantPick === c.id, already)}>
                          <input type="radio" name="grant-course" value={c.id} className={checkInputClass}
                            checked={grantPick === c.id} disabled={already || !!busy}
                            onChange={() => setGrantPick(c.id)} />
                          <span className="font-medium">{c.title}</span>
                          <Badge variant={tierVariant(tierSlotForGate(c.gate_tier))}>{TIER_LABELS[tierSlotForGate(c.gate_tier)]}</Badge>
                          {c.status !== "published" && <Badge variant="muted">{c.status}</Badge>}
                          <span className={mutedClass}>{already ? "Already has access" : `${c.lesson_count} lessons`}</span>
                        </label>
                      );
                    })}
                </div>
                <div className={actionsClass}>
                  <Button type="button" size="sm" disabled={!grantPick || !!busy || !isOwner} title={!isOwner ? "Owner only" : undefined}
                    onClick={() => {
                      const c = (grantCourses ?? []).find((x) => x.id === grantPick);
                      if (c) void setOverride(c.id, true, c.title);
                    }}>
                    Grant access
                  </Button>
                  {(grantCourses?.length ?? 0) < grantTotal && (
                    <Button type="button" variant="outline" size="sm"
                      onClick={() => void loadGrantCourses(courseSearch, grantPage + 1)}>
                      Show more courses ({formatNumber(grantCourses?.length ?? 0)} of {formatNumber(grantTotal)})
                    </Button>
                  )}
                  <Button type="button" variant="ghost" size="sm" onClick={() => setGranting(false)}>
                    Back to overrides
                  </Button>
                </div>
              </div>
            ) : (
              <div>
                {detail.overrides.length === 0 && (
                  <EmptyState>No overrides.</EmptyState>
                )}
                {detail.overrides.map((o) => (
                  <Row
                    key={`${o.resource_type}:${o.resource_id}`}
                    title={o.resource_title || o.resource_id}
                    badges={<Badge variant="gold">{o.resource_type}</Badge>}
                    actions={(
                      <Button type="button" variant="ghost" size="sm" disabled={!!busy || !isOwner} title={!isOwner ? "Owner only" : undefined}
                        onClick={() => void setOverride(o.resource_id, false)}>
                        Revoke
                      </Button>
                    )}
                  />
                ))}
                <div className={actionsClass}>
                  <Button type="button" variant="outline" size="sm" disabled={!!busy || !isOwner} title={!isOwner ? "Owner only" : undefined}
                    onClick={() => void openGrant()}>
                    Grant course access
                  </Button>
                </div>
              </div>
            )}

              </>
            )}
          </div>
        </SidePanel>
      )}

      {removing && (
        <DecisionDialog
          title={removing.bulk
            ? `Remove ${formatNumber(selectedCount)} member${selectedCount === 1 ? "" : "s"}?`
            : `Remove ${detail?.display_name || detail?.email || "this member"}?`}
          onClose={() => { setRemoving(null); setReason(""); }}>
            <label className={pickRowClass(removeMode === "remove")}>
              <input type="radio" name="remove-mode" className={checkInputClass} checked={removeMode === "remove"}
                onChange={() => setRemoveMode("remove")} />
              <span>
                <strong>Remove</strong>
                <span className="block text-sm text-muted-foreground">Deleted. May rejoin as Standard.</span>
              </span>
            </label>
            <label className={pickRowClass(removeMode === "ban")}>
              <input type="radio" name="remove-mode" className={checkInputClass} checked={removeMode === "ban"}
                onChange={() => setRemoveMode("ban")} />
              <span>
                <strong>Ban</strong>
                <span className="block text-sm text-muted-foreground">Blocked until unbanned.</span>
              </span>
            </label>
            {removeMode === "ban" && (
              <div className={pickRowClass(false)}><Label htmlFor="members-ban-days"><strong>Ban duration</strong>
                <span className="block text-sm text-muted-foreground">Moderators max 7 days. Team: owner only.</span></Label>
                <NativeSelect id="members-ban-days" value={banDays} aria-label="Ban duration" onChange={(e) => setBanDays(e.target.value)}>
                  <option value="1">1 day</option><option value="7">7 days</option>
                  {canBanPermanent && <option value="30">30 days</option>}
                  {canBanPermanent && <option value="permanent">Permanent</option>}
                </NativeSelect>
              </div>
            )}
            <label className={pickRowClass(hideContent)}>
              <input type="checkbox" className={checkInputClass} checked={hideContent}
                onChange={(e) => setHideContent(e.target.checked)} />
              <span>
                <strong>Also hide their posts and comments</strong>
                <span className="block text-sm text-muted-foreground">For spam. Reversible in queue.</span>
              </span>
            </label>
            <div className={filtersClass}>
              <Label htmlFor="members-remove-reason">Reason</Label>
              <Input id="members-remove-reason" placeholder="Reason (audit log)"
                className="min-w-56 flex-1"
                value={reason} onChange={(e) => setReason(e.target.value)}
                maxLength={500} />
            </div>
            <div className={actionsClass}>
              <Button type="button" variant="destructive" size="sm" disabled={!!busy}
                onClick={() => {
                  const mode = removeMode;
                  const isBulk = removing.bulk;
                  setRemoving(null);
                  // bulk()/act() read `reason` synchronously above the
                  // first await, so clearing after dispatch is safe.
                  queueMicrotask(() => setReason(""));
                  if (isBulk) void bulk(mode, mode === "ban" ? "Ban" : "Remove", true, true, reason);
                  else if (detail) void act(
                    { action: "status", user_id: detail.user_id, status: mode === "ban" ? "banned" : "removed", hide_content: hideContent,
                      reason: reason || undefined,
                      ban_days: mode === "ban" ? (banDays === "permanent" ? null : Number(banDays)) : undefined },
                    mode === "ban" ? "Member banned." : "Member removed.",
                  );
                }}>
                {removeMode === "ban" ? "Ban" : "Remove"}
              </Button>
              <Button type="button" variant="ghost" size="sm" autoFocus onClick={() => { setRemoving(null); setReason(""); }}>Cancel</Button>
            </div>
        </DecisionDialog>
      )}
    </Card>
  );
}
