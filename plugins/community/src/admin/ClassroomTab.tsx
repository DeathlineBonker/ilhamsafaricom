// Classroom tab (Stage 6): full-width course list (server search/filter/
// pagination, bulk, drag reorder). Editing opens an EditorWindow; inside
// it, Settings | Modules & lessons tabs, and a lesson REPLACES the window
// content (never an editor below the lesson list). Hash:
// #classroom/<courseId>[/<lessonId>|/new].
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Minus, Plus,
} from "lucide-react";
import { call, gateSetBody, invalidateCache, type GateSetRequest } from "./api";
import { MediaPicker } from "./MediaPicker";
import { WysiwygField } from "./WysiwygField";
import { LessonEditor } from "../LessonEditor";
import { TIER_LABELS, TIER_SLOTS, effectiveGateWithSource, gateDiffersFromParent, gateLabel, normalizeGateTierAlias } from "../rules";
import { COMMUNITY_PATH, coursePath, lessonPath, modulePath } from "../constants";
import { parsePortableText, portableToTiptapJson, tiptapJsonToPortable } from "../portable";
import { clearDraft, draftKey } from "../editor-drafts";
import { MEDIA_PATH_RE, kindFromSrc, parseEmbedInput, providerLabels } from "../media/registry";
import type { BloomLevel, Category, CourseRow, GateFields, LessonRow, ModuleRow, TeaserMode } from "../rules";
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import { DropdownMenuItem } from "../../../../src/components/ui/dropdown-menu";
import { Input } from "../../../../src/components/ui/input";
import { Label } from "../../../../src/components/ui/label";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "../../../../src/components/ui/toggle-group";
import { confirmDialog } from "../confirm-dialog";
import { replaceUrl } from "../url-state";
import {
  Badge, BloomSelect, CategoryManager, EditorWindow, EmptyState, ErrorAlert, Field, OverflowMenu, Row, TopicPicker,
  SectionHeader, Skeleton, TreeAddRow, TreeGroup, WindowTabs, bulkBarClass,
  checkInputClass,
  checkLabelClass, footNoteClass, formGridClass, formatNumber,
  inlineEditClass, listToolsClass, mutedClass, pagerClass, statusVariant,
  tierVariant,
} from "./window";

interface CourseForm {
  id: string; title: string; description: string; description_pt?: string;
  gate_tier: string; cover_url: string; status: string;
  outcome: string; prerequisite_course_id: string;
  bloom: BloomLevel | null; teaser_mode: TeaserMode; category_ids: string[];
}
const emptyCourse: CourseForm = {
  id: "", title: "", description: "", description_pt: "", gate_tier: "premium", cover_url: "", status: "draft",
  outcome: "", prerequisite_course_id: "", bloom: null, teaser_mode: "first_paragraph", category_ids: [],
};
// Lesson rich text is stored as Portable Text only (D6); the editor
// speaks TipTap JSON, so convert at this boundary both ways.
const lessonInitialJson = (bodyPt?: string): string => {
  const pt = parsePortableText(bodyPt);
  return pt ? JSON.stringify(portableToTiptapJson(pt)) : "";
};
const lessonBodyPt = (lessonJson: string): string => {
  if (!lessonJson) return "";
  // Throw, never "": a failed conversion sent as empty body_pt would
  // overwrite the stored lesson with nothing (P0 data loss).
  return JSON.stringify(tiptapJsonToPortable(JSON.parse(lessonJson)));
};
// Lesson header video: empty, a VIDEO provider link or whole
// iframe embed code parseEmbedInput recognizes (Slides/Canva are
// presentation embeds for the lesson body, never header video),
// or a video file uploaded to our own media path — nothing else
// saves, and raw HTML is never stored (canonical URL only).
// Returns "" when valid, else the human error to show.
const lessonVideoError = (raw: string): string => {
  const value = raw.trim();
  if (!value) return "";
  let path = value;
  try { path = new URL(value).pathname; } catch { /* relative path */ }
  if (MEDIA_PATH_RE.test(path) && kindFromSrc(path) === "video") return "";
  const parsed = parseEmbedInput(value, "lesson-header");
  return parsed.ok ? "" : `${parsed.error} Not saved.`;
};
/** Raw trimmed input goes to the server door, which canonicalizes
 *  URL + aspect together; canonicalizing here would drop aspect. */
const canonicalLessonVideo = (raw: string): string => raw.trim();

// Gate Stage 2: one-click gate control. Segmented Free·Members·Premium·VIP
// (Members = gate_tier "member"), level stepper 0-9, Inherit toggle for
// module/lesson (course is always custom). Every tap saves immediately via
// gate.set; inherited state is greyed with its source label.
const GATE_SEGMENTS = [
  { value: "free", label: "Free" },
  { value: "member", label: "Members" },
  { value: "premium", label: "Premium" },
  { value: "vip", label: "VIP" },
] as const;

function GateControl({ target, id, own, chain, sourceNames, busy, onSave }: {
  target: "course" | "module" | "lesson";
  id: string;
  own: GateFields;
  chain: GateFields[]; // ancestors + own (own last)
  sourceNames: string[]; // parallel to chain, e.g. ["course", "module"]
  busy: boolean;
  onSave: (req: GateSetRequest) => Promise<boolean>;
}) {
  const allowInherit = target !== "course";
  const [optimistic, setOptimistic] = useState<GateFields | null>(null);
  const [applyChildren, setApplyChildren] = useState(false);
  useEffect(() => {
    if (optimistic
      && (own.gate_tier ?? null) === (optimistic.gate_tier ?? null)
      && (own.gate_level ?? 0) === (optimistic.gate_level ?? 0)
      && (own.gate_mode ?? "") === (optimistic.gate_mode ?? "")) setOptimistic(null);
  }, [own, optimistic]);
  const shown = optimistic ?? own;
  const eff = effectiveGateWithSource([...chain.slice(0, -1), shown]);
  const inherited = allowInherit && shown.gate_mode !== "custom";
  const effTier = normalizeGateTierAlias(eff.tier);
  const source = eff.sourceIndex < chain.length - 1
    ? ` (from ${sourceNames[eff.sourceIndex]})`
    : allowInherit ? " (custom)" : "";

  const save = async (next: GateFields) => {
    setOptimistic(next);
    const ok = await onSave({
      target, target_id: id,
      gate_tier: (next.gate_tier ?? undefined) as GateSetRequest["gate_tier"],
      gate_level: next.gate_level ?? 0,
      gate_mode: next.gate_mode === "inherit" ? "inherit" : "custom",
      ...(target === "module" && applyChildren ? { apply_to_children: true } : {}),
    });
    if (!ok) setOptimistic(null);
  };
  const setCustom = (tier: string, level: number) =>
    void save({ gate_tier: tier, gate_level: Math.min(9, Math.max(0, level)), gate_mode: "custom" });

  return (
    <div
      className={`flex flex-wrap items-center gap-3 rounded-lg border border-border p-3${inherited ? " opacity-75" : ""}`}
      onClick={(e) => e.stopPropagation()}>
      <ToggleGroup
        type="single" value={effTier} disabled={busy}
        aria-label={`${target} access`}
        onValueChange={(v) => { if (v) setCustom(v, eff.level); }}
      >
        {GATE_SEGMENTS.map((seg) => (
          <ToggleGroupItem key={seg.value} value={seg.value}>{seg.label}</ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="flex items-center gap-2" role="group" aria-label="Minimum level">
        <Button type="button" variant="outline" size="icon" disabled={busy || eff.level <= 0}
          aria-label="Lower minimum level"
          onClick={() => setCustom(effTier, eff.level - 1)}>
          <Minus aria-hidden="true" className="size-4" />
        </Button>
        <span>Level {eff.level}</span>
        <Button type="button" variant="outline" size="icon" disabled={busy || eff.level >= 9}
          aria-label="Raise minimum level"
          onClick={() => setCustom(effTier, eff.level + 1)}>
          <Plus aria-hidden="true" className="size-4" />
        </Button>
      </div>
      {allowInherit && (
        <label className={checkLabelClass}>
          <input type="checkbox" className={checkInputClass} checked={inherited} disabled={busy}
            onChange={(e) => e.target.checked
              ? void save({ gate_tier: null, gate_level: 0, gate_mode: "inherit" })
              : setCustom(effTier, eff.level)} />
          Inherit
        </label>
      )}
      {target === "module" && (
        <label className={checkLabelClass}>
          <input type="checkbox" className={checkInputClass} checked={applyChildren} disabled={busy}
            onChange={(e) => setApplyChildren(e.target.checked)} />
          Apply to lessons
        </label>
      )}
      <span className="text-sm text-muted-foreground" aria-live="polite">
        Effective: {gateLabel({ tier: effTier, level: eff.level })}{source}
      </span>
    </div>
  );
}

export function ClassroomTab({ notify, selection, onSelect, onDirtyChange, isOwner = false, active = true }: {
  notify: (msg: string) => void;
  selection: string;
  onSelect: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  isOwner?: boolean;
  /** Keep-alive tab is visible again (Batch N stale refetch). */
  active?: boolean;
}) {
  // Gate Stage 4: copy canonical course/module/lesson link (absolute URL,
  // paste-ready for mentions/sharing). Clipboard fallback = prompt.
  const copyLink = async (path: string) => {
    const url = new URL(path, window.location.origin).href;
    try { await navigator.clipboard.writeText(url); notify("Link copied."); }
    catch { window.prompt("Copy this link:", url); }
  };
  // Filter/page state in the URL hash query (#classroom/<id>?q=..),
  // same pattern as MembersTab: refresh/share keeps place.
  const initial = useRef(new URLSearchParams(window.location.hash.split("?")[1] ?? "")).current;
  const [courses, setCourses] = useState<CourseRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(Math.max(1, Number(initial.get("page")) || 1));
  const [pages, setPages] = useState(1);
  const [search, setSearch] = useState(initial.get("q") ?? "");
  const [statusFilter, setStatusFilter] = useState(initial.get("status") ?? "");
  const [tierFilter, setTierFilter] = useState(initial.get("tier") ?? "");
  const [topicFilter, setTopicFilter] = useState(initial.get("topic") ?? "");
  const [courseTopics, setCourseTopics] = useState<Category[] | null>(null);
  const [topicsError, setTopicsError] = useState("");
  const loadTopics = useCallback(() => {
    void call<Category[]>("categories", { action: "list", kind: "course" })
      .then((rows) => { setCourseTopics(rows); setTopicsError(""); })
      .catch((e) => setTopicsError(
        e instanceof Error ? e.message : "Could not load course topics."));
  }, []);
  useEffect(() => { loadTopics(); }, [loadTopics]);
  const [loading, setLoading] = useState(true);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [selectedCourse, setSelectedCourse] = useState<CourseRow | null>(null);
  const [dragId, setDragId] = useState("");
  const [dropId, setDropId] = useState("");
  const [lessonSearch, setLessonSearch] = useState("");
  // Render caps (phase 3): summary rows arrive slim; DOM stays bounded
  // with an honest "Show more (X of Y)" per module. Arrange mode shows
  // everything (reorder needs the full list).
  const [moduleRenderLimit, setModuleRenderLimit] = useState(50);
  const [lessonRenderLimits, setLessonRenderLimits] = useState<Record<string, number>>({});
  const [form, setForm] = useState<CourseForm | null>(null);
  const [formSaved, setFormSaved] = useState("");
  const [modules, setModules] = useState<(ModuleRow & { lesson_count?: number })[]>([]);
  const [lessons, setLessons] = useState<LessonRow[]>([]);
  // Which course the loaded outline belongs to + first-load flag, so
  // the outline never claims "empty" while detail is still loading
  // and never shows the previous course's outline as the new one's.
  const [detailFor, setDetailFor] = useState("");
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const detailForRef = useRef("");
  const [moduleTitle, setModuleTitle] = useState("");
  const [collapsedModules, setCollapsedModules] = useState<Set<string>>(new Set());
  const [openGateLesson, setOpenGateLesson] = useState("");
  const [openGateCourse, setOpenGateCourse] = useState(false);
  const [openGateModule, setOpenGateModule] = useState("");
  const [quickLesson, setQuickLesson] = useState<Record<string, string>>({});
  // Outline add rows reveal their input on click (Circle pattern):
  // openQuickAdd = module id ("" = ungrouped), null = all closed.
  const [openQuickAdd, setOpenQuickAdd] = useState<string | null>(null);
  const [addingModule, setAddingModule] = useState(false);
  const [arrange, setArrange] = useState(false);
  const autosaving = useRef(false);
  const lessonCreatedId = useRef("");
  const [renamingModule, setRenamingModule] = useState<{ id: string; title: string } | null>(null);
  const [editingLesson, setEditingLesson] = useState<LessonRow | "new" | null>(null);
  const [lessonTitle, setLessonTitle] = useState("");
  const [lessonVideo, setLessonVideo] = useState("");
  const [lessonModule, setLessonModule] = useState("");
  const [lessonBloom, setLessonBloom] = useState<BloomLevel | null>(null);
  const [lessonTeaser, setLessonTeaser] = useState<TeaserMode | null>(null);
  const [lessonJson, setLessonJson] = useState("");
  const [lessonSaved, setLessonSaved] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const ask = confirmDialog;
  const [selected, lessonSel = ""] = selection.split("/");
  useEffect(() => { setOpenGateCourse(false); }, [selected]);
  const [courseView, setCourseView] = useState<"lessons" | "settings">("lessons");
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    const p = new URLSearchParams();
    if (search) p.set("q", search);
    if (statusFilter) p.set("status", statusFilter);
    if (tierFilter) p.set("tier", tierFilter);
    if (topicFilter) p.set("topic", topicFilter);
    if (page > 1) p.set("page", String(page));
    const qs = p.toString();
    const base = `#classroom${selection ? `/${selection}` : ""}`;
    replaceUrl(qs ? `${base}?${qs}` : base);
  }, [search, statusFilter, tierFilter, topicFilter, page, selection]);

  const formDirty = !!form && JSON.stringify(form) !== formSaved;
  const lessonDirty = !!editingLesson &&
    JSON.stringify([lessonTitle, lessonVideo, lessonModule, lessonJson, lessonBloom, lessonTeaser]) !== lessonSaved;
  const dirty = formDirty || lessonDirty;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const guardDirty = async (): Promise<boolean> => {
    if (formDirty && form?.title.trim()) await saveCourse(false, true);
    if (lessonDirty && lessonTitle.trim()) await saveLesson(true);
    return true;
  };

  const queryRef = useRef({ search: "", status: "", tier: "", topic: "", page: 1 });
  queryRef.current = { search, status: statusFilter, tier: tierFilter, topic: topicFilter, page };
  const loadSeq = useRef(0);
  const loadCourses = useCallback(async () => {
    const q = queryRef.current;
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const out = await call<{ courses: CourseRow[]; total: number; page: number; pages: number }>(
        "classroom",
        { action: "list-admin", search: q.search || undefined, status: q.status || undefined,
          tier: q.tier || undefined, topic_id: q.topic || undefined, page: q.page, page_size: 25 },
      );
      if (seq !== loadSeq.current) return; // stale response: a newer search owns the list
      setCourses(out.courses); setError("");
      setTotal(out.total);
      setPages(out.pages);
      if (out.page !== q.page) setPage(out.page);
      const sel = selectedRef.current;
      const onPage = out.courses.find((c) => c.id === sel);
      if (onPage) setSelectedCourse(onPage);
    } catch (e) {
      if (seq === loadSeq.current)
        setError(e instanceof Error ? e.message : "Could not load courses.");
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);
  // Debounced reload when search/filters/page change.
  useEffect(() => {
    const t = setTimeout(() => { void loadCourses(); }, 300);
    return () => clearTimeout(t);
  }, [search, statusFilter, tierFilter, topicFilter, page, loadCourses]);
  // Selected course may live on another page: fetch it directly.
  useEffect(() => {
    if (!selected || selected === "new") { setSelectedCourse(null); return; }
    const onPage = courses.find((c) => c.id === selected);
    if (onPage) { setSelectedCourse(onPage); return; }
    let live = true;
    void call<CourseRow | null>("classroom", { action: "get-course", course_id: selected })
      .then((row) => { if (live && selectedRef.current === selected) setSelectedCourse(row); })
      .catch((e) => {
        if (live) setError(e instanceof Error ? e.message : "Could not load this course.");
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const loadDetail = useCallback(async (courseId: string) => {
    if (!courseId) {
      setModules([]); setLessons([]);
      detailForRef.current = ""; setDetailFor(""); setDetailLoading(false);
      return;
    }
    // First load for this course: clear the previous outline and show
    // loading. Reload after an action (same course) keeps the outline
    // on screen until fresh data lands.
    if (detailForRef.current !== courseId) {
      setModules([]); setLessons([]); setDetailLoading(true);
    }
    try {
      // Summary rows only: lessons carry no body_pt (phase 3); the
      // editor fetches the one lesson it opens (get-lesson).
      const [mods, less] = await Promise.all([
        call<(ModuleRow & { lesson_count?: number })[]>("classroom", { action: "list-modules", course_id: courseId }),
        call<LessonRow[]>("classroom", { action: "list-lessons", course_id: courseId }),
      ]);
      if (selectedRef.current === courseId) {
        setModules(mods); setLessons(less); setDetailError("");
        detailForRef.current = courseId; setDetailFor(courseId);
      }
    } catch (e) {
      if (selectedRef.current === courseId)
        setDetailError(e instanceof Error ? e.message : "Could not load modules and lessons.");
    } finally {
      if (selectedRef.current === courseId) setDetailLoading(false);
    }
  }, []);
  useEffect(() => {
    setModuleRenderLimit(50);
    setLessonRenderLimits({});
    void loadDetail(selected === "new" ? "" : selected);
  }, [selected, loadDetail]);
  // Batch N keep-alive: returning refetches list, topics and the
  // open outline instead of showing stale data. Unsaved form/lesson
  // edits live in local state and are not touched by the refetch.
  const wasActive = useRef(active);
  useEffect(() => {
    const returned = active && !wasActive.current;
    wasActive.current = active;
    if (!returned) return;
    void loadCourses(); loadTopics();
    const sel = selectedRef.current;
    if (sel && sel !== "new") void loadDetail(sel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  // Deep link #classroom/new opens the new-course form (community button).
  const newOpened = useRef(false);
  useEffect(() => {
    if (selected === "new" && !newOpened.current) {
      newOpened.current = true;
      setForm({ ...emptyCourse, gate_tier: isOwner ? emptyCourse.gate_tier : "member" });
      setFormSaved(JSON.stringify({ ...emptyCourse }));
    }
    if (selected !== "new") newOpened.current = false;
  }, [selected]);

  const act = async (body: Record<string, unknown>, msg?: string): Promise<any> => {
    const key = `${body.action}:${body.course_id ?? body.lesson_id ?? body.module_id ?? body.target_id ?? ""}`;
    setBusy(key);
    try {
      setError("");
      const out = await call<any>("classroom", body);
      // Stage 8 slice 1: an { ok: false } answer is a failure, not a
      // save — never toast success for it.
      if (out && typeof out === "object" && out.ok === false)
        throw new Error(out.error || "Action failed — nothing was saved.");
      if (msg) notify(msg);
      invalidateCache("courses:");
      // Parallel reloads (Stage 8 perf): list + detail together.
      await Promise.all([
        loadCourses(),
        selectedRef.current ? loadDetail(selectedRef.current) : Promise.resolve(),
      ]);
      return out ?? true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
      return false;
    } finally {
      setBusy("");
    }
  };

  // One tap = one gate.set save + toast (act reloads list + detail).
  const saveGate = async (req: GateSetRequest): Promise<boolean> => {
    const label = req.gate_mode === "inherit" ? "inherited"
      : gateLabel({
          tier: (normalizeGateTierAlias(req.gate_tier) ?? "member") as never,
          level: req.gate_level ?? 0,
        });
    const out = await act(gateSetBody(req),
      `Gate saved: ${label}${req.apply_to_children ? " (applied to lessons)" : ""}.`);
    return !!out;
  };

  const openCourseForm = async (c: CourseRow | null) => {
    if (!(await guardDirty())) return;
    const next: CourseForm = c
      ? { id: c.id, title: c.title, description: c.description, description_pt: c.description_pt ?? "", gate_tier: c.gate_tier ?? "member", cover_url: c.cover_url, status: c.status,
          outcome: c.outcome ?? "", prerequisite_course_id: c.prerequisite_course_id ?? "",
          bloom: c.bloom ?? null, teaser_mode: c.teaser_mode ?? "first_paragraph",
          category_ids: (c.topics ?? []).map((t) => t.id) }
      : { ...emptyCourse, gate_tier: isOwner ? emptyCourse.gate_tier : "member" };
    setForm(next);
    setFormSaved(JSON.stringify(next));
    if (c && c.id !== selected) onSelect(c.id);
  };

  // Autosave (audit v2): typing saves; Publish is the one explicit button.
  const saveCourse = async (publish = false, silent = false) => {
    if (!form || !form.title.trim() || autosaving.current) return;
    autosaving.current = true;
    try {
      const next = publish ? { ...form, status: "published" } : form;
      const wasNew = !form.id;
      // Gate satu pintu: existing course gate only via GateControl
      // (gate.set) / Access matrix. The form snapshot must never send
      // gate_tier on update — a stale value would fight that door
      // (and false-block staff server-side). Create keeps its initial.
      const { gate_tier: _formGate, ...rest } = next;
      const payload = { ...(form.id ? rest : next),
        prerequisite_course_id: next.prerequisite_course_id || null };
      const result = await act(
        form.id
          ? { action: "update-course", course_id: form.id, ...payload }
          : { action: "create-course", ...payload },
        silent ? undefined : publish ? "Course published." : "Course saved.",
      );
      if (!result) return;
      const saved = wasNew && result.id ? { ...next, id: result.id } : next;
      setForm(saved);
      setFormSaved(JSON.stringify(saved));
      // Stay where the user is typing; lessons tab is one tap away.
      if (wasNew && result.id) onSelect(result.id);
      if (publish) setCourseView("lessons");
    } finally { autosaving.current = false; }
  };
  useEffect(() => {
    if (!formDirty || !form?.title.trim()) return;
    const timer = setTimeout(() => void saveCourse(false, true), 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, formDirty]);

  const openLessonState = (lesson: LessonRow | "new") => {
    lessonCreatedId.current = "";
    setEditingLesson(lesson);
    const vals = lesson === "new"
      ? ["", "", modules[0]?.id ?? "", ""]
      : [lesson.title, lesson.video_url, lesson.module_id ?? "", lessonInitialJson(lesson.body_pt)];
    [setLessonTitle, setLessonVideo, setLessonModule, setLessonJson].forEach((fn, i) => fn(vals[i]));
    const bloom = lesson === "new" ? null : lesson.bloom ?? null;
    setLessonBloom(bloom);
    const teaser = lesson === "new" ? null : lesson.teaser_mode ?? null;
    setLessonTeaser(teaser);
    setLessonSaved(JSON.stringify([...vals, bloom, teaser]));
  };

  const guardLesson = async (): Promise<boolean> => {
    if (lessonDirty && lessonTitle.trim()) await saveLesson(true);
    return true;
  };

  const lessonFetchRef = useRef("");
  const openLesson = async (lesson: LessonRow | "new", moduleId = "") => {
    if (!(await guardLesson())) return;
    if (lesson !== "new" && lesson.body_pt === undefined) {
      // Summary row: fetch this one lesson's body before opening.
      // If the fetch fails the editor does NOT open — opening empty
      // would autosave "" over the stored body (P0 data loss).
      if (lessonFetchRef.current === lesson.id) return;
      lessonFetchRef.current = lesson.id;
      try {
        const full = await call<LessonRow | null>("classroom",
          { action: "get-lesson", lesson_id: lesson.id });
        if (!full || full.body_pt === undefined) throw new Error("empty");
        lesson = { ...lesson, body_pt: full.body_pt };
      } catch {
        lessonFetchRef.current = ""; // a later click may retry
        setError("Could not load this lesson's content — it was not opened, so nothing was overwritten.");
        return;
      }
    }
    openLessonState(lesson);
    if (lesson === "new" && moduleId) {
      setLessonModule(moduleId);
      setLessonSaved(JSON.stringify(["", "", moduleId, "", null, null]));
    }
    onSelect(`${selected}/${lesson === "new" ? "new" : lesson.id}`);
  };

  const closeLesson = async () => {
    if (!(await guardLesson())) return;
    setEditingLesson(null);
    onSelect(selected);
  };

  // Restore lesson screen from hash (#classroom/<course>/<lesson>|new);
  // browser Back to the course hash closes it (shell dirty-guards first).
  useEffect(() => {
    if (!lessonSel) {
      lessonFetchRef.current = "";
      if (editingLesson) setEditingLesson(null);
      return;
    }
    if (editingLesson || !selected) return;
    if (lessonSel === "new") openLessonState("new");
    else {
      const lesson = lessons.find((l) => l.id === lessonSel);
      if (lesson) void openLesson(lesson);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonSel, lessons, selected]);

  const saveLesson = async (keepOpen = false) => {
    if (!editingLesson || !selected || !lessonTitle.trim() || autosaving.current) return;
    autosaving.current = true;
    try { await saveLessonInner(keepOpen); } finally { autosaving.current = false; }
  };
  const saveLessonInner = async (keepOpen: boolean) => {
    if (!editingLesson || !selected) return;
    const existingId = editingLesson === "new" ? lessonCreatedId.current : editingLesson.id;
    const videoUrl = canonicalLessonVideo(lessonVideo);
    const videoError = lessonVideoError(videoUrl);
    if (videoError) { setError(videoError); return; }
    if (videoUrl !== lessonVideo) setLessonVideo(videoUrl);
    let bodyPt: string;
    try { bodyPt = lessonBodyPt(lessonJson); }
    catch {
      setError("Conversion failed — not saved. Copy text, reload, retry.");
      return;
    }
    const body = existingId
      ? { action: "update-lesson", lesson_id: existingId, module_id: lessonModule || undefined, title: lessonTitle, body_pt: bodyPt, video_url: videoUrl, bloom: lessonBloom, teaser_mode: lessonTeaser }
      : { action: "create-lesson", course_id: selected, module_id: lessonModule || undefined, title: lessonTitle, body_pt: bodyPt, video_url: videoUrl, bloom: lessonBloom, teaser_mode: lessonTeaser };
    const ok = await act(body, keepOpen ? undefined : "Lesson saved.");
    if (!ok) return;
    // Clear the draft LessonEditor actually wrote (account-bound
    // envelope key), plus the legacy unbound key. The old code
    // removed only the legacy key, so a saved new-lesson draft
    // resurrected on the next new lesson.
    try {
      const accountId = document.querySelector<HTMLElement>("[data-editor-account]")?.dataset.editorAccount ?? "anon";
      clearDraft(localStorage, draftKey({
        accountId, surface: "lesson",
        contentId: editingLesson === "new" ? `new:${selected}` : editingLesson.id,
        field: "body",
      }));
      localStorage.removeItem(`sdq-lesson-draft:${editingLesson === "new" ? `new:${selected}` : editingLesson.id}`);
    } catch { /* ignore */ }
    setLessonSaved(JSON.stringify([lessonTitle, videoUrl, lessonModule, lessonJson, lessonBloom, lessonTeaser]));
    if (keepOpen) {
      // Remember the created id without remounting the editor mid-typing.
      if (editingLesson === "new" && ok.id) lessonCreatedId.current = ok.id;
      return;
    }
    setEditingLesson(null);
    onSelect(selected);
  };
  useEffect(() => {
    if (!lessonDirty || !lessonTitle.trim()) return;
    const timer = setTimeout(() => void saveLesson(true), 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonTitle, lessonVideo, lessonModule, lessonJson, lessonBloom, lessonTeaser, lessonDirty]);

  const move = (target: string, targetId: string, direction: string) =>
    void act({ action: "reorder", target, target_id: targetId, direction, course_id: selected || undefined });

  const toggleChecked = (id: string) =>
    setChecked((prev) => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; });

  const bulk = async (bulkAction: "publish" | "unpublish" | "delete") => {
    const ids = [...checked];
    if (!ids.length) return;
    const label = bulkAction === "delete" ? "Delete" : bulkAction === "publish" ? "Publish" : "Unpublish";
    if (!(await ask({
      title: `${label} ${ids.length} course${ids.length === 1 ? "" : "s"}?`,
      body: bulkAction === "delete"
        ? "Lessons, modules, progress deleted permanently."
        : bulkAction === "publish"
          ? "Visible to the required tier immediately."
          : "Hidden from members. Progress kept.",
      confirmLabel: `${label} ${ids.length}`, danger: bulkAction === "delete",
    }))) return;
    if (await act({ action: "bulk-courses", ids, bulk_action: bulkAction },
      `${ids.length} course${ids.length === 1 ? "" : "s"} ${bulkAction === "delete" ? "deleted" : bulkAction + "ed"}.`)) {
      setChecked(new Set());
      if (bulkAction === "delete" && ids.includes(selected)) onSelect("");
    }
  };

  // HTML5 drag reorder: drop on a row = move before it; drop on list end = end.
  const dragProps = (target: "course" | "module" | "lesson", id: string) => ({
    draggable: !busy,
    dragging: dragId === id,
    dropTarget: dropId === id && dragId !== id,
    onDragStart: () => setDragId(id),
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); setDropId(id); },
    onDrop: () => {
      const from = dragId;
      setDragId(""); setDropId("");
      if (from && from !== id)
        void act({ action: "reorder", target, target_id: from, before_id: id, course_id: selected || undefined });
    },
    onDragEnd: () => { setDragId(""); setDropId(""); },
  });

  // Touch drag: pointer events on the big handle (HTML5 DnD has no touch).
  const pointerDrag = (target: "course" | "module" | "lesson", id: string) =>
    (e: React.PointerEvent) => {
      e.preventDefault(); e.stopPropagation(); setDragId(id);
      const up = (ev: PointerEvent) => {
        window.removeEventListener("pointerup", up);
        setDragId(""); setDropId("");
        const el = document.elementFromPoint(ev.clientX, ev.clientY)
          ?.closest("[data-arrange]") as HTMLElement | null;
        const [tgt, beforeId] = (el?.dataset.arrange ?? "").split(":");
        if (tgt === target && beforeId && beforeId !== id)
          void act({ action: "reorder", target, target_id: id, before_id: beforeId, course_id: selected || undefined });
      };
      window.addEventListener("pointerup", up);
    };
  const arrangeProps = (target: "course" | "module" | "lesson", id: string) =>
    arrange ? { ...dragProps(target, id), arrangeKey: `${target}:${id}`,
      onHandlePointerDown: pointerDrag(target, id) } : {};
  const arrangeArrows = (target: string, id: string, title: string) => (<>
    <Button type="button" variant="ghost" size="icon" aria-label={`Move ${title} up`} disabled={!!busy} onClick={() => move(target, id, "up")}>
      <ArrowUp aria-hidden="true" className="size-4" />
    </Button>
    <Button type="button" variant="ghost" size="icon" aria-label={`Move ${title} down`} disabled={!!busy} onClick={() => move(target, id, "down")}>
      <ArrowDown aria-hidden="true" className="size-4" />
    </Button>
  </>);
  const arrangeToggle = (
    <Button type="button" variant="outline" size="sm" aria-pressed={arrange}
      onClick={() => setArrange(!arrange)}>{arrange ? "Done arranging" : "Arrange"}</Button>
  );

  const selectCourse = async (id: string) => {
    if (id === selected) return;
    if (!(await guardDirty())) return;
    setEditingLesson(null);
    setCourseView("lessons");
    onSelect(id);
  };

  const hasDetail = !!selectedCourse || !!form;

  const allChecked = courses.length > 0 && courses.every((c) => checked.has(c.id));
  const list = (
    <>
      {topicsError && <ErrorAlert>{topicsError}{" "}
        <Button type="button" variant="outline" size="sm" onClick={loadTopics}>Retry</Button>
      </ErrorAlert>}
      <div className={listToolsClass}>
        <Label htmlFor="classroom-search">Search courses</Label>
        <Input id="classroom-search" type="search" value={search} placeholder="Search courses…"
          className="min-w-48 flex-1"
          onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <Label htmlFor="classroom-status-filter">Status</Label>
        <NativeSelect id="classroom-status-filter" value={statusFilter} className="w-auto"
          onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          <option value="published">Published</option>
          <option value="draft">Draft</option>
        </NativeSelect>
        <Label htmlFor="classroom-tier-filter">Tier</Label>
        <NativeSelect id="classroom-tier-filter" value={tierFilter} className="w-auto"
          onChange={(e) => { setTierFilter(e.target.value); setPage(1); }}>
          <option value="">All tiers</option>
          {TIER_SLOTS.map((slot) => <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>)}
        </NativeSelect>
        {(courseTopics?.length ?? 0) > 0 && (<>
          <Label htmlFor="classroom-topic-filter">Topic</Label>
          <NativeSelect id="classroom-topic-filter" value={topicFilter} className="w-auto"
            onChange={(e) => { setTopicFilter(e.target.value); setPage(1); }}>
            <option value="">All topics</option>
            {(courseTopics ?? []).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </NativeSelect>
        </>)}
        {arrangeToggle}
      </div>
      {checked.size > 0 && (
        <div className={bulkBarClass} role="region" aria-label="Bulk actions">
          <strong>{formatNumber(checked.size)} selected</strong>
          <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => void bulk("publish")}>Publish</Button>
          <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => void bulk("unpublish")}>Unpublish</Button>
          <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={!!busy} onClick={() => void bulk("delete")}>Delete</Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setChecked(new Set())}>Clear</Button>
        </div>
      )}
      {courses.length > 0 && (
        <label className={checkLabelClass} style={{ marginTop: 8 }}>
          <input type="checkbox" className={checkInputClass} checked={allChecked}
            onChange={(e) => setChecked(e.target.checked ? new Set(courses.map((c) => c.id)) : new Set())} />
          Select this page ({formatNumber(courses.length)} of {formatNumber(total)})
        </label>
      )}
      {loading && courses.length === 0 && !error && <Skeleton label="Loading courses…" />}
      {!loading && courses.length === 0 && !error && (
        <EmptyState>{search || statusFilter || tierFilter || topicFilter ? "No courses match." : "No courses yet."}</EmptyState>
      )}
      {courses.map((c) => (
        <Row
          key={c.id}
          selected={c.id === selected}
          onClick={() => void selectCourse(c.id)}
          {...arrangeProps("course", c.id)}
          title={<>
            <input type="checkbox" className={checkInputClass} checked={checked.has(c.id)}
              aria-label={`Select ${c.title}`}
              onClick={(e) => e.stopPropagation()}
              onChange={() => toggleChecked(c.id)} />
            {c.title}
          </>}
          badges={<>
            <Badge variant={statusVariant(c.status)}>{c.status}</Badge>
            {(c.topics ?? []).map((t) => <Badge key={t.id} variant="muted">{t.label}</Badge>)}
          </>}
          meta={<>{formatNumber(c.lesson_count)} lessons · {formatNumber(c.completions)} completions</>}
          actions={<span onClick={(e) => e.stopPropagation()}>
            {arrange ? arrangeArrows("course", c.id, c.title) : null}
            <OverflowMenu>
              <DropdownMenuItem onSelect={() => void copyLink(coursePath(c.id))}>Copy course link</DropdownMenuItem>
              <DropdownMenuItem disabled={!!busy} onSelect={() => void act({
                action: "update-course", course_id: c.id, title: c.title, description: c.description,
                description_pt: c.description_pt ?? "",
                cover_url: c.cover_url,
                status: c.status === "published" ? "draft" : "published",
              }, c.status === "published" ? "Course unpublished." : "Course published.")}>
                {c.status === "published" ? "Unpublish" : "Publish"}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!!busy}
                onClick={() => void act({ action: "duplicate-course", course_id: c.id }, "Course duplicated as draft.")}>
                Duplicate course
              </DropdownMenuItem>
              <DropdownMenuItem className="text-destructive focus:text-destructive" disabled={!!busy} onSelect={async () => {
                if (await ask({
                  title: `Delete "${c.title}"?`,
                  body: `${formatNumber(c.lesson_count)} lessons and ${formatNumber(c.completions)} progress records will be permanently deleted. This cannot be undone.`,
                  confirmLabel: "Delete course", danger: true,
                })) {
                  if (await act({ action: "delete-course", course_id: c.id }, "Course deleted.") && selected === c.id) onSelect("");
                }
              }}>Delete course</DropdownMenuItem>
            </OverflowMenu>
          </span>}
        />
      ))}
      {pages > 1 && (
        <p className={pagerClass}>
          <Button type="button" variant="ghost" size="icon" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)} aria-label="Previous page">
            <ChevronLeft aria-hidden="true" className="size-4" />
          </Button>
          <span> Page {formatNumber(page)} of {formatNumber(pages)} · {formatNumber(total)} courses </span>
          <Button type="button" variant="ghost" size="icon" disabled={page >= pages || loading} onClick={() => setPage(page + 1)} aria-label="Next page">
            <ChevronRight aria-hidden="true" className="size-4" />
          </Button>
        </p>
      )}
    </>
  );

  const courseForm = form && (
    <div>
      <p><Badge variant={formDirty ? "gold" : "sage"}>{formDirty ? "Autosaving…" : "Saved"}</Badge>
        {form.status === "published" && <> <Badge variant="sage">Published</Badge></>}</p>
      <Field label="Title" htmlFor="classroom-course-title">
        <Input id="classroom-course-title" value={form.title} maxLength={200} autoFocus={!form.id}
          onChange={(e) => setForm({ ...form, title: e.target.value })} />
      </Field>
      <WysiwygField surface="course-description" label="Course description" placeholder="What will members learn? / for commands"
        value={form.description} valuePt={form.description_pt}
        onChange={(description, description_pt) => setForm({ ...form, description, description_pt })} />
      <MediaPicker label="Cover image" value={form.cover_url} bannerPreview
        guidance="1600×900. Keep title/logo centered — banner crops top/bottom."
        onChange={(url) => setForm({ ...form, cover_url: url })} />
      <Field label="Outcome (optional)" htmlFor="classroom-course-outcome">
        <Input id="classroom-course-outcome" value={form.outcome} maxLength={300}
          placeholder="What members can do after this course"
          onChange={(e) => setForm({ ...form, outcome: e.target.value })} />
      </Field>
      <div className={formGridClass}>
        <BloomSelect id="classroom-course-bloom" label="Bloom level (optional)"
          value={form.bloom} onChange={(bloom) => setForm({ ...form, bloom })} />
        <Field label="Prerequisite course (optional)" htmlFor="classroom-course-prerequisite">
          <NativeSelect id="classroom-course-prerequisite" value={form.prerequisite_course_id}
            onChange={(e) => setForm({ ...form, prerequisite_course_id: e.target.value })}>
            <option value="">None</option>
            {courses.filter((c) => c.id !== form.id).map((c) => (
              <option key={c.id} value={c.id}>{c.title}</option>
            ))}
            {form.prerequisite_course_id
              && !courses.some((c) => c.id === form.prerequisite_course_id) && (
              <option value={form.prerequisite_course_id}>Current prerequisite</option>
            )}
          </NativeSelect>
        </Field>
      </div>
      <Field label="Locked lesson teaser" htmlFor="classroom-course-teaser">
        <NativeSelect id="classroom-course-teaser" value={form.teaser_mode}
          onChange={(e) => setForm({ ...form, teaser_mode: e.target.value as TeaserMode })}>
          <option value="first_paragraph">First paragraph</option>
          <option value="percent_30">First 30%</option>
          <option value="none">No teaser</option>
        </NativeSelect>
      </Field>
      <p className={mutedClass}>What readers who cannot open a lesson see. Media and video never show in the teaser. Lessons can override this.</p>
      <TopicPicker label="Topics (optional)" topics={courseTopics ?? []}
        selected={form.category_ids}
        onChange={(category_ids) => setForm({ ...form, category_ids })}
        emptyHint={courseTopics === null
          ? "Loading course topics…"
          : "No course topics yet — add them in Course topics below the course list."} />
      <p className={mutedClass}>Gate: Modules &amp; lessons tab. Autosaves.</p>
    </div>
  );

  const lessonChain = (l: LessonRow): { chain: GateFields[]; names: string[] } => {
    const mod = modules.find((m) => m.id === l.module_id);
    return mod && selectedCourse
      ? { chain: [selectedCourse, mod, l], names: ["course", "module", "lesson"] }
      : { chain: [selectedCourse ?? {}, l], names: ["course", "lesson"] };
  };

  const lessonRow = (l: LessonRow) => {
    const { chain, names } = lessonChain(l);
    const eff = effectiveGateWithSource(chain);
    const gateDiffers = gateDiffersFromParent(chain);
    return (
    <div key={l.id}>
      <Row
        onClick={() => void openLesson(l)}
        {...(lessonSearch ? {} : arrangeProps("lesson", l.id))}
        title={l.title}
        badges={gateDiffers
          ? <Badge variant={tierVariant(eff.tier)}>{gateLabel(eff)}</Badge>
          : undefined}
        actions={<span onClick={(e) => e.stopPropagation()}>
          {arrange ? arrangeArrows("lesson", l.id, l.title) : null}
          <OverflowMenu>
            <DropdownMenuItem disabled={!!busy} onSelect={() => void openLesson(l)}>Edit lesson</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void copyLink(lessonPath(selected, l.id))}>Copy lesson link</DropdownMenuItem>
            <DropdownMenuItem disabled={!!busy}
              aria-expanded={openGateLesson === l.id}
              onClick={() => setOpenGateLesson(openGateLesson === l.id ? "" : l.id)}>Access gate</DropdownMenuItem>
            <DropdownMenuItem disabled={!!busy}
              onClick={() => void act({ action: "duplicate-lesson", lesson_id: l.id }, "Lesson duplicated.")}>
              Duplicate lesson
            </DropdownMenuItem>
            <DropdownMenuItem className="text-destructive focus:text-destructive" disabled={!!busy} onSelect={async () => {
              if (await ask({
                title: `Delete lesson "${l.title}"?`,
                body: "Member progress deleted permanently.",
                confirmLabel: "Delete lesson", danger: true,
              })) void act({ action: "delete-lesson", lesson_id: l.id }, "Lesson deleted.");
            }}>Delete lesson</DropdownMenuItem>
          </OverflowMenu>
        </span>}
      />
      {openGateLesson === l.id && (
        <GateControl target="lesson" id={l.id} own={l} chain={chain}
          sourceNames={names} busy={!!busy || !isOwner} onSave={saveGate} />
      )}
    </div>
    );
  };

  // Curriculum outline (shadcn tree + Circle/Teachable): Course >
  // Modules (folder rows) > Lessons nested behind the guide line.
  // Ungrouped lessons sit in their own group. Quick-add is an
  // "+ Add lesson" action row per module; the title input appears
  // only after the click, Enter creates and keeps it open for the
  // next title, Escape/Cancel closes it.
  const quickAdd = (moduleId: string) => (
    <TreeAddRow label="Add lesson" open={openQuickAdd === moduleId}
      onOpenChange={(open) => setOpenQuickAdd(open ? moduleId : null)}>
      <Input autoFocus value={quickLesson[moduleId] ?? ""}
        placeholder="Lesson title, press Enter" className="min-w-48 flex-1"
        aria-label="Quick-add lesson title"
        onChange={(e) => setQuickLesson({ ...quickLesson, [moduleId]: e.target.value })}
        onKeyDown={(e) => {
          const title = (quickLesson[moduleId] ?? "").trim();
          if (e.key === "Enter" && title) {
            void act({ action: "create-lesson", course_id: selected,
              module_id: moduleId || undefined, title }, "Lesson created — click it to edit.");
            setQuickLesson({ ...quickLesson, [moduleId]: "" });
          }
          if (e.key === "Escape") setOpenQuickAdd(null);
        }} />
      <Button type="button" variant="ghost" size="sm"
        onClick={() => setOpenQuickAdd(null)}>Cancel</Button>
    </TreeAddRow>
  );

  const lessonLimitFor = (key: string) => arrange ? Infinity : (lessonRenderLimits[key] ?? 50);
  const showMoreLessons = (key: string, shown: number, totalCount: number) =>
    shown < totalCount ? (
      <p className="py-2">
        <Button type="button" variant="outline" size="sm"
          onClick={() => setLessonRenderLimits((prev) => ({ ...prev, [key]: (prev[key] ?? 50) + 50 }))}>
          Show more lessons ({formatNumber(shown)} of {formatNumber(totalCount)})
        </Button>
      </p>
    ) : null;

  const lessonsScreen = selectedCourse && (
    <div>
      <p>
        <Badge variant={tierVariant(effectiveGateWithSource([selectedCourse]).tier)}>
          {gateLabel(effectiveGateWithSource([selectedCourse]))}
        </Badge>{" "}
        <Button type="button" variant="ghost" size="sm" aria-expanded={openGateCourse}
          onClick={() => setOpenGateCourse((v) => !v)}>
          {openGateCourse ? "Hide access" : "Change access"}
        </Button>
      </p>
      {openGateCourse && (
        <GateControl target="course" id={selectedCourse.id} own={selectedCourse}
          chain={[selectedCourse]} sourceNames={["course"]}
          busy={!!busy || !isOwner} onSave={saveGate} />
      )}
      <div className={listToolsClass} style={{ marginTop: 0 }}>
        {(modules.length > 10 || lessons.length > 10) && (<>
          <Label htmlFor="classroom-lesson-search">Search lessons</Label>
          <Input id="classroom-lesson-search" type="search" value={lessonSearch} placeholder="Search lessons…"
            className="min-w-48 flex-1" onChange={(e) => setLessonSearch(e.target.value)} />
        </>)}
        <span className="ml-auto">{arrangeToggle}</span>
      </div>
      {detailLoading && detailFor !== selectedCourse.id ? (
        <Skeleton label="Loading modules and lessons…" />
      ) : detailError && detailFor !== selectedCourse.id ? (
        <ErrorAlert>{detailError}{" "}
          <Button type="button" variant="outline" size="sm"
            onClick={() => void loadDetail(selectedCourse.id)}>Retry</Button>
        </ErrorAlert>
      ) : modules.length === 0 && lessons.length === 0 && (
        <EmptyState>No modules or lessons yet.</EmptyState>
      )}
      {(arrange ? modules : modules.slice(0, moduleRenderLimit)).map((m) => {
        const matched = lessons.filter((l) => l.module_id === m.id &&
          (!lessonSearch || l.title.toLowerCase().includes(lessonSearch.toLowerCase())));
        const items = matched.slice(0, lessonLimitFor(m.id));
        const collapsed = collapsedModules.has(m.id) && !lessonSearch;
        const eff = effectiveGateWithSource([selectedCourse, m]);
        const gateDiffers = gateDiffersFromParent([selectedCourse, m]);
        const setCollapsed = (value: boolean) => setCollapsedModules((prev) => {
          const next = new Set(prev);
          value ? next.add(m.id) : next.delete(m.id);
          return next;
        });
        return (
          <TreeGroup key={m.id}
            open={!collapsed}
            onOpenChange={(open) => setCollapsed(!open)}
            toggleLabel={`${collapsed ? "Expand" : "Collapse"} module ${m.title}`}
            title={renamingModule?.id === m.id ? (
              <span className={inlineEditClass}>
                <Input autoFocus value={renamingModule.title} aria-label="Module name" className="min-w-40 flex-1"
                  onChange={(e) => setRenamingModule({ id: m.id, title: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && renamingModule.title.trim()) {
                      void act({ action: "rename-module", module_id: m.id, course_id: selected, title: renamingModule.title.trim() }, "Module renamed.");
                      setRenamingModule(null);
                    }
                    if (e.key === "Escape") setRenamingModule(null);
                  }} />
                <Button type="button" variant="ghost" size="sm" disabled={!!busy || !renamingModule.title.trim()} onClick={() => {
                  void act({ action: "rename-module", module_id: m.id, course_id: selected, title: renamingModule.title.trim() }, "Module renamed.");
                  setRenamingModule(null);
                }}>Save</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setRenamingModule(null)}>Cancel</Button>
              </span>
            ) : m.title}
            meta={`${formatNumber(m.lesson_count ?? lessons.filter((l) => l.module_id === m.id).length)} lessons`}
            badges={gateDiffers
              ? <Badge variant={tierVariant(eff.tier)}>{gateLabel(eff)}</Badge>
              : undefined}
            actions={<span className="flex items-center" onClick={(e) => e.stopPropagation()}>
              {arrange ? arrangeArrows("module", m.id, m.title) : null}
              <OverflowMenu>
                <DropdownMenuItem disabled={!!busy}
                  onClick={() => void openLesson("new", m.id)}>Add lesson (full editor)</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void copyLink(modulePath(selected, m.id))}>Copy module link</DropdownMenuItem>
                <DropdownMenuItem disabled={!!busy}
                  aria-expanded={openGateModule === m.id}
                  onClick={() => {
                    setOpenGateModule(openGateModule === m.id ? "" : m.id);
                    if (openGateModule !== m.id) setCollapsed(false);
                  }}>Access gate</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setRenamingModule({ id: m.id, title: m.title })}>Rename module</DropdownMenuItem>
                <DropdownMenuItem className="text-destructive focus:text-destructive" disabled={!!busy} onSelect={async () => {
                  if (await ask({
                    title: `Delete module "${m.title}"?`,
                    body: "Lessons stay, ungrouped.",
                    confirmLabel: "Delete module", danger: true,
                  })) void act({ action: "delete-module", module_id: m.id, course_id: selected }, "Module deleted.");
                }}>Delete module</DropdownMenuItem>
              </OverflowMenu>
            </span>}
            {...(lessonSearch || !arrange ? {} : arrangeProps("module", m.id))}
            onGroupDragOver={(e) => { if (dragId && lessons.some((l) => l.id === dragId)) e.preventDefault(); }}
            onGroupDrop={(e) => {
              const lesson = lessons.find((l) => l.id === dragId);
              if (lesson && lesson.module_id !== m.id) {
                e.preventDefault();
                setDragId(""); setDropId("");
                void act({ action: "move-lesson-module", lesson_id: lesson.id, module_id: m.id, course_id: selected }, "Lesson moved to module.");
              }
            }}>
            {openGateModule === m.id && (
              <GateControl target="module" id={m.id} own={m}
                chain={[selectedCourse, m]} sourceNames={["course", "module"]}
                busy={!!busy || !isOwner} onSave={saveGate} />
            )}
            {items.length > 0 ? items.map(lessonRow)
              : <p className="py-2 text-sm text-muted-foreground">{lessonSearch ? "No lessons match." : "No lessons in this module yet."}</p>}
            {showMoreLessons(m.id, items.length, matched.length)}
            {quickAdd(m.id)}
          </TreeGroup>
        );
      })}
      {!arrange && modules.length > moduleRenderLimit && (
        <p className="py-2">
          <Button type="button" variant="outline" size="sm"
            onClick={() => setModuleRenderLimit((n) => n + 50)}>
            Show more modules ({formatNumber(moduleRenderLimit)} of {formatNumber(modules.length)})
          </Button>
        </p>
      )}
      {(() => {
        const matched = lessons.filter((l) => !l.module_id &&
          (!lessonSearch || l.title.toLowerCase().includes(lessonSearch.toLowerCase())));
        const items = matched.slice(0, lessonLimitFor(""));
        if (matched.length === 0) return quickAdd("");
        const collapsed = collapsedModules.has("") && !lessonSearch;
        return (
          <TreeGroup
            open={!collapsed}
            onOpenChange={(open) => setCollapsedModules((prev) => {
              const next = new Set(prev);
              open ? next.delete("") : next.add("");
              return next;
            })}
            toggleLabel={`${collapsed ? "Expand" : "Collapse"} ${modules.length > 0 ? "ungrouped lessons" : "lessons"}`}
            title={modules.length > 0 ? "Ungrouped lessons" : "Lessons"}
            meta={`${formatNumber(lessons.filter((l) => !l.module_id).length)} lessons`}>
            {items.map(lessonRow)}
            {showMoreLessons("", items.length, matched.length)}
            {quickAdd("")}
          </TreeGroup>
        );
      })()}
      <TreeAddRow label="Add module" open={addingModule} onOpenChange={setAddingModule}>
        <Input id="classroom-new-module" autoFocus value={moduleTitle}
          placeholder="New module title" aria-label="New module title"
          className="min-w-48 flex-1"
          onChange={(e) => setModuleTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && moduleTitle.trim()) {
              void act({ action: "create-module", course_id: selected, title: moduleTitle }, "Module created.");
              setModuleTitle("");
              setAddingModule(false);
            }
            if (e.key === "Escape") setAddingModule(false);
          }} />
        <Button type="button" variant="outline" size="sm" disabled={!moduleTitle.trim() || !!busy} onClick={() => {
          void act({ action: "create-module", course_id: selected, title: moduleTitle }, "Module created.");
          setModuleTitle("");
          setAddingModule(false);
        }}>Add module</Button>
        <Button type="button" variant="ghost" size="sm"
          onClick={() => setAddingModule(false)}>Cancel</Button>
      </TreeAddRow>
    </div>
  );

  // Lesson screen REPLACES the course window content (Stage 6 core rule:
  // no editor below a list, at any nesting level).
  const lessonScreen = editingLesson && (
    <div className="flex flex-col gap-4">
      <Field label="Lesson title" htmlFor="classroom-lesson-title">
        <Input id="classroom-lesson-title" value={lessonTitle} maxLength={200} autoFocus={!lessonTitle}
          onChange={(e) => setLessonTitle(e.target.value)} />
      </Field>
      <div className={formGridClass}>
        <Field label="Module" htmlFor="classroom-lesson-module">
          <NativeSelect id="classroom-lesson-module" value={lessonModule} onChange={(e) => setLessonModule(e.target.value)}>
            <option value="">No module</option>
            {modules.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
          </NativeSelect>
        </Field>
        <BloomSelect id="classroom-lesson-bloom" label="Bloom level (optional)"
          value={lessonBloom} onChange={setLessonBloom}
          emptyLabel="Inherit from course" />
        <Field label="Locked teaser" htmlFor="classroom-lesson-teaser">
          <NativeSelect id="classroom-lesson-teaser" value={lessonTeaser ?? ""}
            onChange={(e) => setLessonTeaser(
              (e.target.value || null) as TeaserMode | null)}>
            <option value="">Inherit from course</option>
            <option value="first_paragraph">First paragraph</option>
            <option value="percent_30">First 30%</option>
            <option value="none">No teaser</option>
          </NativeSelect>
        </Field>
      </div>
      {/* Video header decision (phase C, §12.3): kept as the lesson's
          main video (Skool page-video pattern); body media blocks stay
          for everything else. One header field, not a second player. */}
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center font-medium">Header video (optional)</summary>
        <Field label={`Video (${providerLabels("lesson-header")})`} htmlFor="classroom-lesson-video">
          <Input id="classroom-lesson-video" value={lessonVideo}
            placeholder={`Paste ${providerLabels("lesson-header")} link or embed code`}
            onPaste={(e) => {
              // Embed code normalizes on paste: the field shows
              // the canonical link, never raw HTML.
              const parsed = parseEmbedInput(
                e.clipboardData.getData("text"), "lesson-header");
              if (parsed.ok) { e.preventDefault(); setLessonVideo(parsed.url); }
            }}
            onBlur={() => setLessonVideo((v) => canonicalLessonVideo(v))}
            onChange={(e) => setLessonVideo(e.target.value)} />
          {(() => {
            const parsed = lessonVideo.trim()
              ? parseEmbedInput(lessonVideo, "lesson-header") : null;
            return parsed?.ok
              ? <Badge variant="sage">{parsed.label} embed recognized</Badge>
              : null;
          })()}
        </Field>
      </details>
      {editingLesson !== "new" && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-sm font-medium">Access gate (saves immediately)</span>
          <GateControl target="lesson" id={editingLesson.id} own={editingLesson}
            chain={lessonChain(editingLesson).chain}
            sourceNames={lessonChain(editingLesson).names}
            busy={!!busy || !isOwner} onSave={saveGate} />
        </div>
      )}
      <span className="text-sm font-medium">Lesson content</span>
      <LessonEditor
        key={editingLesson === "new" ? `new:${selected}` : editingLesson.id}
        initialPt={editingLesson === "new" ? "" : editingLesson.body_pt ?? ""}
        draftKey={editingLesson === "new" ? `new:${selected}` : editingLesson.id}
        onChange={setLessonJson}
      />
    </div>
  );

  const detail = editingLesson ? lessonScreen : selectedCourse ? (
    <>
      <WindowTabs
        tabs={[["lessons", "Modules & lessons"], ["settings", "Settings"]]}
        active={courseView}
        onChange={(id) => {
          if (id === "settings" && form?.id !== selectedCourse.id) void openCourseForm(selectedCourse);
          setCourseView(id as "lessons" | "settings");
        }}
      />
      {courseView === "lessons" ? lessonsScreen : courseForm}
    </>
  ) : courseForm;

  const windowFooter = editingLesson ? (
    <>
      <span className={footNoteClass}>Changes save automatically</span>
      <Badge variant={!lessonTitle.trim() ? "muted" : lessonDirty ? "gold" : "sage"}>
        {!lessonTitle.trim() ? "Add a title" : lessonDirty ? "Autosaving…" : "Saved"}
      </Badge>
    </>
  ) : form ? (
    <>
      <span className={footNoteClass}>{!form.title.trim() ? "" : formDirty ? "Autosaving…" : "Saved automatically"}</span>
      <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={async () => {
        if (!formDirty || await ask({
          title: "Discard unsaved changes?", body: "Your edits here are not saved yet.",
          confirmLabel: "Discard changes", danger: true,
        })) {
          setForm(null); onSelect("");
        }
      }}>Cancel</Button>
      {form.status === "published"
        ? <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={() => {
            const next = { ...form, status: "draft" }; setForm(next);
            void act({ action: "update-course", course_id: form.id, ...next, prerequisite_course_id: next.prerequisite_course_id || null }, "Course unpublished.")
              .then((ok) => { if (ok) setFormSaved(JSON.stringify(next)); });
          }}>Unpublish</Button>
        : null}
      <Button type="button" size="sm" disabled={!form.title.trim() || !!busy || form.status === "published"}
        onClick={() => void saveCourse(true)}>
        {form.status === "published" ? "Published ✓" : "Publish"}
      </Button>
    </>
  ) : undefined;


  return (<>
    <Card>
      <SectionHeader
        title="Classroom"
        action={!form && (<>
          <Button asChild variant="ghost" size="sm"><a href={`${COMMUNITY_PATH}/classroom`}>View classroom</a></Button>
          <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => void openCourseForm(null)}>New course</Button>
        </>)}
      />
      {error && !hasDetail && <ErrorAlert>{error}{" "}
        <Button type="button" variant="outline" size="sm"
          onClick={() => void loadCourses()}>Retry</Button>
      </ErrorAlert>}
      {list}
      {hasDetail && (
        <EditorWindow
          key={editingLesson ? "lesson" : "course"}
          title={editingLesson
            ? (editingLesson === "new" ? "New lesson" : lessonTitle || "Lesson")
            : (selectedCourse?.title ?? "New course")}
          initialExpanded={!!editingLesson}
          onBack={editingLesson ? () => void closeLesson() : undefined}
          backLabel="Lessons"
          footer={windowFooter}
          onClose={async () => { if (await guardDirty()) { setForm(null); setEditingLesson(null); onSelect(""); } }}
        >
          {error && <ErrorAlert>{error}</ErrorAlert>}
          {detail}
        </EditorWindow>
      )}
    </Card>
    <CategoryManager kind="course" notify={notify} />
  </>);
}
