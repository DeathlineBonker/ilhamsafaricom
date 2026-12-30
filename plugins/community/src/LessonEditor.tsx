// Lesson editor (Manage): thin React skin over the shared wysiwyg
// core (Kontrak G, spike-proven). Slash/bubble/link/video/upload/
// draft-envelope/paste/media/alt-panel live in wysiwyg.ts, once, for
// every surface. This file owns only what is lesson-specific:
// - the lesson-only TipTap extensions (table/task/text-align),
//   injected into the core so they never enter the member bundle;
// - the Manage toolbar, preview toggle and resource picker;
// - binding the shared draft envelope to account+lesson and
//   reporting TipTap JSON up (ClassroomTab converts to Portable
//   Text at save; initial content arrives as stored body_pt).
import { useEffect, useRef, useState } from "react";
import { Table } from "@tiptap/extension-table";
import { TableRow } from "@tiptap/extension-table-row";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableCell } from "@tiptap/extension-table-cell";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { TextAlign } from "@tiptap/extension-text-align";
import { initWysiwyg, normalizeMediaDoc, type Wysiwyg } from "./wysiwyg";
import { EDITOR_PROFILES, charCountState } from "./editor-profiles";
import { draftKey as makeDraftKey, loadJsonDraft, pruneDrafts, saveJsonDraft } from "./editor-drafts";
import { renderPortableHtml } from "./portable";
import { providerLabels } from "./media/registry";
import { parseInternalUrl } from "./mention";
import { Button } from "../../../src/components/ui/button";
import { ResourcePicker } from "./admin/ResourcePicker";
import { formatNumber, mutedClass } from "./admin/window";
import { call } from "./admin/api";

// Toolbar icons (Stage 8): one consistent 24px stroke set (Lucide-style
// paths, authored inline — no icon dependency), rendered at 17px.
// Every button carries title + aria-label with the element name (hover
// tooltip), per owner direction.
const ICONS: Record<string, string> = {
  h2: '<path d="M4 12h8M4 18V6M12 18V6"/><path d="M17 18v-6a2.5 2.5 0 0 1 5 0v6"/>',
  h3: '<path d="M4 12h8M4 18V6M12 18V6"/><path d="M17.5 10.5h3l-2 3.5 2 3.5h-3.5"/>',
  bold: '<path d="M6 12h7a4 4 0 1 0 0-8H6v8Zm0 8h8a4 4 0 0 0 0-8H6v8Z"/>',
  italic: '<path d="M19 4h-9M14 20H5M15 4 9 20"/>',
  underline: '<path d="M6 4v6a6 6 0 0 0 12 0V4M4 20h16"/>',
  strike: '<path d="M16 5.5A3.5 3.5 0 0 0 12.5 3h-1a3.5 3.5 0 0 0-1 6.9M8 18.5A3.5 3.5 0 0 0 11.5 21h1a3.5 3.5 0 0 0 1-6.9M4 12h16"/>',
  code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>',
  highlight: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  bullet: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1" fill="currentColor"/><circle cx="3.5" cy="12" r="1" fill="currentColor"/><circle cx="3.5" cy="18" r="1" fill="currentColor"/>',
  ordered: '<path d="M10 6h11M10 12h11M10 18h11"/><path d="M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>',
  task: '<rect x="3" y="5" width="6" height="6" rx="1.5"/><path d="m4.5 8 1.2 1.2L8 6.8M3 15h6v6H3z" opacity=".55"/><path d="M13 7h8M13 17h8"/>',
  quote: '<path d="M10 11H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6a4 4 0 0 1-4 4M20 11h-4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6a4 4 0 0 1-4 4"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16M15 4v16"/>',
  link: '<path d="M10 14a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 10a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-4.5-4.5L6 21"/>',
  video: '<rect x="2.5" y="5" width="14" height="14" rx="2"/><path d="m16.5 10.5 5-3v9l-5-3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  eye: '<path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  mention: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  pencil: '<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
};
function Icon({ name }: { name: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: ICONS[name] ?? "" }} />
  );
}

export function LessonEditor({
  initialPt,
  draftKey,
  accountId,
  onChange,
}: {
  /** Stored Portable Text JSON (lesson body_pt); "" for a new lesson. */
  initialPt: string;
  draftKey: string;
  /** Signed-in staff account; falls back to the shell's
   *  [data-editor-account] (CommunityLayout) so the draft is bound
   *  to the account, never the old shared "admin" bucket (D5). */
  accountId?: string;
  onChange: (json: string) => void;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const wysRef = useRef<Wysiwyg | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [preview, setPreview] = useState(false);
  const [picker, setPicker] = useState(false);
  const [savedAt, setSavedAt] = useState("");
  const [, setTick] = useState(0);
  // D5/ED-37: expiring draft bound to account + surface + lesson id,
  // same envelope as every other editor surface.
  const [resolvedAccountId] = useState(() => accountId
    ?? (typeof document !== "undefined"
      ? document.querySelector<HTMLElement>("[data-editor-account]")?.dataset.editorAccount
      : undefined)
    ?? "anon");
  const lessonDraftKey = makeDraftKey({
    accountId: resolvedAccountId, surface: "lesson", contentId: draftKey, field: "body",
  });

  useEffect(() => {
    const root = mountRef.current;
    if (!root) return;
    root.dataset.profile = "lesson";
    root.dataset.bare = "";
    root.dataset.label = "Lesson content";
    root.dataset.placeholder = "Write your lesson… type / for blocks";
    if (initialPt) root.dataset.pt = initialPt;
    const wys = initWysiwyg(root, {
      extensions: [
        Table.configure({ resizable: true }),
        TableRow, TableHeader, TableCell,
        TaskList, TaskItem.configure({ nested: true }),
        TextAlign.configure({ types: ["heading", "paragraph"] }),
      ],
      // Pasted internal URL auto-converts to a resource mention chip
      // (title resolved server-side; falls back to a plain link).
      pasteInternalUrl: (text, editor) => {
        const target = parseInternalUrl(text);
        if (!target) return false;
        void call<any[]>("classroom", { action: "resource-search", search: target.id })
          .then((hits) => {
            const hit = hits.find((h) => h.kind === target.kind && h.id === target.id);
            if (hit) editor.chain().focus().insertContent([
              { type: "resourceMention", attrs: { kind: hit.kind, id: hit.id, title: hit.title, href: hit.href } },
              { type: "text", text: " " },
            ]).run();
            else editor.chain().focus().insertContent(text).run();
          })
          .catch(() => editor.chain().focus().insertContent(text).run());
        return true;
      },
    });
    wysRef.current = wys;
    const onInput = () => {
      const json = JSON.stringify(wys.editor.getJSON());
      onChangeRef.current(json);
      saveJsonDraft(localStorage, lessonDraftKey, json);
      setSavedAt(new Date().toLocaleTimeString());
      setTick((t) => t + 1);
    };
    root.addEventListener("wys:input", onInput);
    const onSelection = () => setTick((t) => t + 1);
    wys.editor.on("selectionUpdate", onSelection);
    // Draft restore only into a fresh lesson (never over stored
    // content). emitUpdate so ClassroomTab state and the draft
    // envelope both see the restored body immediately.
    if (!initialPt) {
      try {
        pruneDrafts(localStorage);
        const json = loadJsonDraft(localStorage, lessonDraftKey);
        if (json) wys.editor.commands.setContent(
          normalizeMediaDoc(JSON.parse(json)), { emitUpdate: true });
      } catch { /* ignore */ }
    }
    setTick((t) => t + 1);
    return () => {
      root.removeEventListener("wys:input", onInput);
      wys.editor.off("selectionUpdate", onSelection);
      wys.destroy();
      wysRef.current = null;
    };
    // Mount once per lesson (ClassroomTab keys by lesson id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const wys = wysRef.current;
  const editor = wys?.editor;
  // onClick, not onMouseDown: keyboard Enter/Space must run the tool
  // (S2); every command chain refocuses the editor, restoring selection.
  const btn = (icon: string, label: string, active: boolean, run: () => void) => (
    <Button
      type="button"
      variant={active ? "secondary" : "ghost"}
      size="icon"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={run}
    >
      <Icon name={icon} />
    </Button>
  );
  const sep = <span className="mx-1 h-6 w-px bg-border" aria-hidden="true" />;
  const chain = () => editor?.chain().focus();
  const words = editor?.storage.characterCount?.words?.() ?? 0;
  const chars = charCountState(
    editor?.storage.characterCount?.characters?.() ?? 0, EDITOR_PROFILES.lesson);

  return (
    <div className="flex flex-col gap-2">
      <div
        className="flex flex-wrap items-center gap-1 rounded-lg border border-border p-1"
        role="toolbar" aria-label="Lesson formatting"
        onKeyDown={(e) => {
          // Arrow/Home/End travel across toolbar buttons (keyboard path).
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])"),
          );
          const at = items.indexOf(document.activeElement as HTMLButtonElement);
          if (at < 0) return;
          e.preventDefault();
          const next = e.key === "Home" ? 0
            : e.key === "End" ? items.length - 1
            : (at + (e.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }}
      >
        {btn("h2", "Heading 2", !!editor?.isActive("heading", { level: 2 }), () => chain()?.toggleHeading({ level: 2 }).run())}
        {btn("h3", "Heading 3", !!editor?.isActive("heading", { level: 3 }), () => chain()?.toggleHeading({ level: 3 }).run())}
        {sep}
        {btn("bold", "Bold", !!editor?.isActive("bold"), () => chain()?.toggleBold().run())}
        {btn("italic", "Italic", !!editor?.isActive("italic"), () => chain()?.toggleItalic().run())}
        {btn("underline", "Underline", !!editor?.isActive("underline"), () => chain()?.toggleUnderline().run())}
        {btn("strike", "Strikethrough", !!editor?.isActive("strike"), () => chain()?.toggleStrike().run())}
        {btn("code", "Inline code", !!editor?.isActive("code"), () => chain()?.toggleCode().run())}
        {btn("highlight", "Highlight", !!editor?.isActive("highlight"), () => chain()?.toggleHighlight().run())}
        {sep}
        {btn("bullet", "Bullet list", !!editor?.isActive("bulletList"), () => chain()?.toggleBulletList().run())}
        {btn("ordered", "Numbered list", !!editor?.isActive("orderedList"), () => chain()?.toggleOrderedList().run())}
        {btn("task", "Checklist", !!editor?.isActive("taskList"), () => (chain() as any)?.toggleTaskList().run())}
        {btn("quote", "Quote", !!editor?.isActive("blockquote"), () => chain()?.toggleBlockquote().run())}
        {sep}
        {btn("table", "Insert table", !!editor?.isActive("table"), () => (chain() as any)?.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}
        {btn("link", "Link", !!editor?.isActive("link"), () => wys?.command("link"))}
        {btn("mention", "Mention resource (@)", picker, () => setPicker(!picker))}
        {btn("image", "Attach media (image, video, audio, PDF, PPT or ZIP)", false, () => wys?.command("media"))}
        {btn("video", `Embed video or presentation (${providerLabels("editor")}) — link or embed code`, false, () => wys?.command("video"))}
        {sep}
        {btn("undo", "Undo", false, () => chain()?.undo().run())}
        {btn("redo", "Redo", false, () => chain()?.redo().run())}
        <span className="flex-1" />
        <Button type="button" variant="ghost" size="sm"
          title={preview ? "Back to editing" : "Preview lesson"}
          aria-pressed={preview}
          onClick={() => setPreview(!preview)}>
          <Icon name={preview ? "pencil" : "eye"} /> {preview ? "Edit" : "Preview"}
        </Button>
      </div>
      {picker && (
        <ResourcePicker
          onClose={() => setPicker(false)}
          onPick={(m) => {
            editor?.chain().focus().insertContent([
              { type: "resourceMention", attrs: m },
              { type: "text", text: " " },
            ]).run();
            setPicker(false);
          }}
        />
      )}
      {/* Preview renders the same Portable Text HTML members see. */}
      {preview && wys && (
        <div className="tiptap"
          dangerouslySetInnerHTML={{ __html: renderPortableHtml(wys.getPortable()) }} />
      )}
      <div ref={mountRef} style={preview ? { display: "none" } : undefined} />
      <p className={mutedClass} role="status" aria-live="polite">
        {formatNumber(words)} words
        {chars.near ? ` · ${formatNumber(chars.count)} / ${formatNumber(chars.limit)} characters${chars.over ? " — too long" : ""}` : ""}
        {savedAt ? ` · draft saved ${savedAt}` : ""}
      </p>
    </div>
  );
}
