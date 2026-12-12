// Classroom tab: master-detail — course list left (own scroll), editor +
// modules/lessons in sticky detail pane. URL selection, dirty guard,
// confirm dialog, per-action busy. Server search/pagination is Stage 3.
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "./api";
import { MediaPicker } from "./MediaPicker";
import { LessonEditor } from "../LessonEditor";
import { TIER_LABELS, TIER_SLOTS } from "../rules";
import type { CourseRow, LessonRow, ModuleRow } from "../rules";
import {
  Badge, EmptyState, MasterDetail, OverflowMenu, Row, SectionHeader,
  statusVariant, tierVariant, useConfirm,
} from "./ui";

interface CourseForm {
  id: string; title: string; description: string;
  required_tier: string; cover_url: string; status: string;
}
const emptyCourse: CourseForm = {
  id: "", title: "", description: "", required_tier: "premium", cover_url: "", status: "draft",
};

export function ClassroomTab({ notify, selection, onSelect, onDirtyChange }: {
  notify: (msg: string) => void;
  selection: string;
  onSelect: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [courses, setCourses] = useState<CourseRow[]>([]);
  const [form, setForm] = useState<CourseForm | null>(null);
  const [formSaved, setFormSaved] = useState("");
  const [modules, setModules] = useState<ModuleRow[]>([]);
  const [lessons, setLessons] = useState<LessonRow[]>([]);
  const [moduleTitle, setModuleTitle] = useState("");
  const [renamingModule, setRenamingModule] = useState<{ id: string; title: string } | null>(null);
  const [editingLesson, setEditingLesson] = useState<LessonRow | "new" | null>(null);
  const [lessonTitle, setLessonTitle] = useState("");
  const [lessonVideo, setLessonVideo] = useState("");
  const [lessonModule, setLessonModule] = useState("");
  const [lessonJson, setLessonJson] = useState("");
  const [lessonSaved, setLessonSaved] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [dialog, ask] = useConfirm();
  const selected = selection;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const formDirty = !!form && JSON.stringify(form) !== formSaved;
  const lessonDirty = !!editingLesson &&
    JSON.stringify([lessonTitle, lessonVideo, lessonModule, lessonJson]) !== lessonSaved;
  const dirty = formDirty || lessonDirty;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const guardDirty = async (): Promise<boolean> => {
    if (!dirty) return true;
    const ok = await ask({
      title: "Discard unsaved changes?",
      body: "Your edits here are not saved yet.",
      confirmLabel: "Discard changes", danger: true,
    });
    if (ok) { setForm(null); setEditingLesson(null); }
    return ok;
  };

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
    if (selectedRef.current === courseId) { setModules(mods); setLessons(less); }
  }, []);
  useEffect(() => { void loadDetail(selected); }, [selected, loadDetail]);

  const COURSE_ACTIONS = new Set([
    "create-course", "update-course", "delete-course", "delete-lesson",
    "update-lesson", "reorder", "duplicate-course", "duplicate-lesson",
  ]);
  const act = async (body: Record<string, unknown>, msg?: string): Promise<boolean> => {
    const key = `${body.action}:${body.course_id ?? body.lesson_id ?? body.module_id ?? body.target_id ?? ""}`;
    setBusy(key);
    try {
      setError("");
      const out = await call<CourseRow[]>("classroom", body);
      if (COURSE_ACTIONS.has(String(body.action)) && Array.isArray(out)) setCourses(out);
      if (msg) notify(msg);
      if (selectedRef.current) await loadDetail(selectedRef.current);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
      return false;
    } finally {
      setBusy("");
    }
  };

  const openCourseForm = async (c: CourseRow | null) => {
    if (!(await guardDirty())) return;
    const next = c
      ? { id: c.id, title: c.title, description: c.description, required_tier: c.required_tier, cover_url: c.cover_url, status: c.status }
      : { ...emptyCourse };
    setForm(next);
    setFormSaved(JSON.stringify(next));
    if (c && c.id !== selected) onSelect(c.id);
  };

  const saveCourse = async () => {
    if (!form) return;
    const ok = await act(
      form.id
        ? { action: "update-course", course_id: form.id, ...form }
        : { action: "create-course", ...form },
      form.id ? "Course saved." : "Course created.",
    );
    if (!ok) return;
    setFormSaved(JSON.stringify(form));
    setForm(null);
    await loadCourses();
  };

  const openLesson = async (lesson: LessonRow | "new") => {
    if (lessonDirty && !(await guardDirty())) return;
    setEditingLesson(lesson);
    const vals = lesson === "new"
      ? ["", "", "", ""]
      : [lesson.title, lesson.video_url, lesson.module_id ?? "", lesson.body_json];
    [setLessonTitle, setLessonVideo, setLessonModule, setLessonJson].forEach((fn, i) => fn(vals[i]));
    setLessonSaved(JSON.stringify(vals));
  };

  const saveLesson = async () => {
    if (!editingLesson || !selected) return;
    const body = editingLesson === "new"
      ? { action: "create-lesson", course_id: selected, module_id: lessonModule || undefined, title: lessonTitle, body_json: lessonJson, video_url: lessonVideo }
      : { action: "update-lesson", lesson_id: editingLesson.id, module_id: lessonModule || undefined, title: lessonTitle, body_json: lessonJson, video_url: lessonVideo };
    const ok = await act(body, "Lesson saved.");
    if (!ok) return;
    try { localStorage.removeItem(`sdq-lesson-draft:${editingLesson === "new" ? `new:${selected}` : editingLesson.id}`); } catch { /* ignore */ }
    setLessonSaved(JSON.stringify([lessonTitle, lessonVideo, lessonModule, lessonJson]));
    setEditingLesson(null);
  };

  const move = (target: string, targetId: string, direction: string) =>
    void act({ action: "reorder", target, target_id: targetId, direction, course_id: selected || undefined });

  const selectCourse = async (id: string) => {
    if (id === selected) return;
    if (!(await guardDirty())) return;
    setEditingLesson(null);
    onSelect(id);
  };

  const selectedCourse = courses.find((c) => c.id === selected);
  const hasDetail = !!selectedCourse || !!form;

  const list = (
    <>
      {courses.length === 0 && <EmptyState>No courses yet.</EmptyState>}
      {courses.map((c) => (
        <Row
          key={c.id}
          selected={c.id === selected}
          title={c.title}
          badges={<>
            <Badge variant={tierVariant(c.required_tier)}>{TIER_LABELS[c.required_tier]}</Badge>
            <Badge variant={statusVariant(c.status)}>{c.status}</Badge>
          </>}
          meta={<>{c.lesson_count} lessons · {c.completions} completions</>}
          actions={<>
            <button type="button" className="cm-icon-btn" aria-label={`Move ${c.title} up`} disabled={!!busy} onClick={() => move("course", c.id, "up")}>↑</button>
            <button type="button" className="cm-icon-btn" aria-label={`Move ${c.title} down`} disabled={!!busy} onClick={() => move("course", c.id, "down")}>↓</button>
            <button type="button" className="cm-ghost" disabled={!!busy} onClick={() => void selectCourse(c.id)}>Open</button>
            <OverflowMenu>
              <button type="button" className="cm-ghost" disabled={!!busy} onClick={() => void act({
                action: "update-course", course_id: c.id, title: c.title, description: c.description,
                required_tier: c.required_tier, cover_url: c.cover_url,
                status: c.status === "published" ? "draft" : "published",
              }, c.status === "published" ? "Course unpublished." : "Course published.")}>
                {c.status === "published" ? "Unpublish" : "Publish"}
              </button>
              <button type="button" className="cm-ghost" disabled={!!busy}
                onClick={() => void act({ action: "duplicate-course", course_id: c.id }, "Course duplicated as draft.")}>
                Duplicate course
              </button>
              <button type="button" className="cm-danger" disabled={!!busy} onClick={async () => {
                if (await ask({
                  title: `Delete "${c.title}"?`,
                  body: `${c.lesson_count} lessons and ${c.completions} progress records will be permanently deleted. This cannot be undone.`,
                  confirmLabel: "Delete course", danger: true,
                })) {
                  if (await act({ action: "delete-course", course_id: c.id }, "Course deleted.") && selected === c.id) onSelect("");
                }
              }}>Delete course</button>
            </OverflowMenu>
          </>}
        />
      ))}
    </>
  );

  const detail = (
    <>
      {selectedCourse && !form && (
        <div className="cm-actions" style={{ marginTop: 0 }}>
          <button type="button" className="cm-secondary" disabled={!!busy} onClick={() => void openCourseForm(selectedCourse)}>
            Edit course settings
          </button>
        </div>
      )}
      {form && (
        <div className="cm-tier">
          <h3>{form.id ? "Edit course" : "New course"}{formDirty && <Badge variant="gold">Unsaved</Badge>}</h3>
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
            <button type="button" disabled={!form.title.trim() || !!busy} onClick={() => void saveCourse()}>
              {form.id ? "Save course" : "Create course"}
            </button>
            <button type="button" className="cm-ghost" disabled={!!busy} onClick={async () => {
              if (await guardDirty()) setForm(null);
            }}>Cancel</button>
          </div>
        </div>
      )}

      {selectedCourse && (
        <div className="cm-tier">
          <h3>Modules & lessons</h3>
          {modules.map((m) => (
            <Row
              key={m.id}
              title={renamingModule?.id === m.id ? (
                <span className="cm-inline-edit">
                  <input autoFocus value={renamingModule.title}
                    onChange={(e) => setRenamingModule({ id: m.id, title: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && renamingModule.title.trim()) {
                        void act({ action: "rename-module", module_id: m.id, course_id: selected, title: renamingModule.title.trim() }, "Module renamed.");
                        setRenamingModule(null);
                      }
                      if (e.key === "Escape") setRenamingModule(null);
                    }} />
                  <button type="button" className="cm-ghost" disabled={!!busy || !renamingModule.title.trim()} onClick={() => {
                    void act({ action: "rename-module", module_id: m.id, course_id: selected, title: renamingModule.title.trim() }, "Module renamed.");
                    setRenamingModule(null);
                  }}>Save</button>
                  <button type="button" className="cm-ghost" onClick={() => setRenamingModule(null)}>Cancel</button>
                </span>
              ) : m.title}
              badges={<Badge variant="muted">Module</Badge>}
              actions={<>
                <button type="button" className="cm-icon-btn" aria-label={`Move ${m.title} up`} disabled={!!busy} onClick={() => move("module", m.id, "up")}>↑</button>
                <button type="button" className="cm-icon-btn" aria-label={`Move ${m.title} down`} disabled={!!busy} onClick={() => move("module", m.id, "down")}>↓</button>
                <OverflowMenu>
                  <button type="button" className="cm-ghost" onClick={() => setRenamingModule({ id: m.id, title: m.title })}>Rename module</button>
                  <button type="button" className="cm-danger" disabled={!!busy} onClick={async () => {
                    if (await ask({
                      title: `Delete module "${m.title}"?`,
                      body: "Lessons stay in the course, ungrouped. This cannot be undone.",
                      confirmLabel: "Delete module", danger: true,
                    })) void act({ action: "delete-module", module_id: m.id, course_id: selected }, "Module deleted.");
                  }}>Delete module</button>
                </OverflowMenu>
              </>}
            />
          ))}
          <div className="cm-filters">
            <input value={moduleTitle} placeholder="New module title"
              onChange={(e) => setModuleTitle(e.target.value)} />
            <button type="button" className="cm-secondary" disabled={!moduleTitle.trim() || !!busy} onClick={() => {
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
                <button type="button" className="cm-icon-btn" aria-label={`Move ${l.title} up`} disabled={!!busy} onClick={() => move("lesson", l.id, "up")}>↑</button>
                <button type="button" className="cm-icon-btn" aria-label={`Move ${l.title} down`} disabled={!!busy} onClick={() => move("lesson", l.id, "down")}>↓</button>
                <button type="button" className="cm-ghost" disabled={!!busy} onClick={() => void openLesson(l)}>Edit</button>
                <OverflowMenu>
                  <button type="button" className="cm-ghost" disabled={!!busy}
                    onClick={() => void act({ action: "duplicate-lesson", lesson_id: l.id }, "Lesson duplicated.")}>
                    Duplicate lesson
                  </button>
                  <button type="button" className="cm-danger" disabled={!!busy} onClick={async () => {
                    if (await ask({
                      title: `Delete lesson "${l.title}"?`,
                      body: "Member progress for this lesson will be permanently deleted. This cannot be undone.",
                      confirmLabel: "Delete lesson", danger: true,
                    })) void act({ action: "delete-lesson", lesson_id: l.id }, "Lesson deleted.");
                  }}>Delete lesson</button>
                </OverflowMenu>
              </>}
            />
          ))}
          {!editingLesson && (
            <button type="button" disabled={!!busy} onClick={() => void openLesson("new")}>Add lesson</button>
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
              <label>Lesson content{lessonDirty ? " · unsaved" : ""}</label>
              <LessonEditor
                key={editingLesson === "new" ? `new:${selected}` : editingLesson.id}
                initialJson={editingLesson === "new" ? "" : editingLesson.body_json}
                draftKey={editingLesson === "new" ? `new:${selected}` : editingLesson.id}
                onChange={setLessonJson}
              />
              <div className="cm-actions">
                <button type="button" disabled={!lessonTitle.trim() || !!busy} onClick={() => void saveLesson()}>
                  Save lesson
                </button>
                <button type="button" className="cm-ghost" disabled={!!busy} onClick={async () => {
                  if (await guardDirty()) setEditingLesson(null);
                }}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );

  return (
    <div className="cm-card sec-classroom">
      {dialog}
      <SectionHeader
        title="Classroom"
        action={!form && (
          <button type="button" className="cm-secondary" disabled={!!busy} onClick={() => void openCourseForm(null)}>New course</button>
        )}
      />
      {error && <p className="cm-error" role="alert">{error}</p>}
      <MasterDetail
        list={list}
        detail={detail}
        hasDetail={hasDetail}
        detailTitle={selectedCourse?.title ?? (form ? "New course" : undefined)}
        onBack={async () => { if (await guardDirty()) { setForm(null); onSelect(""); } }}
      />
    </div>
  );
}
