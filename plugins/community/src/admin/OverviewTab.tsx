// Overview tab (Admin Depth C): stats, tier distribution, recent members,
// moderation queue (paginated), recent admin actions. No zero-flash:
// values render only after load.
import { useCallback, useEffect, useState } from "react";
import { call } from "./api";
import { TIER_LABELS, TIER_SLOTS } from "../rules";
import type { CommentRow, OverviewStats, PostRow } from "../rules";
import { Badge, EmptyState, Row, SectionHeader, tierVariant } from "./ui";

interface Queue {
  posts: PostRow[];
  comments: (CommentRow & { post_title: string })[];
  total: number;
  page: number;
  pages: number;
}

export function OverviewTab({ notify }: { notify: (msg: string) => void }) {
  const [stats, setStats] = useState<OverviewStats | null>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async (page = 1) => {
    try {
      const [s, q] = await Promise.all([
        call<OverviewStats>("overview", {}),
        call<Queue>("moderation", { page }),
      ]);
      setStats(s);
      setQueue(q);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load overview.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const moderate = async (action: string, targetType: string, targetId: string) => {
    try {
      await call<Queue>("moderate", { action, target_type: targetType, target_id: targetId });
      notify("Done.");
      void load(queue?.page ?? 1); // stay on current page (audit C7)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Moderation failed.");
    }
  };

  if (!stats) return <div className="cm-card"><p className="cm-muted">Loading overview…</p>{error && <p className="cm-error">{error}</p>}</div>;

  return (
    <>
      <div className="cm-card">
        <div className="cm-stats">
          <div><strong>{stats.member_count}</strong><span>Members</span></div>
          <div><strong>{stats.joined_30d}</strong><span>Joined (30d)</span></div>
          <div><strong>{stats.waiting}</strong><span>Waiting for moderation</span></div>
          <div><strong>{stats.courses}</strong><span>Courses</span></div>
          <div><strong>{stats.active_invites}</strong><span>Active invites</span></div>
        </div>
        <div className="cm-actions">
          {TIER_SLOTS.map((slot) => (
            <Badge key={slot} variant={tierVariant(slot)}>
              {TIER_LABELS[slot]} · {stats.tier_counts[slot] ?? 0}
            </Badge>
          ))}
        </div>
        {error && <p className="cm-error">{error}</p>}
      </div>

      <div className="cm-card">
        <SectionHeader title={<>Moderation queue{queue ? <span className="cm-muted"> ({queue.total})</span> : ""}</>} />
        {queue && queue.total === 0 && <EmptyState>Nothing waiting.</EmptyState>}
        {queue?.posts.map((post) => (
          <Row
            key={post.id}
            title={post.title}
            badges={<Badge variant="muted">Post</Badge>}
            meta={<>{post.author_name || "Member"} — {post.body}</>}
            actions={<>
              <button type="button" className="cm-ghost" onClick={() => void moderate("approve", "post", post.id)}>Approve</button>
              <button type="button" className="cm-ghost" onClick={() => void moderate("hide", "post", post.id)}>Hide</button>
              <button type="button" className="cm-ghost" onClick={() => void moderate("trust", "member", post.author_id)}>Trust author</button>
            </>}
          />
        ))}
        {queue?.comments.map((c) => (
          <Row
            key={c.id}
            title={c.body}
            badges={<Badge variant="muted">Comment</Badge>}
            meta={<>{c.author_name || "Member"} on “{c.post_title}”</>}
            actions={<>
              <button type="button" className="cm-ghost" onClick={() => void moderate("approve", "comment", c.id)}>Approve</button>
              <button type="button" className="cm-ghost" onClick={() => void moderate("hide", "comment", c.id)}>Hide</button>
              <button type="button" className="cm-ghost" onClick={() => void moderate("trust", "member", c.author_id)}>Trust author</button>
            </>}
          />
        ))}
        {queue && queue.total > 20 && (
          <p className="cm-pager">
            <button type="button" className="cm-ghost" disabled={queue.page <= 1}
              onClick={() => void load(queue.page - 1)}>← Prev</button>
            <span> Page {queue.page} of {queue.pages} </span>
            <button type="button" className="cm-ghost" disabled={queue.page >= queue.pages}
              onClick={() => void load(queue.page + 1)}>Next →</button>
          </p>
        )}
      </div>

      <div className="cm-card">
        <SectionHeader title="Recent members" />
        {stats.recent_members.length === 0 && <EmptyState>No members yet.</EmptyState>}
        {stats.recent_members.map((m, i) => (
          <Row
            key={i}
            title={m.display_name || m.email}
            badges={<Badge variant={tierVariant(m.tier)}>{TIER_LABELS[m.tier as keyof typeof TIER_LABELS] ?? m.tier}</Badge>}
            meta={<>Joined {m.joined_at.slice(0, 10)}</>}
          />
        ))}
      </div>

      {stats.admin_log.length > 0 && (
        <div className="cm-card">
          <SectionHeader title="Recent admin actions" />
          {stats.admin_log.map((entry, i) => (
            <Row
              key={i}
              title={entry.action}
              meta={<>{entry.target} · {entry.created_at.slice(0, 16).replace("T", " ")}</>}
            />
          ))}
        </div>
      )}
    </>
  );
}
