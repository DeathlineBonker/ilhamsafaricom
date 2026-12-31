// Overview tab (Admin Depth C): stats, tier distribution, recent members,
// moderation queue (paginated), recent admin actions. No zero-flash:
// values render only after load.
import { useCallback, useEffect, useRef, useState } from "react";
import { longDate, dateTime } from "../../../../src/lib/format";
import { call } from "./api";
import { TIER_LABELS, TIER_SLOTS } from "../rules";
import { postPath } from "../constants";
import { renderBodyHtml, renderExcerptHtml } from "../portable";
import type { AdminLogEntry, OverviewStats } from "../rules";
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import { Input } from "../../../../src/components/ui/input";
import { Label } from "../../../../src/components/ui/label";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import { confirmDialog } from "../confirm-dialog";
import {
  Badge, CategoryManager, Disclosure, EmptyState, ErrorAlert, Row, SectionHeader, SidePanel,
  Skeleton, actionsClass, bulkBarClass, checkInputClass, checkLabelClass,
  footNoteClass, formatNumber, mutedClass, pagerClass, tierVariant,
} from "./window";

interface QueueItem {
  kind: "post" | "comment";
  id: string;
  author_id: string;
  author_name: string;
  title: string;
  excerpt: string;
  excerpt_pt?: string;
  mention_names?: Record<string, string | null>;
  category_label: string | null;
  post_id: string;
  post_title: string;
  created_at: string;
  status: string;
  hold_reason: string;
  report_count: number;
  report_weight: number;
  reports: { id: string; reason: string; weight: number; reporter_name: string; created_at: string }[];
  category_id?: string | null;
  author_history?: { joined_at: string | null; trusted: number; approved_count: number;
    posts_published: number; posts_hidden: number; comments_published: number;
    comments_hidden: number; reports_received: number; sanctions: number; warnings: number };
}
interface HiddenItem { kind: "post" | "comment"; id: string; author_name: string; title: string;
  excerpt: string; excerpt_pt?: string; mention_names?: Record<string, string | null>;
  category_label: string | null; hold_reason: string; created_at: string }
interface ReviewSignal { id: string; user_id: string; author_name: string;
  signal_type: string; detail: string; created_at: string }
interface Queue {
  items: QueueItem[];
  total: number;
  page: number;
  pages: number;
  signals?: ReviewSignal[];
}

// Email health panel (slice B, kontrak tulang §3.5): owner-only
// surface — the route 403s non-owners and the panel stays hidden.
// Shows pending/sent/failed/stale per outbox, oldest pending age,
// last drain, cron registration, and the exact held/relevant lists
// (gerbang §8) before the first drain sends anything.
interface OutboxStatusView {
  counts: Record<string, number>;
  oldestPendingAgeHours: number | null;
  lastDrain: { started_at: string; sent: number; failed: number; retried: number; stale: number } | null;
  held: { id: string; kind: string; email: string; status: string; attempts: number; created_at: string; last_error: string | null }[];
  heldTotal?: number; heldPage?: number; heldPages?: number;
  relevantOldTotal?: number;
  relevantOld: { id: string; kind: string; email: string; created_at: string }[];
  sentLast7Days?: { kind: string; n: number }[];
}
interface CronStatusView {
  registered: boolean; enabled: boolean;
  lastRunAt: string | null; nextRunAt: string | null; error?: string;
}
interface EmailStatusView {
  community: OutboxStatusView;
  payment: OutboxStatusView | null;
  paymentError?: string | null;
  cron: Record<string, CronStatusView>;
}
function EmailHealthPanel({ notify }: { notify: (msg: string) => void }) {
  const [status, setStatus] = useState<EmailStatusView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const heldPagesRef = useRef({ community: 1, payment: 1 });
  const load = useCallback(async (held = heldPagesRef.current) => {
    try {
      setStatus(await call<EmailStatusView>("overview", {
        action: "email-status",
        community_held_page: held.community,
        payment_held_page: held.payment,
      }));
      setLoadError("");
    } catch (e) {
      // Batch 3: health errors are visible, never a silently
      // missing panel (non-owner sees the owner-only reason).
      setStatus(null);
      setLoadError(e instanceof Error ? e.message : "Email health could not be loaded.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const requeue = async (scope: string, id?: string) => {
    setBusy(true);
    try {
      const out = await call<{ requeued: number }>("overview",
        { action: "email-requeue", scope, id });
      notify(`Requeued ${out.requeued} email${out.requeued === 1 ? "" : "s"} (${scope}).`);
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : "Requeue failed.");
    } finally { setBusy(false); }
  };
  if (!status) return (
    <Card>
      <SectionHeader title="Email outbox health" />
      {loadError
        ? <ErrorAlert>{loadError}{" "}
            <Button type="button" variant="outline" size="sm"
              onClick={() => void load()}>Retry</Button>
          </ErrorAlert>
        : <Skeleton label="Loading email health…" />}
    </Card>
  );
  const block = (label: string, scope: string, s: OutboxStatusView | null) => (
    <div key={scope}>
      <p className={mutedClass}>
        <strong>{label}</strong>: pending {s?.counts.pending ?? "—"} · sending{" "}
        {s?.counts.sending ?? "—"} · sent {s?.counts.sent ?? "—"} · failed{" "}
        {s?.counts.failed ?? "—"} · stale {s?.counts.stale ?? "—"}
        {s?.oldestPendingAgeHours != null
          ? ` · oldest pending ${s.oldestPendingAgeHours}h` : ""}
        {s?.lastDrain
          ? ` · last drain ${dateTime(s.lastDrain.started_at)} (sent ${s.lastDrain.sent}, failed ${s.lastDrain.failed}, retried ${s.lastDrain.retried}, stale ${s.lastDrain.stale})`
          : " · no drain recorded yet"}
      </p>
      {(s?.relevantOld.length ?? 0) > 0 && (
        <p className={mutedClass}>
          Will send next drain:{" "}
          {s!.relevantOld.map((r) => `${r.kind} → ${r.email} (${dateTime(r.created_at)})`).join("; ")}
        </p>
      )}
      {(s?.heldTotal ?? 0) > 0 && (
        <p className={pagerClass}>
          <span>
            Showing {s!.held.length} of {formatNumber(s!.heldTotal!)} held
            {" "}· Page {s!.heldPage ?? 1} of {s!.heldPages ?? 1}
          </span>
          {(s!.heldPages ?? 1) > 1 && (<>
            <Button type="button" variant="ghost" size="sm"
              disabled={(s!.heldPage ?? 1) <= 1}
              aria-label={`Previous held page (${label})`}
              onClick={() => {
                const next = { ...heldPagesRef.current,
                  [scope]: (s!.heldPage ?? 1) - 1 };
                heldPagesRef.current = next; void load(next);
              }}>‹</Button>
            <Button type="button" variant="ghost" size="sm"
              disabled={(s!.heldPage ?? 1) >= (s!.heldPages ?? 1)}
              aria-label={`Next held page (${label})`}
              onClick={() => {
                const next = { ...heldPagesRef.current,
                  [scope]: (s!.heldPage ?? 1) + 1 };
                heldPagesRef.current = next; void load(next);
              }}>›</Button>
          </>)}
        </p>
      )}
      {(s?.held ?? []).map((r) => (
        <Row key={r.id}
          title={`${r.status} · ${r.kind} → ${r.email}`}
          meta={`${dateTime(r.created_at)} · attempts ${r.attempts}${r.last_error ? ` · ${r.last_error}` : ""}`}
          actions={
            <Button type="button" variant="outline" size="sm" disabled={busy}
              onClick={() => void requeue(scope, r.id)}>Requeue</Button>
          } />
      ))}
      {((s?.counts.failed ?? 0) + (s?.counts.stale ?? 0)) > 0 && (
        <Button type="button" variant="outline" size="sm" disabled={busy}
          onClick={() => void requeue(scope)}>
          Requeue all failed/stale ({label})
        </Button>
      )}
    </div>
  );
  const cronText = (name: string) => {
    const c = status.cron[name];
    if (!c) return "unknown";
    if (c.error) return `unknown (${c.error})`;
    if (!c.registered || !c.enabled) return "NOT registered";
    const last = c.lastRunAt ? Date.parse(c.lastRunAt) : NaN;
    if (Number.isFinite(last) && Date.now() - last < 5 * 60_000)
      return `alive · last run ${dateTime(c.lastRunAt!)}`;
    return c.lastRunAt
      ? `registered, last run ${dateTime(c.lastRunAt)}` : "registered";
  };
  const credit7 = (s: OutboxStatusView | null) =>
    (s?.sentLast7Days ?? []).reduce((a, r) => a + r.n, 0);
  return (
    <Card>
      <SectionHeader title="Email outbox health" />
      <p className={mutedClass}>
        Cron email-outbox-drain: {cronText("email-outbox-drain")} ·
        {" "}payment-cashier: {cronText("payment-cashier")}.
        Stale non-transactional mail (&gt;48h) is held.
      </p>
      <p className={mutedClass}>
        Email credits (7d): ≈{formatNumber(credit7(status.community) + credit7(status.payment))}
      </p>
      {block("Community", "community", status.community)}
      {status.payment
        ? block("Payment", "payment", status.payment)
        : (
          <p className={mutedClass}>
            <strong>Payment</strong>: could not be read
            {status.paymentError ? ` — ${status.paymentError}` : ""}{" "}
            <Button type="button" variant="outline" size="sm"
              onClick={() => void load()}>Retry</Button>
          </p>
        )}
    </Card>
  );
}


// First-party funnel (aggregate only, small groups suppressed
// server-side). Owner route: non-owners get 403 and no card.
function FunnelCard() {
  const [report, setReport] = useState<any>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let live = true;
    void call<any>("analytics", { action: "report", days: 30 })
      .then((r) => { if (live) setReport(r); })
      .catch(() => { if (live) setUnavailable(true); });
    return () => { live = false; };
  }, []);
  if (!report) return unavailable ? null : null;
  const f = report.funnel ?? {};
  // Fase 3E: a kind under the small-group floor is suppressed
  // server-side; show "<5", never a fake 0. Net revenue is null
  // while purchase/refund value is suppressed.
  const suppressed = new Set<string>(report.suppressed ?? []);
  const cell = (kind: string): string =>
    suppressed.has(kind) ? "<5" : formatNumber(f[kind] ?? 0);
  const rows: [string, string][] = [
    ["Surface views", cell("surface_view")],
    ["Plan views", cell("view_content")],
    ["CTA clicks", cell("cta_click")],
    ["Registrations", cell("complete_registration")],
    ["Orders created", cell("initiate_checkout")],
    ["Purchases", cell("purchase")],
    ["Refunds", cell("refund")],
  ];
  return (
    <Card>
      <SectionHeader title="Funnel (30 days, first-party)" />
      <p className={mutedClass}>
        Aggregate counts only — no member content, no per-person rows.
        Groups under 5 are suppressed. Net revenue{" "}
        {report.netRevenue == null
          ? "suppressed (small group)"
          : `Rp${formatNumber(report.netRevenue)}`}.
      </p>
      {rows.map(([label, n]) => (
        <Row key={label} title={label}
          actions={<strong>{n}</strong>} />
      ))}
    </Card>
  );
}

export function OverviewTab({ notify, moderatorOnly, onNavigate, active = true }: {
  notify: (msg: string) => void;
  moderatorOnly?: boolean;
  onNavigate?: (tab: string, selection?: string) => void;
  /** Keep-alive tab is visible again (Batch N stale refetch). */
  active?: boolean;
}) {
  const [stats, setStats] = useState<OverviewStats | null>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState("");
  const [statsError, setStatsError] = useState("");
  const [hiddenError, setHiddenError] = useState("");
  const [logError, setLogError] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [focusIdx, setFocusIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const askConfirm = confirmDialog;
  const [log, setLog] = useState<{ entries: AdminLogEntry[]; total: number; page: number; pages: number } | null>(null);
  const [logFilter, setLogFilter] = useState("");
  const [reviewing, setReviewing] = useState<QueueItem | null>(null);
  const [hidden, setHidden] = useState<{ items: HiddenItem[]; total: number; page: number; pages: number } | null>(null);
  const [hiddenShowAll, setHiddenShowAll] = useState(false);
  const [reason, setReason] = useState("");
  const [reviews, setReviews] = useState<{ id: string; author_name: string; rating: number; body: string; body_pt?: string; status: string }[] | null>(null);
  const [reviewsError, setReviewsError] = useState("");
  const [reviewsPage, setReviewsPage] = useState(1);
  const [reviewsPages, setReviewsPages] = useState(1);
  const [reviewsTotal, setReviewsTotal] = useState(0);
  const loadReviews = useCallback(async (page = 1) => {
    try {
      const r = await call<{ reviews: typeof reviews; total: number; page: number; pages: number }>(
        "overview", { action: "reviews", page });
      setReviews(r.reviews); setReviewsTotal(r.total);
      setReviewsPage(r.page); setReviewsPages(r.pages); setReviewsError("");
    } catch (e) {
      setReviewsError(e instanceof Error ? e.message : "Could not load reviews.");
    }
  }, []);
  useEffect(() => { if (!moderatorOnly) void loadReviews(); }, [moderatorOnly, loadReviews]);
  const queueRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (page = 1, withStats = true) => {
    // Batch N: queue, hidden and stats fail independently — one
    // failing section never blanks the others.
    const jobs: Promise<void>[] = [
      call<Queue>("moderation", { page })
        .then((q) => { setQueue(q); setError(""); })
        .catch((e) => setError(e instanceof Error ? e.message : "Could not load moderation queue.")),
      call<{ items: HiddenItem[]; total: number; page: number; pages: number }>(
        "moderation", { action: "hidden", page: 1 })
        .then((h) => { setHidden(h); setHiddenError(""); })
        .catch((e) => setHiddenError(
          e instanceof Error ? e.message : "Could not load hidden content.")),
    ];
    if (withStats && !moderatorOnly) jobs.push(
      call<OverviewStats>("overview", {})
        .then((st) => { setStats(st); setStatsError(""); })
        .catch((e) => setStatsError(
          e instanceof Error ? e.message : "Could not load overview stats.")),
    );
    await Promise.all(jobs);
  }, [moderatorOnly]);

  useEffect(() => { void load(); }, [load]);
  const loadLog = useCallback(async (page = 1, filter = logFilter) => {
    try {
      setLog(await call("overview", { action: "log", page, filter: filter || undefined }));
      setLogError("");
    } catch (e) {
      setLogError(e instanceof Error ? e.message : "Could not load admin actions.");
    }
  }, [logFilter]);
  useEffect(() => { if (!moderatorOnly) void loadLog(1, ""); }, [moderatorOnly]); // eslint-disable-line

  const loadHidden = async (page: number) => {
    try {
      setHidden(await call("moderation", { action: "hidden", page }));
      setHiddenError("");
    } catch (e) {
      setHiddenError(e instanceof Error ? e.message : "Could not load hidden content.");
    }
  };
  // Batch N keep-alive: returning refetches queue/stats/log/reviews
  // instead of showing stale data from the last visit.
  const wasActive = useRef(active);
  useEffect(() => {
    const returned = active && !wasActive.current;
    wasActive.current = active;
    if (!returned) return;
    void load(queue?.page ?? 1);
    if (!moderatorOnly) { void loadLog(log?.page ?? 1); void loadReviews(reviewsPage); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const moderate = async (action: string, targetType: string, targetId: string) => {
    setBusy(true);
    try {
      await call("moderate", { action, target_type: targetType, target_id: targetId, reason: reason || undefined });
      notify(action === "trust" ? "Member trusted; their queued items are approved." : "Done.");
      setReviewing(null);
      setChecked(new Set());
      await load(queue?.page ?? 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Moderation failed.");
    } finally {
      setBusy(false);
    }
  };

  const bulkModerate = async (action: "bulk-approve" | "bulk-hide") => {
    const items = (queue?.items ?? [])
      .filter((i) => checked.has(`${i.kind}:${i.id}`))
      .map((i) => ({ target_type: i.kind, target_id: i.id }));
    if (!items.length) return;
    setBusy(true);
    try {
      const out = await call<{ count: number }>("moderate", { action, items, reason: reason || undefined });
      notify(`${action === "bulk-approve" ? "Approved" : "Hidden"} ${out.count} item${out.count === 1 ? "" : "s"}.`);
      setChecked(new Set());
      await load(queue?.page ?? 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Bulk moderation failed.");
    } finally {
      setBusy(false);
    }
  };

  // Keyboard flow: j/k move, a approve, h hide (when queue focused).
  const onQueueKey = (e: React.KeyboardEvent) => {
    const items = queue?.items ?? [];
    if (!items.length || busy) return;
    if (e.key === "j") { e.preventDefault(); setFocusIdx((v) => Math.min(items.length - 1, v + 1)); }
    else if (e.key === "k") { e.preventDefault(); setFocusIdx((v) => Math.max(0, v - 1)); }
    else if (e.key === "a" || e.key === "h") {
      const item = items[Math.min(focusIdx, items.length - 1)];
      if (item) void moderate(e.key === "a" ? "approve" : "hide", item.kind, item.id);
    }
  };

  const stat = (value: number, label: string, tab: string) => (
    <button type="button" onClick={() => onNavigate?.(tab)} title={`Open ${label}`}
      className="flex min-h-11 flex-col items-start gap-0.5 rounded-lg px-3 py-2 text-left hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <strong className="text-xl font-semibold">{formatNumber(value)}</strong>
      <span className="text-xs text-muted-foreground">{label}</span>
    </button>
  );

  return (
    <>
      {error && !reviewing && <ErrorAlert>{error}</ErrorAlert>}
      <FunnelCard />
      <Card>
        <SectionHeader title={<>Moderation queue{queue ? <span className={mutedClass}> ({formatNumber(queue.total)})</span> : ""}</>} />
        {!queue && !error && <Skeleton label="Loading moderation queue…" />}
        {!queue && error && (
          <Button type="button" variant="outline" size="sm"
            onClick={() => void load()}>Retry</Button>
        )}
        {queue && queue.total === 0 && <EmptyState compact>Nothing waiting.</EmptyState>}
        {queue && queue.items.length > 0 && (
          <>
            <div className={bulkBarClass}>
              <label className={checkLabelClass}>
                <input type="checkbox" className={checkInputClass} aria-label="Select page"
                  checked={queue.items.every((i) => checked.has(`${i.kind}:${i.id}`))}
                  onChange={(e) => setChecked(e.target.checked
                    ? new Set(queue.items.map((i) => `${i.kind}:${i.id}`))
                    : new Set())} />{" "}
                Select page
              </label>
              <strong>{formatNumber(checked.size)} selected</strong>
              <Button type="button" variant="outline" size="sm" disabled={busy || !checked.size}
                onClick={() => void bulkModerate("bulk-approve")}>Approve selected</Button>
              <Button type="button" variant="outline" size="sm" disabled={busy || !checked.size}
                onClick={() => void bulkModerate("bulk-hide")}>Hide selected</Button>
              <Input aria-label="Moderation reason (audit log)" placeholder="Reason (audit log)"
                className="w-56 max-w-full"
                value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
              <span className={mutedClass}>j/k · a approve · h hide</span>
            </div>
            <div ref={queueRef} tabIndex={0} onKeyDown={onQueueKey} aria-label="Moderation queue, keyboard shortcuts j k a h">
              {queue.items.map((item, idx) => (
                <Row
                  key={`${item.kind}:${item.id}`}
                  selected={idx === focusIdx}
                  onClick={() => { setFocusIdx(idx); setReviewing(item); }}
                  title={<>
                    <input type="checkbox" className={checkInputClass} aria-label={`Select ${item.title}`}
                      checked={checked.has(`${item.kind}:${item.id}`)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => setChecked((prev) => {
                        const next = new Set(prev);
                        const key = `${item.kind}:${item.id}`;
                        if (next.has(key)) next.delete(key); else next.add(key);
                        return next;
                      })} />{" "}
                    {item.title}
                  </>}
                  badges={<>
                    <Badge variant="muted">{item.kind === "post" ? "Post" : "Comment"}</Badge>
                    {item.category_label && <Badge variant="neutral">{item.category_label}</Badge>}
                    {item.report_count > 0 && <Badge variant="neutral">Reported ×{item.report_count} · weight {item.report_weight}</Badge>}
                    {item.status === "hidden" && <Badge variant="muted">Auto-hidden</Badge>}
                    {item.hold_reason && <Badge variant="muted">{item.hold_reason}</Badge>}
                  </>}
                  meta={<>
                    {item.author_name || "Member"} · {dateTime(item.created_at)}
                    {item.kind === "comment" && <> on “{item.post_title}”</>}
                  </>}
                  actions={<>
                    <Button type="button" variant="ghost" size="sm" disabled={busy}
                      onClick={(e) => { e.stopPropagation(); setFocusIdx(idx); setReviewing(item); }}>Review</Button>
                    <Button type="button" variant="ghost" size="sm" disabled={busy}
                      onClick={(e) => { e.stopPropagation(); void moderate("approve", item.kind, item.id); }}>{item.status === "published" ? "Keep" : "Approve"}</Button>
                    {item.report_count > 0 && item.status === "published" && (
                      <Button type="button" variant="ghost" size="sm" disabled={busy}
                        onClick={(e) => { e.stopPropagation(); void moderate("dismiss", item.kind, item.id); }}>Dismiss reports</Button>
                    )}
                    <Button type="button" variant="ghost" size="sm" disabled={busy}
                      onClick={(e) => { e.stopPropagation(); void moderate("hide", item.kind, item.id); }}>Hide</Button>
                    <Button type="button" variant="ghost" size="sm" disabled={busy}
                      onClick={(e) => { e.stopPropagation(); void moderate("trust", "member", item.author_id); }}>Trust member</Button>
                  </>}
                />
              ))}
            </div>
          </>
        )}
        {queue && queue.total > 20 && (
          <p className={pagerClass}>
            <Button type="button" variant="ghost" size="sm" disabled={queue.page <= 1}
              onClick={() => void load(queue.page - 1)} aria-label="Previous page">‹</Button>
            <span> Page {queue.page} of {queue.pages} </span>
            <Button type="button" variant="ghost" size="sm" disabled={queue.page >= queue.pages}
              onClick={() => void load(queue.page + 1)} aria-label="Next page">›</Button>
          </p>
        )}
      </Card>

      {/* M4: moderation queue first; stats are secondary on mobile (and desktop). */}
      {!moderatorOnly && !stats && (
        <Card>
          {statsError
            ? <ErrorAlert>{statsError}{" "}
                <Button type="button" variant="outline" size="sm"
                  onClick={() => void load(queue?.page ?? 1)}>Retry</Button>
              </ErrorAlert>
            : <Skeleton label="Loading overview stats…" />}
        </Card>
      )}
      {stats && <Card>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {stat(stats.member_count, "Members", "members")}
          {stat(stats.joined_30d, "Joined (30d)", "members")}
          {stat(stats.waiting, "Moderation", "overview")}
          {stat(stats.courses, `Courses · ${stats.courses_published} published`, "classroom")}
          {stat(stats.active_invites, "Active invites", "plans")}
        </div>
        <div className={actionsClass}>
          {TIER_SLOTS.map((slot) => (
            <Badge key={slot} variant={tierVariant(slot)}>
              {TIER_LABELS[slot]} · {formatNumber(stats.tier_counts[slot] ?? 0)}
            </Badge>
          ))}
        </div>
        <p className={mutedClass} style={{ marginTop: 14 }}>
          Visibility: <strong>{stats.visibility === "private" ? "Private" : "Public"}</strong>
{" "}
          <Button type="button" variant="ghost" size="sm" onClick={() => onNavigate?.("settings")}>Settings</Button>
        </p>
      </Card>}

      {(queue?.signals?.length ?? 0) > 0 && (
        <Card>
          <SectionHeader title={<>Identity review<span className={mutedClass}> (showing {formatNumber(queue!.signals!.length)}{queue!.signals!.length >= 50 ? " — first 50, dismiss to reveal more" : ""})</span></>} />
          <p className={mutedClass}>Not banned — content holds until dismissed. Ban from Members.</p>
          {queue!.signals!.map((sig) => (
            <Row key={sig.id}
              title={sig.author_name || "Member"}
              badges={<Badge variant="muted">{sig.signal_type.replace(/_/g, " ")}</Badge>}
              meta={<>{sig.detail} · {dateTime(sig.created_at)}</>}
              actions={<>
                <Button type="button" variant="ghost" size="sm" disabled={busy}
                  onClick={() => onNavigate?.("members", sig.user_id)}>View member</Button>
                <Button type="button" variant="outline" size="sm" disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await call("moderate", { action: "signal-dismiss", target_id: sig.id, reason: reason || undefined });
                      notify("Signal dismissed.");
                      await load(queue?.page ?? 1);
                    } catch (e) { setError(e instanceof Error ? e.message : "Dismiss failed."); }
                    finally { setBusy(false); }
                  }}>Dismiss — member is fine</Button>
              </>} />
          ))}
        </Card>
      )}

      <Card>
        <SectionHeader title={<>Hidden content{hidden ? <span className={mutedClass}> ({formatNumber(hidden.total)})</span> : ""}</>} />
        {!hidden && !hiddenError && <Skeleton label="Loading hidden content…" />}
        {hiddenError && <ErrorAlert>{hiddenError}{" "}
          <Button type="button" variant="outline" size="sm"
            onClick={() => void loadHidden(hidden?.page ?? 1)}>Retry</Button>
        </ErrorAlert>}
        {hidden && hidden.total === 0 && !hiddenError && <EmptyState compact>Nothing hidden.</EmptyState>}
        {(hiddenShowAll ? hidden?.items : hidden?.items.slice(0, 5))?.map((item) => (
          <Row key={`${item.kind}:${item.id}`} title={item.title || "(untitled)"}
            badges={<><Badge variant="muted">{item.kind}</Badge>
              {item.category_label && <Badge variant="neutral">{item.category_label}</Badge>}
              {item.hold_reason && <Badge variant="muted">{item.hold_reason}</Badge>}</>}
            meta={<>{item.author_name || "Member"} · {dateTime(item.created_at)}{item.excerpt && item.excerpt !== item.title ? <> — <span className="rich-body" dangerouslySetInnerHTML={{ __html: renderExcerptHtml(item.excerpt, item.excerpt_pt, 240, { mentionNames: item.mention_names }) }} /></> : null}</>}
            actions={<Button type="button" variant="ghost" size="sm" disabled={busy}
              onClick={() => void moderate("restore", item.kind, item.id)}>Restore</Button>} />
        ))}
        {hidden && !hiddenShowAll && hidden.items.length > 5 && (
          <p className={pagerClass}>
            <Button type="button" variant="ghost" size="sm" onClick={() => setHiddenShowAll(true)}>
              Show {formatNumber(hidden.items.length)} of {formatNumber(hidden.total)}
            </Button>
          </p>
        )}
        {hidden && hiddenShowAll && hidden.pages > 1 && (
          <p className={pagerClass}>
            <Button type="button" variant="ghost" size="sm" disabled={hidden.page <= 1}
              onClick={() => void loadHidden(hidden.page - 1)} aria-label="Previous page">‹</Button>
            <span> Page {hidden.page} of {hidden.pages} · {formatNumber(hidden.total)} hidden </span>
            <Button type="button" variant="ghost" size="sm" disabled={hidden.page >= hidden.pages}
              onClick={() => void loadHidden(hidden.page + 1)} aria-label="Next page">›</Button>
          </p>
        )}
      </Card>

      {reviewing && (
        <SidePanel
          title={reviewing.kind === "post" ? "Review post" : "Review comment"}
          onClose={() => setReviewing(null)}
          footer={<>
            <span className={footNoteClass}>
              {reviewing.author_name || "Member"} · {dateTime(reviewing.created_at)}
            </span>
            <Button type="button" variant="ghost" size="sm" disabled={busy}
              onClick={() => void moderate("trust", "member", reviewing.author_id)}>
              Trust member
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy}
              onClick={() => void moderate("hide", reviewing.kind, reviewing.id)}>
              Hide
            </Button>
            {reviewing.report_count > 0 && reviewing.status === "published" && (
              <Button type="button" variant="ghost" size="sm" disabled={busy}
                onClick={() => void moderate("dismiss", reviewing.kind, reviewing.id)}>
                Dismiss reports
              </Button>
            )}
            <Button type="button" size="sm" disabled={busy}
              onClick={() => void moderate("approve", reviewing.kind, reviewing.id)}>
              {reviewing.status === "published" ? "Keep" : "Approve"}
            </Button>
          </>}
        >
          {error && <ErrorAlert>{error}</ErrorAlert>}
          <p className="flex flex-wrap gap-2">
            <Badge variant="muted">{reviewing.kind === "post" ? "Post" : "Comment"}</Badge>{" "}
            {reviewing.category_label && <Badge variant="neutral">{reviewing.category_label}</Badge>}
          </p>
          <h3 style={{ margin: "12px 0 8px", fontSize: 18 }}>{reviewing.title}</h3>
          {reviewing.kind === "comment" && (
            <p className={mutedClass}>On “{reviewing.post_title}”</p>
          )}
          {reviewing.hold_reason && <p className={mutedClass}>Held: {reviewing.hold_reason}</p>}
          {reviewing.author_history && <p className={mutedClass}>Author history: joined {reviewing.author_history.joined_at ? longDate(reviewing.author_history.joined_at) : "—"} · {reviewing.author_history.posts_published} posts · {reviewing.author_history.comments_published} comments · {reviewing.author_history.posts_hidden + reviewing.author_history.comments_hidden} hidden · {reviewing.author_history.reports_received} reports · {reviewing.author_history.sanctions} sanctions ({reviewing.author_history.warnings} warnings) · {reviewing.author_history.trusted ? "trusted" : `${reviewing.author_history.approved_count}/3 approvals`}</p>}
          {reviewing.reports.length > 0 && (
            <p className={mutedClass}>Reports ({reviewing.report_count}, weight {reviewing.report_weight}):{" "}
              {reviewing.reports.map((r) => `${r.reason} by ${r.reporter_name || "member"}`).join(" · ")}</p>
          )}
          {reviewing.excerpt && reviewing.excerpt !== reviewing.title && (
            <div className="rich-body" style={{ lineHeight: 1.65, maxWidth: "68ch" }} dangerouslySetInnerHTML={{ __html: renderBodyHtml(reviewing.excerpt, reviewing.excerpt_pt, { mentionNames: reviewing.mention_names }) }} />
          )}
          <p style={{ marginTop: 20 }}>
            <a href={postPath(reviewing.post_id)} target="_blank" rel="noreferrer">
              View post in community ↗
            </a>
          </p>
        </SidePanel>
      )}

      {stats && <Card>
        <SectionHeader title="Recent members" />
        {stats.recent_members.length === 0 && <EmptyState compact>No members yet.</EmptyState>}
        {stats.recent_members.map((m) => (
          <Row
            key={m.user_id}
            title={m.display_name || m.email}
            onClick={() => onNavigate?.("members", m.user_id)}
            badges={<Badge variant={tierVariant(m.tier)}>{TIER_LABELS[m.tier as keyof typeof TIER_LABELS] ?? m.tier}</Badge>}
            meta={<>{m.email} · Joined {longDate(m.joined_at)} · click to manage</>}
          />
        ))}
      </Card>}

      {!moderatorOnly && (
        <Disclosure title="System">
          <EmailHealthPanel notify={notify} />
      {!moderatorOnly && (
        <Card>
          <SectionHeader title={<>Member reviews{reviewsTotal > 0 && <span className={mutedClass}> ({formatNumber(reviewsTotal)})</span>}</>} />
          {reviews === null && !reviewsError && <Skeleton label="Loading reviews…" />}
          {reviewsError && <ErrorAlert>{reviewsError}{" "}
            <Button type="button" variant="outline" size="sm"
              onClick={() => void loadReviews(reviewsPage)}>Retry</Button>
          </ErrorAlert>}
          {reviews !== null && reviews.length === 0 && !reviewsError && <EmptyState compact>No reviews yet.</EmptyState>}
          {(reviews ?? []).map((r) => (
            <Row key={r.id}
              title={<>{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)} {r.author_name || "Member"}</>}
              badges={r.status === "hidden" ? <Badge variant="muted">hidden</Badge> : undefined}
              meta={r.body ? <span className="rich-body" dangerouslySetInnerHTML={{ __html: renderBodyHtml(r.body, r.body_pt, { mentionNames: (r as { mention_names?: Record<string, string | null> }).mention_names }) }} /> : "—"}
              actions={<Button type="button" variant="ghost" size="sm" disabled={busy}
                onClick={async () => { setBusy(true); try { await call("overview", { action: "review-status", id: r.id, status: r.status === "hidden" ? "visible" : "hidden" }); await loadReviews(reviewsPage); notify("Review updated."); } catch (e) { setError(e instanceof Error ? e.message : "Could not update review."); } finally { setBusy(false); } }}>
                {r.status === "hidden" ? "Show" : "Hide"}</Button>}
            />
          ))}
          {reviewsTotal > 0 && (
            <p className={pagerClass}>
              <Button type="button" variant="ghost" size="sm" disabled={reviewsPage <= 1}
                onClick={() => void loadReviews(reviewsPage - 1)}>Previous</Button>
              <span> Page {reviewsPage} of {reviewsPages} · {formatNumber(reviewsTotal)} reviews </span>
              <Button type="button" variant="ghost" size="sm" disabled={reviewsPage >= reviewsPages}
                onClick={() => void loadReviews(reviewsPage + 1)}>Next</Button>
            </p>
          )}
        </Card>
      )}

      {!moderatorOnly && (
        <Card>
          <SectionHeader title="Storage" />
          <p className={mutedClass}>Unused uploads older than 7 days.</p>
          <Button type="button" variant="outline" size="sm" disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const dry = await call<{ scanned: number; orphans: number }>("overview", { action: "cleanup-orphans", dry_run: true });
                if (dry.orphans === 0) { notify(`Scanned ${dry.scanned} uploads — no orphans to delete.`); return; }
                const ok = await askConfirm({
                  title: `Delete ${dry.orphans} orphan upload${dry.orphans === 1 ? "" : "s"}?`,
                  body: `${dry.orphans} unused file(s), older than 7 days. Permanent.`,
                  confirmLabel: "Delete orphans", danger: true,
                });
                if (!ok) return;
                const r = await call<{ scanned: number; deleted: number }>("overview", { action: "cleanup-orphans" });
                notify(`Scanned ${r.scanned} uploads, deleted ${r.deleted} orphans.`);
              } catch { notify("Cleanup failed."); } finally { setBusy(false); }
            }}>
            Clean orphan uploads
          </Button>
        </Card>
      )}

      {!moderatorOnly && (
        <Card>
          <SectionHeader title={<>Admin actions{log ? <span className={mutedClass}> ({formatNumber(log.total)})</span> : ""}</>} />
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Label htmlFor="overview-log-filter">Filter by action</Label>
            <NativeSelect id="overview-log-filter" value={logFilter}
              onChange={(e) => { setLogFilter(e.target.value); void loadLog(1, e.target.value); }}>
              <option value="">All actions</option>
              <option value="member.">Member actions</option>
              <option value="member.tier">Tier changes</option>
              <option value="course.">Course actions</option>
              <option value="invite.">Invite actions</option>
              <option value="moderation.">Moderation</option>
              <option value="settings.">Settings</option>
              <option value="members.export">Exports (PII)</option>
              <option value="moderator.">Moderator assignments</option>
            </NativeSelect>
          </div>
          {!log && !logError && <Skeleton label="Loading admin actions…" />}
          {logError && <ErrorAlert>{logError}{" "}
            <Button type="button" variant="outline" size="sm"
              onClick={() => void loadLog(log?.page ?? 1)}>Retry</Button>
          </ErrorAlert>}
          {log && log.entries.length === 0 && !logError && <EmptyState compact>No admin actions recorded.</EmptyState>}
          {log?.entries.map((entry, i) => (
            <Row
              key={i}
              title={entry.action}
              meta={<>{entry.actor_name} → {entry.target_name} · {dateTime(entry.created_at)}{entry.detail ? <> · {entry.detail}</> : null}{entry.reason ? <> · Reason: {entry.reason}</> : null}</>}
            />
          ))}
          {log && log.total > 20 && (
            <p className={pagerClass}>
              <Button type="button" variant="ghost" size="sm" disabled={log.page <= 1}
                onClick={() => void loadLog(log.page - 1)} aria-label="Previous page">‹</Button>
              <span> Page {log.page} of {log.pages} </span>
              <Button type="button" variant="ghost" size="sm" disabled={log.page >= log.pages}
                onClick={() => void loadLog(log.page + 1)} aria-label="Next page">›</Button>
            </p>
          )}
        </Card>
      )}
        </Disclosure>
      )}
      <CategoryManager kind="feed" notify={notify} />
    </>
  );
}
