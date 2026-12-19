// Overview tab (Admin Depth C): stats, tier distribution, recent members,
// moderation queue (paginated), recent admin actions. No zero-flash:
// values render only after load.
import { useCallback, useEffect, useRef, useState } from "react";
import { longDate, dateTime } from "../dates";
import { call } from "./api";
import { TIER_LABELS, TIER_SLOTS } from "../rules";
import { postPath } from "../constants";
import { renderBodyHtml, renderExcerptHtml } from "../portable";
import type { AdminLogEntry, OverviewStats } from "../rules";
import { Badge, Disclosure, Row, SectionHeader, SidePanel, tierVariant, useConfirm, Skeleton } from "./ui";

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
  const load = useCallback(async () => {
    try {
      setStatus(await call<EmailStatusView>("overview", { action: "email-status" }));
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
    <div className="cm-card">
      <SectionHeader title="Email outbox health" />
      <p className="cm-muted">
        {loadError || "Loading email health…"}{" "}
        {loadError && (
          <button type="button" className="cm-secondary"
            onClick={() => void load()}>Retry</button>
        )}
      </p>
    </div>
  );
  const block = (label: string, scope: string, s: OutboxStatusView | null) => (
    <div key={scope}>
      <p className="cm-muted">
        <strong>{label}</strong>: pending {s?.counts.pending ?? "—"} · sending{" "}
        {s?.counts.sending ?? "—"} · sent {s?.counts.sent ?? "—"} · failed{" "}
        {s?.counts.failed ?? "—"} · stale {s?.counts.stale ?? "—"}
        {s?.oldestPendingAgeHours != null
          ? ` · oldest pending ${s.oldestPendingAgeHours}h` : ""}
        {s?.lastDrain
          ? ` · last drain ${dateTime(s.lastDrain.started_at)} (sent ${s.lastDrain.sent}, failed ${s.lastDrain.failed}, retried ${s.lastDrain.retried}, stale ${s.lastDrain.stale})`
          : " · no drain recorded yet"}
      </p>
      {(s?.sentLast7Days?.length ?? 0) > 0 && (
        <p className="cm-muted">
          Last 7 days email credit estimate (≈{s!.sentLast7Days!.reduce((a, r) => a + r.n, 0)} credits):{" "}
          {s!.sentLast7Days!.map((r) => `${r.kind} ${r.n}`).join(" · ")}
        </p>
      )}
      {(s?.relevantOld.length ?? 0) > 0 && (
        <p className="cm-muted">
          Still relevant, will send on next drain:{" "}
          {s!.relevantOld.map((r) => `${r.kind} → ${r.email} (${dateTime(r.created_at)})`).join("; ")}
        </p>
      )}
      {(s?.held ?? []).map((r) => (
        <Row key={r.id}
          title={`${r.status} · ${r.kind} → ${r.email}`}
          meta={`${dateTime(r.created_at)} · attempts ${r.attempts}${r.last_error ? ` · ${r.last_error}` : ""}`}
          actions={
            <button type="button" className="cm-secondary" disabled={busy}
              onClick={() => void requeue(scope, r.id)}>Requeue</button>
          } />
      ))}
      {((s?.counts.failed ?? 0) + (s?.counts.stale ?? 0)) > 0 && (
        <button type="button" className="cm-secondary" disabled={busy}
          onClick={() => void requeue(scope)}>
          Requeue all failed/stale ({label})
        </button>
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
    <div className="cm-card">
      <SectionHeader title="Email outbox health" />
      <p className="cm-muted">
        Cron email-outbox-drain: {cronText("email-outbox-drain")} ·
        {" "}payment-cashier: {cronText("payment-cashier")}. Non-transactional
        mail older than 48h is held as stale, never sent blindly; payment
        and transactional mail stays relevant.
      </p>
      <p className="cm-muted">
        Email credit estimate, last 7 days: ≈{credit7(status.community) + credit7(status.payment)} credits
        (1 sent email = 1 credit; bounces cost extra)
      </p>
      {block("Community", "community", status.community)}
      {status.payment
        ? block("Payment", "payment", status.payment)
        : (
          <p className="cm-muted">
            <strong>Payment</strong>: could not be read
            {status.paymentError ? ` — ${status.paymentError}` : ""}{" "}
            <button type="button" className="cm-secondary"
              onClick={() => void load()}>Retry</button>
          </p>
        )}
    </div>
  );
}

export function OverviewTab({ notify, moderatorOnly, onNavigate }: {
  notify: (msg: string) => void;
  moderatorOnly?: boolean;
  onNavigate?: (tab: string, selection?: string) => void;
}) {
  const [stats, setStats] = useState<OverviewStats | null>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [focusIdx, setFocusIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmDialog, askConfirm] = useConfirm();
  const [log, setLog] = useState<{ entries: AdminLogEntry[]; total: number; page: number; pages: number } | null>(null);
  const [logFilter, setLogFilter] = useState("");
  const [reviewing, setReviewing] = useState<QueueItem | null>(null);
  const [hidden, setHidden] = useState<{ items: HiddenItem[]; total: number; page: number; pages: number } | null>(null);
  const [hiddenShowAll, setHiddenShowAll] = useState(false);
  const [reason, setReason] = useState("");
  const [reviews, setReviews] = useState<{ id: string; author_name: string; rating: number; body: string; body_pt?: string; status: string }[]>([]);
  const loadReviews = useCallback(async () => {
    try { const r = await call<{ reviews: typeof reviews }>("overview", { action: "reviews" }); setReviews(r.reviews); } catch { /* admin only */ }
  }, []);
  useEffect(() => { if (!moderatorOnly) void loadReviews(); }, [moderatorOnly, loadReviews]);
  const queueRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (page = 1, withStats = true) => {
    try {
      // Parallel (Stage 8 perf): queue + stats in one round trip window,
      // not sequential awaits.
      const [q, , st] = await Promise.all([
        call<Queue>("moderation", { page }),
        call<{ items: HiddenItem[]; total: number; page: number; pages: number }>("moderation", { action: "hidden", page: 1 })
          .then(setHidden).catch(() => setHidden(null)),
        withStats && !moderatorOnly
          ? call<OverviewStats>("overview", {})
          : Promise.resolve(null),
      ]);
      setQueue(q);
      if (st) setStats(st);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load overview.");
    }
  }, [moderatorOnly]);

  useEffect(() => { void load(); }, [load]);
  const loadLog = useCallback(async (page = 1, filter = logFilter) => {
    try {
      setLog(await call("overview", { action: "log", page, filter: filter || undefined }));
    } catch { /* log is admin-only; moderator view simply omits it */ }
  }, [logFilter]);
  useEffect(() => { if (!moderatorOnly) void loadLog(1, ""); }, [moderatorOnly]); // eslint-disable-line

  const loadHidden = async (page: number) => {
    try {
      setHidden(await call("moderation", { action: "hidden", page }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load hidden content.");
    }
  };

  const moderate = async (action: string, targetType: string, targetId: string) => {
    setBusy(true);
    try {
      await call("moderate", { action, target_type: targetType, target_id: targetId, reason: reason || undefined });
      notify(action === "trust" ? "Author trusted; their queued items are approved." : "Done.");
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

  if (!stats && !moderatorOnly) return <div>{error ? <p className="cm-error">{error}</p> : <Skeleton label="Loading overview…" />}</div>;
  const stat = (value: number, label: string, tab: string) => (
    <button type="button" className="cm-stat" onClick={() => onNavigate?.(tab)} title={`Open ${label}`}>
      <strong>{value}</strong><span>{label}</span>
    </button>
  );

  return (
    <>
      {confirmDialog}
      {error && <p className="cm-error">{error}</p>}
      <div className="cm-card">
        <SectionHeader title={<>Moderation queue{queue ? <span className="cm-muted"> ({queue.total})</span> : ""}</>} />
        {queue && queue.total === 0 && <p className="cm-empty cm-empty--compact">Nothing waiting.</p>}
        {queue && queue.items.length > 0 && (
          <>
            <div className="cm-bulkbar">
              <label className="cm-check-inline">
                <input type="checkbox" className="cm-row-check" aria-label="Select page"
                  checked={queue.items.every((i) => checked.has(`${i.kind}:${i.id}`))}
                  onChange={(e) => setChecked(e.target.checked
                    ? new Set(queue.items.map((i) => `${i.kind}:${i.id}`))
                    : new Set())} />{" "}
                Select page
              </label>
              <strong>{checked.size} selected</strong>
              <button type="button" className="cm-secondary" disabled={busy || !checked.size}
                onClick={() => void bulkModerate("bulk-approve")}>Approve selected</button>
              <button type="button" className="cm-secondary" disabled={busy || !checked.size}
                onClick={() => void bulkModerate("bulk-hide")}>Hide selected</button>
              <input aria-label="Moderation reason (audit log)" placeholder="Reason (audit log)"
                value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
              <span className="cm-muted">Keys: j/k move · a approve · h hide</span>
            </div>
            <div ref={queueRef} tabIndex={0} onKeyDown={onQueueKey} aria-label="Moderation queue, keyboard shortcuts j k a h">
              {queue.items.map((item, idx) => (
                <Row
                  key={`${item.kind}:${item.id}`}
                  selected={idx === focusIdx}
                  onClick={() => { setFocusIdx(idx); setReviewing(item); }}
                  title={<>
                    <input type="checkbox" className="cm-row-check" aria-label={`Select ${item.title}`}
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
                    <button type="button" className="cm-ghost" disabled={busy}
                      onClick={(e) => { e.stopPropagation(); setFocusIdx(idx); setReviewing(item); }}>Review</button>
                    <button type="button" className="cm-ghost" disabled={busy}
                      onClick={(e) => { e.stopPropagation(); void moderate("approve", item.kind, item.id); }}>{item.status === "published" ? "Keep" : "Approve"}</button>
                    {item.report_count > 0 && item.status === "published" && (
                      <button type="button" className="cm-ghost" disabled={busy}
                        onClick={(e) => { e.stopPropagation(); void moderate("dismiss", item.kind, item.id); }}>Dismiss reports</button>
                    )}
                    <button type="button" className="cm-ghost" disabled={busy}
                      onClick={(e) => { e.stopPropagation(); void moderate("hide", item.kind, item.id); }}>Hide</button>
                    <button type="button" className="cm-ghost" disabled={busy}
                      onClick={(e) => { e.stopPropagation(); void moderate("trust", "member", item.author_id); }}>Trust author</button>
                  </>}
                />
              ))}
            </div>
          </>
        )}
        {queue && queue.total > 20 && (
          <p className="cm-pager">
            <button type="button" className="cm-ghost" disabled={queue.page <= 1}
              onClick={() => void load(queue.page - 1)} aria-label="Previous page">‹</button>
            <span> Page {queue.page} of {queue.pages} </span>
            <button type="button" className="cm-ghost" disabled={queue.page >= queue.pages}
              onClick={() => void load(queue.page + 1)} aria-label="Next page">›</button>
          </p>
        )}
      </div>

      {/* M4: moderation queue first; stats are secondary on mobile (and desktop). */}
      {stats && <div className="cm-card">
        <div className="cm-stats">
          {stat(stats.member_count, "Members", "members")}
          {stat(stats.joined_30d, "Joined (30d)", "members")}
          {stat(stats.waiting, "Moderation", "overview")}
          {stat(stats.courses, `Courses · ${stats.courses_published} published`, "classroom")}
          {stat(stats.active_invites, "Active invites", "plans")}
        </div>
        <div className="cm-actions">
          {TIER_SLOTS.map((slot) => (
            <Badge key={slot} variant={tierVariant(slot)}>
              {TIER_LABELS[slot]} · {stats.tier_counts[slot] ?? 0}
            </Badge>
          ))}
        </div>
        <p className="cm-muted" style={{ marginTop: 14 }}>
          Visibility: <strong>{stats.visibility === "private" ? "Private" : "Public"}</strong>
          {" — "}{stats.visibility === "private"
            ? "only active members can see inside."
            : "anyone can read the feed and About."}{" "}
          <button type="button" className="cm-ghost" onClick={() => onNavigate?.("settings")}>Settings</button>
        </p>
      </div>}

      {(queue?.signals?.length ?? 0) > 0 && (
        <div className="cm-card">
          <SectionHeader title={<>Identity review<span className="cm-muted"> ({queue!.signals!.length})</span></>} />
          <p className="cm-muted">Ban-evasion signals — these members are not banned, but their content holds until you dismiss.</p>
          <Disclosure title="How it works">
            <p className="cm-muted">Signals come from hashed email/IP matches and join velocity. Ban from Members if the evidence convinces you.</p>
          </Disclosure>
          {queue!.signals!.map((sig) => (
            <Row key={sig.id}
              title={sig.author_name || "Member"}
              badges={<Badge variant="muted">{sig.signal_type.replace(/_/g, " ")}</Badge>}
              meta={<>{sig.detail} · {dateTime(sig.created_at)}</>}
              actions={<>
                <button type="button" className="cm-ghost" disabled={busy}
                  onClick={() => onNavigate?.("members", sig.user_id)}>View member</button>
                <button type="button" className="cm-secondary" disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await call("moderate", { action: "signal-dismiss", target_id: sig.id, reason: reason || undefined });
                      notify("Signal dismissed — member's content publishes normally again.");
                      await load(queue?.page ?? 1);
                    } catch (e) { setError(e instanceof Error ? e.message : "Dismiss failed."); }
                    finally { setBusy(false); }
                  }}>Dismiss — member is fine</button>
              </>} />
          ))}
        </div>
      )}

      <div className="cm-card">
        <SectionHeader title={<>Hidden content{hidden ? <span className="cm-muted"> ({hidden.total})</span> : ""}</>} />
        {hidden && hidden.total === 0 && <p className="cm-empty cm-empty--compact">Nothing hidden.</p>}
        {(hiddenShowAll ? hidden?.items : hidden?.items.slice(0, 5))?.map((item) => (
          <Row key={`${item.kind}:${item.id}`} title={item.title || "(untitled)"}
            badges={<><Badge variant="muted">{item.kind}</Badge>
              {item.category_label && <Badge variant="neutral">{item.category_label}</Badge>}
              {item.hold_reason && <Badge variant="muted">{item.hold_reason}</Badge>}</>}
            meta={<>{item.author_name || "Member"} · {dateTime(item.created_at)}{item.excerpt && item.excerpt !== item.title ? <> — <span className="rich-body" dangerouslySetInnerHTML={{ __html: renderExcerptHtml(item.excerpt, item.excerpt_pt, 240, { mentionNames: item.mention_names }) }} /></> : null}</>}
            actions={<button type="button" className="cm-ghost" disabled={busy}
              onClick={() => void moderate("restore", item.kind, item.id)}>Restore</button>} />
        ))}
        {hidden && !hiddenShowAll && hidden.items.length > 5 && (
          <p className="cm-pager">
            <button type="button" className="cm-ghost" onClick={() => setHiddenShowAll(true)}>
              Show all ({hidden.total})
            </button>
          </p>
        )}
        {hidden && hiddenShowAll && hidden.pages > 1 && (
          <p className="cm-pager">
            <button type="button" className="cm-ghost" disabled={hidden.page <= 1}
              onClick={() => void loadHidden(hidden.page - 1)} aria-label="Previous page">‹</button>
            <span> Page {hidden.page} of {hidden.pages} </span>
            <button type="button" className="cm-ghost" disabled={hidden.page >= hidden.pages}
              onClick={() => void loadHidden(hidden.page + 1)} aria-label="Next page">›</button>
          </p>
        )}
      </div>

      {reviewing && (
        <SidePanel
          title={reviewing.kind === "post" ? "Review post" : "Review comment"}
          onClose={() => setReviewing(null)}
          footer={<>
            <span className="cm-foot-note">
              {reviewing.author_name || "Member"} · {dateTime(reviewing.created_at)}
            </span>
            <button type="button" className="cm-ghost" disabled={busy}
              onClick={() => void moderate("trust", "member", reviewing.author_id)}>
              Trust author
            </button>
            <button type="button" className="cm-secondary" disabled={busy}
              onClick={() => void moderate("hide", reviewing.kind, reviewing.id)}>
              Hide
            </button>
            {reviewing.report_count > 0 && reviewing.status === "published" && (
              <button type="button" className="cm-ghost" disabled={busy}
                onClick={() => void moderate("dismiss", reviewing.kind, reviewing.id)}>
                Dismiss reports
              </button>
            )}
            <button type="button" disabled={busy}
              onClick={() => void moderate("approve", reviewing.kind, reviewing.id)}>
              {reviewing.status === "published" ? "Keep" : "Approve"}
            </button>
          </>}
        >
          <p>
            <Badge variant="muted">{reviewing.kind === "post" ? "Post" : "Comment"}</Badge>{" "}
            {reviewing.category_label && <Badge variant="neutral">{reviewing.category_label}</Badge>}
          </p>
          <h3 style={{ margin: "12px 0 8px", fontSize: 18 }}>{reviewing.title}</h3>
          {reviewing.kind === "comment" && (
            <p className="cm-muted">On “{reviewing.post_title}”</p>
          )}
          {reviewing.hold_reason && <p className="cm-muted">Held: {reviewing.hold_reason}</p>}
          {reviewing.author_history && <p className="cm-muted">Author history: joined {reviewing.author_history.joined_at ? longDate(reviewing.author_history.joined_at) : "—"} · {reviewing.author_history.posts_published} published posts · {reviewing.author_history.comments_published} comments · {reviewing.author_history.posts_hidden + reviewing.author_history.comments_hidden} hidden · {reviewing.author_history.reports_received} reports received · {reviewing.author_history.sanctions} sanctions ({reviewing.author_history.warnings} warnings) · {reviewing.author_history.trusted ? "trusted" : `${reviewing.author_history.approved_count}/3 approvals`}</p>}
          {reviewing.reports.length > 0 && (
            <p className="cm-muted">Reports ({reviewing.report_count}, weight {reviewing.report_weight}):{" "}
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

      {stats && <div className="cm-card">
        <SectionHeader title="Recent members" />
        {stats.recent_members.length === 0 && <p className="cm-empty cm-empty--compact">No members yet.</p>}
        {stats.recent_members.map((m) => (
          <Row
            key={m.user_id}
            title={m.display_name || m.email}
            onClick={() => onNavigate?.("members", m.user_id)}
            badges={<Badge variant={tierVariant(m.tier)}>{TIER_LABELS[m.tier as keyof typeof TIER_LABELS] ?? m.tier}</Badge>}
            meta={<>{m.email} · Joined {longDate(m.joined_at)} · click to manage</>}
          />
        ))}
      </div>}

      {!moderatorOnly && (
        <Disclosure title="System" hint="Email health, reviews, storage, admin actions">
          <EmailHealthPanel notify={notify} />
      {!moderatorOnly && (
        <div className="cm-card">
          <SectionHeader title={<>Member reviews{reviews.length > 0 && <span className="cm-muted"> ({reviews.length})</span>}</>} />
          {reviews.length === 0 && <p className="cm-empty cm-empty--compact">No reviews yet.</p>}
          {reviews.map((r) => (
            <Row key={r.id}
              title={<>{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)} {r.author_name || "Member"}</>}
              badges={r.status === "hidden" ? <Badge variant="muted">hidden</Badge> : undefined}
              meta={r.body ? <span className="rich-body" dangerouslySetInnerHTML={{ __html: renderBodyHtml(r.body, r.body_pt, { mentionNames: (r as { mention_names?: Record<string, string | null> }).mention_names }) }} /> : "—"}
              actions={<button type="button" className="cm-ghost" disabled={busy}
                onClick={async () => { setBusy(true); try { await call("overview", { action: "review-status", id: r.id, status: r.status === "hidden" ? "visible" : "hidden" }); await loadReviews(); notify("Review updated."); } catch (e) { setError(e instanceof Error ? e.message : "Could not update review."); } finally { setBusy(false); } }}>
                {r.status === "hidden" ? "Show" : "Hide"}</button>}
            />
          ))}
        </div>
      )}

      {!moderatorOnly && (
        <div className="cm-card">
          <SectionHeader title="Storage" />
          <p className="cm-muted">Delete uploaded images older than 7 days that no post, course, event, or lesson references.</p>
          <button type="button" className="cm-secondary" disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const dry = await call<{ scanned: number; orphans: number }>("overview", { action: "cleanup-orphans", dry_run: true });
                if (dry.orphans === 0) { notify(`Scanned ${dry.scanned} uploads — no orphans to delete.`); return; }
                const ok = await askConfirm({
                  title: `Delete ${dry.orphans} orphan upload${dry.orphans === 1 ? "" : "s"}?`,
                  body: `Scanned ${dry.scanned} uploads. ${dry.orphans} file(s) older than 7 days are not referenced by any post, course, event, or lesson. Deleting is permanent.`,
                  confirmLabel: "Delete orphans", danger: true,
                });
                if (!ok) return;
                const r = await call<{ scanned: number; deleted: number }>("overview", { action: "cleanup-orphans" });
                notify(`Scanned ${r.scanned} uploads, deleted ${r.deleted} orphans.`);
              } catch { notify("Cleanup failed."); } finally { setBusy(false); }
            }}>
            Clean orphan uploads
          </button>
        </div>
      )}

      {!moderatorOnly && (
        <div className="cm-card">
          <SectionHeader title={<>Admin actions{log ? <span className="cm-muted"> ({log.total})</span> : ""}</>} />
          <div className="cm-filters">
            <select aria-label="Filter by action" value={logFilter}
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
            </select>
          </div>
          {log && log.entries.length === 0 && <p className="cm-empty cm-empty--compact">No admin actions recorded.</p>}
          {log?.entries.map((entry, i) => (
            <Row
              key={i}
              title={entry.action}
              meta={<>{entry.actor_name} → {entry.target_name} · {dateTime(entry.created_at)}{entry.detail ? <> · {entry.detail}</> : null}{entry.reason ? <> · Reason: {entry.reason}</> : null}</>}
            />
          ))}
          {log && log.total > 20 && (
            <p className="cm-pager">
              <button type="button" className="cm-ghost" disabled={log.page <= 1}
                onClick={() => void loadLog(log.page - 1)} aria-label="Previous page">‹</button>
              <span> Page {log.page} of {log.pages} </span>
              <button type="button" className="cm-ghost" disabled={log.page >= log.pages}
                onClick={() => void loadLog(log.page + 1)} aria-label="Next page">›</button>
            </p>
          )}
        </div>
      )}
        </Disclosure>
      )}
    </>
  );
}
