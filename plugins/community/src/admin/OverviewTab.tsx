// Overview tab (Admin Depth C): stats, tier distribution, recent members,
// moderation queue (paginated), recent admin actions. No zero-flash:
// values render only after load.
import { useCallback, useEffect, useState } from "react";
import { call } from "./api";
import { TIER_LABELS, TIER_SLOTS } from "../rules";
import type { CommentRow, OverviewStats, PostRow } from "../rules";

interface Queue {
  posts: PostRow[];
  comments: (CommentRow & { post_title: string })[];
  total: number;
  page: number;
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
      setQueue(await call<Queue>("moderate", { action, target_type: targetType, target_id: targetId }));
      notify("Done.");
      void load(queue?.page ?? 1);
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
        <p className="cm-muted">
          {TIER_SLOTS.map((slot) => `${TIER_LABELS[slot]} ${stats.tier_counts[slot] ?? 0}`).join(" · ")}
        </p>
        <p><a href="/community/sdq" target="_blank" rel="noreferrer">View community ↗</a></p>
        {error && <p className="cm-error">{error}</p>}
      </div>

      <div className="cm-card">
        <strong>Moderation queue{queue ? ` (${queue.total})` : ""}</strong>
        {queue && queue.total === 0 && <p className="cm-muted">Nothing waiting.</p>}
        {queue?.posts.map((post) => (
          <div key={post.id}>
            <p><strong>{post.title}</strong> — {post.author_name || "Member"}</p>
            <p className="cm-muted">{post.body}</p>
            <button type="button" onClick={() => void moderate("approve", "post", post.id)}>Approve</button>{" "}
            <button type="button" onClick={() => void moderate("hide", "post", post.id)}>Hide</button>{" "}
            <button type="button" onClick={() => void moderate("trust", "member", post.author_id)}>Trust author</button>
          </div>
        ))}
        {queue?.comments.map((c) => (
          <div key={c.id}>
            <p>{c.body} — {c.author_name || "Member"} on “{c.post_title}”</p>
            <button type="button" onClick={() => void moderate("approve", "comment", c.id)}>Approve</button>{" "}
            <button type="button" onClick={() => void moderate("hide", "comment", c.id)}>Hide</button>{" "}
            <button type="button" onClick={() => void moderate("trust", "member", c.author_id)}>Trust author</button>
          </div>
        ))}
        {queue && queue.total > 20 && (
          <p className="cm-pager">
            <button type="button" className="cm-ghost" disabled={queue.page <= 1}
              onClick={() => void load(queue.page - 1)}>← Prev</button>
            <span> Page {queue.page} </span>
            <button type="button" className="cm-ghost"
              onClick={() => void load(queue.page + 1)}>Next →</button>
          </p>
        )}
      </div>

      <div className="cm-card">
        <strong>Recent members</strong>
        {stats.recent_members.map((m, i) => (
          <p key={i}>{m.display_name || m.email} · {TIER_LABELS[m.tier as keyof typeof TIER_LABELS] ?? m.tier} · {m.joined_at.slice(0, 10)}</p>
        ))}
      </div>

      {stats.admin_log.length > 0 && (
        <div className="cm-card">
          <strong>Recent admin actions</strong>
          {stats.admin_log.map((entry, i) => (
            <p key={i} className="cm-muted">
              {entry.created_at.slice(0, 16).replace("T", " ")} · {entry.action} · {entry.target}
            </p>
          ))}
        </div>
      )}
    </>
  );
}
