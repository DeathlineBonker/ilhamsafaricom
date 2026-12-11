// Community dashboard, Slice 1: member count, editable name/description,
// locked slug, member list. English only, like every community surface.
import { useCallback, useEffect, useState } from "react";
import type { Category, CommunitySummary, PostRow, CommentRow, TierRow, InviteRow, CourseRow, ModuleRow, LessonRow } from "./rules";
import { TIER_LABELS, TIER_SLOTS } from "./rules";
import { LessonEditor } from "./LessonEditor";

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
.cm-root{max-width:880px;margin:0 auto;padding:24px}
.cm-root h1{font-size:22px;margin:0 0 4px}
.cm-muted{opacity:.65;font-size:13px}
.cm-card{border:1px solid rgba(127,127,127,.3);border-radius:12px;padding:20px;margin-top:16px}
.cm-card>strong{font-size:16px}
.cm-root label{display:block;font-size:13px;font-weight:600;margin:14px 0 4px}
.cm-root input:not([type=checkbox]),.cm-root textarea,.cm-root select{width:100%;box-sizing:border-box;padding:9px 11px;border-radius:8px;border:1px solid rgba(127,127,127,.45);background:transparent;color:inherit;font:inherit}
.cm-root button{margin-top:14px;padding:8px 18px;border-radius:8px;border:0;cursor:pointer;font-weight:700;font:inherit;background:#1c1a18;color:#fbf9f5}
.cm-root button.cm-danger{background:transparent;color:#c0392b;border:1px solid rgba(192,57,43,.5);padding:5px 12px;margin-top:0}
.cm-root table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}
.cm-root th,.cm-root td{text-align:left;padding:7px 8px;border-bottom:1px solid rgba(127,127,127,.2);vertical-align:middle}
.cm-error{color:#c0392b;font-size:13px;margin-top:10px}
.cm-ok{color:#1e8449;font-size:13px;margin-top:10px}
.cm-tier{border:1px solid rgba(127,127,127,.25);border-radius:10px;padding:16px;margin-top:14px}
.cm-tier h3{margin:0;font-size:15px}
.cm-check{display:flex;gap:8px;align-items:center;margin-top:14px;font-size:13px;font-weight:600}
.cm-stats{display:flex;gap:28px;margin-top:14px;flex-wrap:wrap}
.cm-stats strong{font-size:20px;display:block}
.cm-stats span{font-size:12px;opacity:.65}
.cm-root button:disabled{opacity:.35;cursor:not-allowed}
.cm-tabs{display:flex;gap:6px;flex-wrap:wrap;margin-top:18px;border-bottom:1px solid rgba(127,127,127,.3);padding-bottom:10px}
.cm-tabs button{margin-top:0;background:transparent;color:inherit;border:1px solid rgba(127,127,127,.35)}
.cm-tabs button.cm-tab--on{background:#1c1a18;color:#fbf9f5}
.tab-overview .sec-members,.tab-overview .sec-plans,.tab-overview .sec-invites,.tab-overview .sec-classroom,.tab-overview .sec-categories,.tab-overview .sec-settings{display:none}
.tab-members .sec-overview,.tab-members .sec-moderation,.tab-members .sec-plans,.tab-members .sec-invites,.tab-members .sec-classroom,.tab-members .sec-settings{display:none}
.tab-classroom .sec-overview,.tab-classroom .sec-moderation,.tab-classroom .sec-members,.tab-classroom .sec-plans,.tab-classroom .sec-invites,.tab-classroom .sec-categories,.tab-classroom .sec-settings{display:none}
.tab-plans .sec-overview,.tab-plans .sec-moderation,.tab-plans .sec-members,.tab-plans .sec-classroom,.tab-plans .sec-categories,.tab-plans .sec-settings{display:none}
.tab-settings .sec-overview,.tab-settings .sec-moderation,.tab-settings .sec-members,.tab-settings .sec-plans,.tab-settings .sec-invites,.tab-settings .sec-classroom,.tab-settings .sec-categories{display:none}
.cm-toast{position:sticky;top:12px;background:#1c1a18;color:#fbf9f5;padding:10px 16px;border-radius:10px;font-size:13.5px;z-index:5}
.cm-editor{border:1px solid rgba(127,127,127,.3);border-radius:12px;margin:6px 0 12px;overflow:hidden}
.cm-toolbar{display:flex;flex-wrap:wrap;gap:2px;padding:6px;background:rgba(127,127,127,.08);border-bottom:1px solid rgba(127,127,127,.2)}
.cm-root button.cm-tool{margin-top:0;padding:5px 11px;background:transparent;color:inherit;border:0;border-radius:7px;font-size:13px}
.cm-root button.cm-tool--on{background:rgba(127,127,127,.25)}
.cm-editor .tiptap{padding:20px 22px;min-height:260px;outline:none;line-height:1.75;font-size:16.5px}
.cm-editor .tiptap p.is-editor-empty:first-child::before{content:attr(data-placeholder);opacity:.4;float:left;height:0;pointer-events:none}
.cm-editor .tiptap ul{list-style:disc;padding-left:1.4em}
.cm-editor .tiptap ol{list-style:decimal;padding-left:1.4em}
.cm-editor .tiptap blockquote{border-left:3px solid rgba(127,127,127,.4);margin-left:0;padding-left:1em;opacity:.85}
.cm-editor .tiptap img{max-width:100%;border-radius:8px}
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
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [inviteTier, setInviteTier] = useState("premium");
  const [inviteEmail, setInviteEmail] = useState("");
  const [courses, setCourses] = useState<CourseRow[]>([]);
  const [courseTitle, setCourseTitle] = useState("");
  const [courseTier, setCourseTier] = useState("premium");
  const [lessonCourse, setLessonCourse] = useState("");
  const [lessonTitle, setLessonTitle] = useState("");
  const [lessonBody, setLessonBody] = useState("");
  const [lessonVideo, setLessonVideo] = useState("");
  const [courseCover, setCourseCover] = useState("");
  const [modules, setModules] = useState<ModuleRow[]>([]);
  const [moduleTitle, setModuleTitle] = useState("");
  const [lessonModule, setLessonModule] = useState("");
  const [lessonJson, setLessonJson] = useState("");
  const [editorReset, setEditorReset] = useState(0);
  const [summary, setSummary] = useState<CommunitySummary | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("overview");
  const [toast, setToast] = useState("");
  const [lessons, setLessons] = useState<LessonRow[]>([]);
  const notify = (msg: string) => { setToast(msg); window.setTimeout(() => setToast(""), 3200); };

  const load = useCallback(async () => {
    try {
      const data = await call<CommunitySummary>("summary", {});
      setSummary(data);
      setQueue(await call<Queue>("moderation", {}));
      setCategories(await call<Category[]>("categories", { action: "create" }));
      setTiers(await call<TierRow[]>("tiers", { action: "list" }));
      setInvites(await call<InviteRow[]>("invites", { action: "list" }));
      setCourses(await call<CourseRow[]>("classroom", { action: "list" }));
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
      setSaved(true); notify("Settings saved.");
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
      notify("Plan saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
    }
  };
  const createInvite = async (byEmail: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      setInvites(await call<InviteRow[]>("invites", byEmail
        ? { action: "email", tier: inviteTier, email: inviteEmail }
        : { action: "create", tier: inviteTier, max_uses: 1 }));
      if (byEmail) setInviteEmail("");
      notify(byEmail ? "Email invite sent." : "Invite link created.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invite failed.");
    } finally { setBusy(false); }
  };
  const revokeInvite = async (id: string) => {
    if (!window.confirm("Revoke this invite?")) return;
    try {
      setInvites(await call<InviteRow[]>("invites", { action: "revoke", id }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Revoke failed.");
    }
  };
  const classroomAction = async (body: Record<string, unknown>) => {
    try {
      const out = await call<unknown>("classroom", body);
      if (Array.isArray(out) && (out.length === 0 || "required_tier" in (out[0] as object))) {
        setCourses(out as CourseRow[]);
      } else {
        setCourses(await call<CourseRow[]>("classroom", { action: "list" }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Classroom action failed.");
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
    if (!window.confirm("Delete this category?")) return;
    try {
      setCategories(await call<Category[]>("categories", { action: "delete", id }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete category.");
    }
  };

  return (
    <div className={`cm-root tab-${tab}`}>
      <style>{css}</style>
      <h1>Community</h1>
      <p className="cm-muted">
        {summary
          ? `${summary.member_count} member${summary.member_count === 1 ? "" : "s"} · /community/${summary.community.slug} (slug locked at setup)`
          : "Loading…"}
      </p>
      {toast && <p className="cm-toast">{toast}</p>}
      {error && <p className="cm-error">{error}</p>}
      <div className="cm-tabs">
        {[["overview", "Overview"], ["members", "Members"], ["classroom", "Classroom"], ["plans", "Plans & Invites"], ["settings", "Settings"]].map(([id, label]) => (
          <button key={id} type="button" className={tab === id ? "cm-tab--on" : ""}
            onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>
      <div className="cm-card sec-overview">
        <strong>{summary ? summary.community.name : "Loading…"}</strong>
        <div className="cm-stats">
          <div><strong>{summary?.member_count ?? "—"}</strong><span>Members</span></div>
          <div><strong>{queue.posts.length + queue.comments.length}</strong><span>Waiting for moderation</span></div>
          <div><strong>{courses.length}</strong><span>Courses</span></div>
          <div><strong>{invites.filter((i) => i.status === "active").length}</strong><span>Active invites</span></div>
        </div>
        <p><a href="/community/sdq" target="_blank" rel="noreferrer">View community ↗</a></p>
      </div>
      <div className="cm-card sec-settings">
        <label htmlFor="cm-name">Community name</label>
        <input id="cm-name" disabled={!summary} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <label htmlFor="cm-desc">Description</label>
        <textarea
          id="cm-desc"
          disabled={!summary}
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
      <div className="cm-card sec-members">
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
                <th>Tier</th><th>Joined</th>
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
      <div className="cm-card sec-moderation">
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
      <div className="cm-card sec-plans">
        <strong>Plans</strong>
        {tiers.map((tier) => (
          <div key={tier.slot} className="cm-tier">
            <h3>{TIER_LABELS[tier.slot]}</h3>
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
            <label className="cm-check">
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
      <div className="cm-card sec-invites">
        <strong>Invites</strong>
        <label>Tier</label>
        <select value={inviteTier} onChange={(e) => setInviteTier(e.target.value)}>
          {TIER_SLOTS.map((slot) => (
            <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
          ))}
        </select>
        <button type="button" onClick={() => void createInvite(false)}>Create invite link</button>
        <label>Email invite</label>
        <input type="email" value={inviteEmail} placeholder="person@example.com"
          onChange={(e) => setInviteEmail(e.target.value)} />
        <button type="button" disabled={!inviteEmail.trim()} onClick={() => void createInvite(true)}>
          Send email invite
        </button>
        {invites.map((inv) => (
          <p key={inv.id}>
            {TIER_LABELS[inv.tier]} · {inv.email ?? "link"} · {inv.uses}/{inv.max_uses} used · {inv.status}
            {inv.status === "active" && (
              <> · <code>{`${window.location.origin}/community/sdq/join?invite=${inv.code}`}</code>{" "}
              <button type="button" className="cm-danger" onClick={() => void revokeInvite(inv.id)}>Revoke</button></>
            )}
          </p>
        ))}
      </div>
      <div className="cm-card sec-classroom">
        <strong>Classroom</strong>
        {courses.map((c) => (
          <p key={c.id}>
            <strong>{c.title}</strong> · {TIER_LABELS[c.required_tier]} · {c.lesson_count} lessons{" "}
            <button type="button" className="cm-danger"
              onClick={() => { if (window.confirm(`Delete course "${c.title}" and all its lessons?`)) void classroomAction({ action: "delete-course", course_id: c.id }); }}>
              Delete
            </button>
          </p>
        ))}
        <label>New course</label>
        <input value={courseTitle} placeholder="Course title" maxLength={200}
          onChange={(e) => setCourseTitle(e.target.value)} />
        <label>Cover image URL</label>
        <input value={courseCover} onChange={(e) => setCourseCover(e.target.value)} />
        <label>Required tier</label>
        <select value={courseTier} onChange={(e) => setCourseTier(e.target.value)}>
          {TIER_SLOTS.map((slot) => (
            <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>
          ))}
        </select>
        <button type="button" disabled={!courseTitle.trim()}
          onClick={() => { void classroomAction({ action: "create-course", title: courseTitle, required_tier: courseTier, cover_url: courseCover }); setCourseTitle(""); setCourseCover(""); }}>
          Create course
        </button>
        {lessons.length > 0 && (
          <>
            <label>Lessons in selected course</label>
            {lessons.map((l) => (
              <p key={l.id}>
                {l.title}{" "}
                <button type="button" className="cm-danger"
                  onClick={() => {
                    if (!window.confirm(`Delete lesson "${l.title}"?`)) return;
                    void classroomAction({ action: "delete-lesson", lesson_id: l.id })
                      .then(() => setLessons(lessons.filter((x) => x.id !== l.id)));
                  }}>
                  Delete
                </button>
              </p>
            ))}
          </>
        )}
        <label>Add lesson to</label>
        <select value={lessonCourse} onChange={(e) => {
            setLessonCourse(e.target.value);
            setLessonModule("");
            if (e.target.value) {
              void call<ModuleRow[]>("classroom", { action: "list-modules", course_id: e.target.value })
                .then(setModules).catch(() => setModules([]));
              void call<LessonRow[]>("classroom", { action: "list-lessons", course_id: e.target.value })
                .then(setLessons).catch(() => setLessons([]));
            }
          }}>
          <option value="">Choose course</option>
          {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
        <label>Module</label>
        <select value={lessonModule} onChange={(e) => setLessonModule(e.target.value)}>
          <option value="">No module</option>
          {modules.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
        </select>
        <input value={moduleTitle} placeholder="New module title"
          onChange={(e) => setModuleTitle(e.target.value)} />
        <button type="button" disabled={!lessonCourse || !moduleTitle.trim()}
          onClick={() => {
            void call<ModuleRow[]>("classroom", { action: "create-module", course_id: lessonCourse, title: moduleTitle })
              .then(setModules).catch(() => undefined);
            setModuleTitle("");
          }}>
          Create module
        </button>
        <label>Lesson title</label>
        <input value={lessonTitle} maxLength={200} onChange={(e) => setLessonTitle(e.target.value)} />
        <label>Video URL (YouTube/Vimeo, optional)</label>
        <input value={lessonVideo} onChange={(e) => setLessonVideo(e.target.value)} />
        <label>Lesson content</label>
        <LessonEditor resetKey={editorReset} onChange={setLessonJson} />
        <button type="button" disabled={!lessonCourse || !lessonTitle.trim()}
          onClick={() => {
            void classroomAction({ action: "create-lesson", course_id: lessonCourse, module_id: lessonModule || undefined, title: lessonTitle, body_json: lessonJson, video_url: lessonVideo });
            setLessonTitle(""); setLessonVideo(""); setLessonJson(""); setEditorReset((n) => n + 1);
          }}>
          Add lesson
        </button>
      </div>
      <div className="cm-card sec-categories">
        <strong>Feed categories</strong>
        {categories.map((c) => (
          <p key={c.id}>
            {c.label}{" "}
            <button type="button" className="cm-danger" onClick={() => void removeCategory(c.id)}>Delete</button>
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
