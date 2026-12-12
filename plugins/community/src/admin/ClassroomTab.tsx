// Classroom tab (Admin Depth B): course manager — list, edit, draft/publish,
// reorder, modules, lessons with full Tiptap editor, completion stats.
import { useCallback, useEffect, useState } from "react";
import { call } from "./api";
import { MediaPicker } from "./MediaPicker";
import { LessonEditor } from "../LessonEditor";
import { TIER_LABELS, TIER_SLOTS } from "../rules";
import type { CourseRow, LessonRow, ModuleRow } from "../rules";
import { Badge, EmptyState, OverflowMenu, Row, SectionHeader, statusVariant, tierVariant } from "./ui";

interface CourseForm {
  id: string;
  title: string;
  description: string;
  required_tier: string;
  cover_url: string;
  status: string;
}

const emptyCourse: CourseForm = {
  id: "", title: "", description: "", required_tier: "premium", cover_url: "", status: "draft",
};

export function ClassroomTab({ notify }: { notify: (msg: string) => void }) {
  const [courses, setCourses] = useState<CourseRow[]>([]);
  const [form, setForm] = useState<CourseForm | null>(null);
  const [selected, setSelected] = useState("");
  const [modules, setModules] = useState<ModuleRow[]>([]);
  const [lessons, setLessons] = useState<LessonRow[]>([]);
  const [moduleTitle, setModuleTitle] = useState("");
  const [editingLesson, setEditingLesson] = useState<LessonRow | "new" | null>(null);
  const [lessonTitle, setLessonTitle] = useState("");
  const [lessonVideo, setLessonVideo] = useState("");
  const [lessonModule, setLessonModule] = useState("");
  const [lessonJson, setLessonJson] = useState("");
  const [error, setError] = useState("");

  const loadCourses = useCallback(async () => {
    try {
      setCourses(await call<CourseRow[]>("classroom", { action: "list-admin" }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load courses.");
    }
  }, []);

  useEffect(() => { void loadCourses(); }, [loadCourses]);

  const loadDetail = useCallback(async (courseId: string) => {
    if (!courseId) { setModules([]); setLessons([]); return; }
    const [mods, less] = await Promise.all([
      call<ModuleRow[]>("classroom", { action: "list-modules", course_id: courseId }),
      call<LessonRow[]>("classroom", { action: "list-lessons", course_id: courseId }),
    ]);
    setModules(mods);
    setLessons(less);
  }, []);

  // Only course-level actions return the course list; module/lesson actions
  // return their own rows and must never overwrite `courses` (audit C2).
  const COURSE_ACTIONS = new Set(["create-course", "update-course", "delete-course", "delete-lesson", "update-lesson", "reorder"]);
  const act = async (body: Record<string, unknown>, msg?: string): Promise<boolean> => {
    try {
      setError("");
      const out = await call<CourseRow[]>("classroom", body);
      if (COURSE_ACTIONS.has(String(body.action)) && Array.isArray(out)) setCourses(out);
      if (msg) notify(msg);
      if (selected) await loadDetail(selected);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
      return false;
    }
  };

  const saveCourse = async () => {
    if (!form) return;
    const ok = await act(
      form.id
        ? { action: "update-course", course_id: form.id, ...form }
        : { action: "create-course", ...form },
      form.id ? "Course saved." : "Course created.",
    );
    if (!ok) return; // keep form open with edits intact (audit C6)
    setForm(null);
    await loadCourses();
  };

  const openLesson = (lesson: LessonRow | "new") => {
    setEditingLesson(lesson);
    if (lesson === "new") {
      setLessonTitle(""); setLessonVideo(""); setLessonModule(""); setLessonJson("");
    } else {
      setLessonTitle(lesson.title);
      setLessonVideo(lesson.video_url);
      setLessonModule(lesson.module_id ?? "");
      setLessonJson(lesson.body_json);
    }
  };

  const saveLesson = async () => {
    if (!editingLesson || !selected) return;
    const body = editingLesson === "new"
      ? { action: "create-lesson", course_id: selected, module_id: lessonModule || undefined, title: lessonTitle, body_json: lessonJson, video_url: lessonVideo }
      : { action: "update-lesson", lesson_id: editingLesson.id, module_id: lessonModule || undefined, title: lessonTitle, body_json: lessonJson, video_url: lessonVideo };
    const ok = await act(body, "Lesson saved.");
    if (!ok) return; // keep editor + localStorage draft on failure (audit C6)
    try { localStorage.removeItem(`sdq-lesson-draft:${editingLesson === "new" ? `new:${selected}` : editingLesson.id}`); } catch { /* ignore */ }
    setEditingLesson(null);
  };

  const move = (target: string, targetId: string, direction: string) =>
    void act({ action: "reorder", target, target_id: targetId, direction, course_id: selected || undefined });

  return (
    <div className="cm-card sec-classroom">
      <SectionHeader
        title="Classroom"
        action={!form && (
          <button type="button" className="cm-secondary" onClick={() => setForm({ ...emptyCourse })}>New course</button>
        )}
      />
      {error && <p className="cm-error">{error}</p>}
      {courses.length === 0 && !form && <EmptyState>No courses yet.</EmptyState>}
      {courses.map((c) => (
        <Row
          key={c.id}
          title={c.title}
          badges={<>
            <Badge variant={tierVariant(c.required_tier)}>{TIER_LABELS[c.required_tier]}</Badge>
            <Badge variant={statusVariant(c.status)}>{c.status}</Badge>
          </>}
          meta={<>{c.lesson_count} lessons · {c.completions} completions</>}
          actions={<>
            <button type="button" className="cm-icon-btn" aria-label="Move up" onClick={() => move("course", c.id, "up")}>↑</button>
            <button type="button" className="cm-icon-btn" aria-label="Move down" onClick={() => move("course", c.id, "down")}>↓</button>
            <button type="button" className="cm-ghost" onClick={() => setForm({
              id: c.id, title: c.title, description: c.description,
              required_tier: c.required_tier, cover_url: c.cover_url, status: c.status,
            })}>Edit</button>
            <button type="button" className="cm-ghost" onClick={() => {
              setSelected(c.id);
              setEditingLesson(null);
              void loadDetail(c.id);
            }}>Lessons</button>
            <OverflowMenu>
              <button type="button" className="cm-danger" onClick={() => {
                if (window.confirm(`Delete course "${c.title}" with all lessons, modules, and progress?`))
                  void act({ action: "delete-course", course_id: c.id }, "Course deleted.");
              }}>Delete course</button>
            </OverflowMenu>
          </>}
        />
      ))}
      {form && (
        <div className="cm-tier">
          <h3>{form.id ? "Edit course" : "New course"}</h3>
          <label>Title</label>
          <input value={form.title} maxLength={200} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <label>Description</label>
          <textarea rows={3} value={form.description} maxLength={2000}
            onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <MediaPicker label="Cover image" value={form.cover_url}
            onChange={(url) => setForm({ ...form, cover_url: url })} />
          <div className="cm-form-grid">
            <div className="cm-field">
              <label>Required tier</label>
              <select value={form.required_tier} onChange={(e) => setForm({ ...form, required_tier: e.target.value })}>
                {TIER_SLOTS.map((slot) => <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>)}
              </select>
            </div>
            <div className="cm-field">
              <label>Status</label>
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="draft">Draft (members cannot see it)</option>
                <option value="published">Published</option>
              </select>
            </div>
          </div>
          <div className="cm-actions">
            <button type="button" disabled={!form.title.trim()} onClick={() => void saveCourse()}>
              {form.id ? "Save course" : "Create course"}
            </button>
            <button type="button" className="cm-ghost" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}

      {selected && (
        <div className="cm-tier">
          <h3>{courses.find((c) => c.id === selected)?.title ?? "Course"} — modules & lessons</h3>
          {modules.map((m) => (
            <Row
              key={m.id}
              title={m.title}
              badges={<Badge variant="muted">Module</Badge>}
              actions={<>
                <button type="button" className="cm-icon-btn" aria-label="Move up" onClick={() => move("module", m.id, "up")}>↑</button>
                <button type="button" className="cm-icon-btn" aria-label="Move down" onClick={() => move("module", m.id, "down")}>↓</button>
                <button type="button" className="cm-ghost" onClick={() => {
                  const title = window.prompt("Module title", m.title);
                  if (title) void act({ action: "rename-module", module_id: m.id, course_id: selected, title }, "Module renamed.");
                }}>Rename</button>
                <OverflowMenu>
                  <button type="button" className="cm-danger" onClick={() => {
                    if (window.confirm(`Delete module "${m.title}"? Lessons stay, ungrouped.`))
                      void act({ action: "delete-module", module_id: m.id, course_id: selected }, "Module deleted.");
                  }}>Delete module</button>
                </OverflowMenu>
              </>}
            />
          ))}
          <div className="cm-filters">
            <input value={moduleTitle} placeholder="New module title"
              onChange={(e) => setModuleTitle(e.target.value)} />
            <button type="button" className="cm-secondary" disabled={!moduleTitle.trim()} onClick={() => {
              void act({ action: "create-module", course_id: selected, title: moduleTitle }, "Module created.");
              setModuleTitle("");
            }}>Create module</button>
          </div>

          {lessons.length === 0 && !editingLesson && <EmptyState>No lessons yet.</EmptyState>}
          {lessons.map((l) => (
            <Row
              key={l.id}
              title={l.title}
              meta={l.module_id ? modules.find((m) => m.id === l.module_id)?.title : undefined}
              actions={<>
                <button type="button" className="cm-icon-btn" aria-label="Move up" onClick={() => move("lesson", l.id, "up")}>↑</button>
                <button type="button" className="cm-icon-btn" aria-label="Move down" onClick={() => move("lesson", l.id, "down")}>↓</button>
                <button type="button" className="cm-ghost" onClick={() => openLesson(l)}>Edit</button>
                <OverflowMenu>
                  <button type="button" className="cm-danger" onClick={() => {
                    if (window.confirm(`Delete lesson "${l.title}" and its progress?`))
                      void act({ action: "delete-lesson", lesson_id: l.id }, "Lesson deleted.");
                  }}>Delete lesson</button>
                </OverflowMenu>
              </>}
            />
          ))}
          {!editingLesson && (
            <button type="button" onClick={() => openLesson("new")}>Add lesson</button>
          )}
          {editingLesson && (
            <div>
              <label>Lesson title</label>
              <input value={lessonTitle} maxLength={200} onChange={(e) => setLessonTitle(e.target.value)} />
              <label>Module</label>
              <select value={lessonModule} onChange={(e) => setLessonModule(e.target.value)}>
                <option value="">No module</option>
                {modules.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
              </select>
              <label>Video URL (YouTube/Vimeo, optional)</label>
              <input value={lessonVideo} onChange={(e) => setLessonVideo(e.target.value)} />
              <label>Lesson content</label>
              <LessonEditor
                key={editingLesson === "new" ? `new:${selected}` : editingLesson.id}
                initialJson={editingLesson === "new" ? "" : editingLesson.body_json}
                draftKey={editingLesson === "new" ? `new:${selected}` : editingLesson.id}
                onChange={setLessonJson}
              />
              <div className="cm-actions">
                <button type="button" disabled={!lessonTitle.trim()} onClick={() => void saveLesson()}>
                  Save lesson
                </button>
                <button type="button" className="cm-ghost" onClick={() => setEditingLesson(null)}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
