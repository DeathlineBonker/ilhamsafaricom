// Tiptap lesson editor (Admin Depth B). Admin-only; members never load this.
// Slash commands, table, task list, highlight, alignment, YouTube embed,
// image upload (drag-drop/paste), character count, autosave draft.
import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import { Table } from "@tiptap/extension-table";
import { TableRow } from "@tiptap/extension-table-row";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableCell } from "@tiptap/extension-table-cell";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Highlight } from "@tiptap/extension-highlight";
import { TextAlign } from "@tiptap/extension-text-align";
import { Youtube } from "@tiptap/extension-youtube";
import { CharacterCount } from "@tiptap/extension-character-count";
import { FileHandler } from "@tiptap/extension-file-handler";
import { Typography } from "@tiptap/extension-typography";
import { Extension } from "@tiptap/core";
import Suggestion from "@tiptap/suggestion";
import { EDITOR_PROFILES, charCountState } from "./editor-profiles";
import { draftKey as makeDraftKey, loadJsonDraft, pruneDrafts, saveJsonDraft } from "./editor-drafts";
import { UPLOAD_ACCEPT, UPLOAD_MAX_STAFF_BYTES, uploadImages } from "./media/upload-client";
import { cleanPastedHtml } from "./editor-paste";
import { ResourceMention, parseInternalUrl } from "./mention";
import { ResourcePicker } from "./admin/ResourcePicker";
import { call } from "./admin/api";

const SLASH_ITEMS: { title: string; command: string }[] = [
  { title: "Heading 2", command: "h2" },
  { title: "Heading 3", command: "h3" },
  { title: "Bullet list", command: "bullet" },
  { title: "Numbered list", command: "ordered" },
  { title: "Checklist", command: "task" },
  { title: "Quote", command: "quote" },
  { title: "Table", command: "table" },
  { title: "Divider", command: "divider" },
  { title: "Code block", command: "code" },
];

function runSlash(editor: any, command: string) {
  const chain = editor.chain().focus();
  if (command === "h2") chain.toggleHeading({ level: 2 }).run();
  else if (command === "h3") chain.toggleHeading({ level: 3 }).run();
  else if (command === "bullet") chain.toggleBulletList().run();
  else if (command === "ordered") chain.toggleOrderedList().run();
  else if (command === "task") chain.toggleTaskList().run();
  else if (command === "quote") chain.toggleBlockquote().run();
  else if (command === "table") chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
  else if (command === "divider") chain.setHorizontalRule().run();
  else if (command === "code") chain.toggleCodeBlock().run();
}

// Minimal slash menu on @tiptap/suggestion: type "/" at line start.
const SlashCommands = Extension.create({
  name: "slashCommands",
  addProseMirrorPlugins() {
    return [
      Suggestion({
        editor: this.editor,
        char: "/",
        startOfLine: true,
        items: ({ query }: { query: string }) =>
          SLASH_ITEMS.filter((i) => i.title.toLowerCase().includes(query.toLowerCase())),
        command: ({ editor, range, props }: any) => {
          editor.chain().focus().deleteRange(range).run();
          runSlash(editor, props.command);
        },
        render: () => {
          let el: HTMLDivElement | null = null;
          let host: HTMLElement | null = null;
          let items: typeof SLASH_ITEMS = [];
          let selected = 0;
          let commandFn: ((item: (typeof SLASH_ITEMS)[number]) => void) | null = null;
          const place = (rect: DOMRect | null | undefined) => {
            if (!el || !rect) return;
            // Inside a native <dialog> (Manage EditorWindow, top
            // layer) a body-appended menu renders UNDER the dialog
            // and is invisible; the menu lives in the dialog instead.
            // The dialog's translate makes it the containing block
            // for fixed children, so viewport coords are converted
            // to dialog coords here.
            const hostRect = host && host !== document.body
              ? host.getBoundingClientRect() : null;
            const dx = hostRect ? hostRect.left + (host?.clientLeft ?? 0) : 0;
            const dy = hostRect ? hostRect.top + (host?.clientTop ?? 0) : 0;
            el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - el.offsetWidth - 8)) - dx}px`;
            // Flip above the cursor when below-space is the smaller
            // side, and cap height to that side so the menu never
            // runs past the viewport edge (it scrolls inside).
            const gap = 6, pad = 8;
            const belowSpace = window.innerHeight - rect.bottom - gap - pad;
            const aboveSpace = rect.top - gap - pad;
            const flipUp = belowSpace < Math.min(el.scrollHeight, 320)
              && aboveSpace > belowSpace;
            const available = flipUp ? aboveSpace : belowSpace;
            el.style.maxHeight = `${Math.max(0, Math.min(320, available))}px`;
            const top = flipUp ? rect.top - gap - el.offsetHeight : rect.bottom + gap;
            el.style.top = `${Math.min(Math.max(pad, top), Math.max(pad, window.innerHeight - el.offsetHeight - pad)) - dy}px`;
          };
          const paint = () => {
            if (!el) return;
            el.innerHTML = items
              .map(
                (i, idx) =>
                  `<div data-idx="${idx}" style="display:flex;align-items:center;min-height:44px;padding:10px 12px;box-sizing:border-box;cursor:pointer;border-radius:6px;${idx === selected ? "background:rgba(127,127,127,.25)" : ""}">${i.title}</div>`,
              )
              .join("");
            el.querySelectorAll("[data-idx]").forEach((node) => {
              node.addEventListener("mousedown", (e) => {
                e.preventDefault();
                commandFn?.(items[Number((node as HTMLElement).dataset.idx)]);
              });
            });
            el.querySelector(`[data-idx="${selected}"]`)
              ?.scrollIntoView({ block: "nearest" });
          };
          return {
            onStart: (props: any) => {
              items = props.items;
              selected = 0;
              commandFn = props.command;
              el = document.createElement("div");
              el.style.cssText =
                "position:fixed;z-index:9999;background:var(--color-bg,#fbf9f5);color:inherit;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:10px;padding:6px;box-shadow:0 10px 32px rgba(0,0,0,.2);font-size:13.5px;min-width:min(180px,calc(100vw - 16px));max-width:calc(100vw - 16px);max-height:min(320px,60dvh);overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box";
              host = props.editor?.view?.dom?.closest?.("dialog") ?? document.body;
              host?.appendChild(el);
              paint();
              place(props.clientRect?.());
            },
            onUpdate: (props: any) => {
              items = props.items;
              commandFn = props.command;
              paint();
              place(props.clientRect?.());
            },
            onKeyDown: (props: any) => {
              if (props.event.key === "ArrowDown") { selected = Math.min(selected + 1, items.length - 1); paint(); return true; }
              if (props.event.key === "ArrowUp") { selected = Math.max(selected - 1, 0); paint(); return true; }
              if (props.event.key === "Enter") { if (items[selected]) commandFn?.(items[selected]); return true; }
              return false;
            },
            onExit: () => { el?.remove(); el = null; host = null; },
          };
        },
      }),
    ];
  },
});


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

function safeParse(json: string): object | string {
  try {
    return JSON.parse(json) as object;
  } catch {
    return "";
  }
}

export function LessonEditor({
  initialJson,
  draftKey,
  accountId,
  onChange,
}: {
  initialJson: string;
  draftKey: string;
  /** Signed-in staff account; falls back to the shell's
   *  [data-editor-account] (CommunityLayout) so the draft is bound
   *  to the account, never the old shared "admin" bucket (D5). */
  accountId?: string;
  onChange: (json: string) => void;
}) {
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [picker, setPicker] = useState(false);
  const [savedAt, setSavedAt] = useState("");
  const [uploadStatus, setUploadStatus] = useState("");
  const [failedUploads, setFailedUploads] = useState<File[]>([]);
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
  const uploadAndInsert = async (files: File[], pos?: number) => {
    const ed = editorRef.current;
    if (!ed || !files.length) return;
    setUploadStatus(files.length > 1 ? `Uploading ${files.length} images…` : "Uploading image…");
    const results = await uploadImages(files, {
      maxBytes: UPLOAD_MAX_STAFF_BYTES,
      onFileProgress: (i, f) =>
        setUploadStatus(`Uploading image ${i + 1} of ${files.length} — ${Math.round(f * 100)}%`),
    });
    const failed: File[] = [];
    for (const r of results) {
      if (r.url) {
        if (pos !== undefined)
          ed.chain().insertContentAt(pos, { type: "image", attrs: { src: r.url, alt: "" } }).run();
        else ed.chain().focus().setImage({ src: r.url, alt: "" }).run();
      } else failed.push(r.file);
    }
    setFailedUploads(failed);
    setUploadStatus(failed.length
      ? results.find((r) => r.error)?.error ?? "Upload failed."
      : "Image uploaded.");
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<any>(null);

  const editor = useEditor({
    extensions: [
      StarterKit,
      Image,
      Placeholder.configure({ placeholder: "Write your lesson… type / for blocks" }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      Highlight,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Youtube.configure({ nocookie: true }),
      // Hard limit = server PT maxChars: typing/paste stops at the
      // cap instead of producing a body the server must reject.
      CharacterCount.configure({ limit: EDITOR_PROFILES.lesson.maxChars }),
      Typography,
      SlashCommands,
      ResourceMention,
      FileHandler.configure({
        allowedMimeTypes: ["image/png", "image/jpeg", "image/webp", "image/gif"],
        // ED-23: multi-file queue with progress + retry (shared core).
        onDrop: (_ed, files, pos) => { void uploadAndInsert(files, pos); },
        onPaste: (_ed, files) => { void uploadAndInsert(files); },
      }),
    ],
    editorProps: {
      handlePaste: (_view, event) => {
        const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
        const target = parseInternalUrl(text);
        if (target) {
        event.preventDefault();
        // Pasted internal URL auto-converts to a mention chip (title
        // resolved server-side; falls back to a plain link).
        void call<any[]>("classroom", { action: "resource-search", search: target.id })
          .then((hits) => {
            const hit = hits.find((h) => h.kind === target.kind && h.id === target.id);
            if (hit) editorRef.current?.chain().focus().insertContent([
              { type: "resourceMention", attrs: { kind: hit.kind, id: hit.id, title: hit.title, href: hit.href } },
              { type: "text", text: " " },
            ]).run();
            else editorRef.current?.chain().focus().insertContent(text).run();
          })
          .catch(() => editorRef.current?.chain().focus().insertContent(text).run());
        return true;
      }
      // ED-39: Docs/Word/web paste cleanup (lesson profile).
      const html = event.clipboardData?.getData("text/html") ?? "";
      if (html && /<(p|div|ul|ol|li|h[1-6]|blockquote|table|strong|b|em|i|a|img)\b/i.test(html)) {
        const cleaned = cleanPastedHtml(html, EDITOR_PROFILES.lesson);
        if (cleaned.html) {
          event.preventDefault();
          editorRef.current?.chain().focus().insertContent(cleaned.html).run();
          if (cleaned.removedImages)
            setUploadStatus("External images were not copied — upload the image instead.");
          return true;
        }
      }
      return false;
      },
    },
    content: initialJson ? safeParse(initialJson) : "",
    immediatelyRender: false,
    onUpdate: ({ editor }) => {
      const json = JSON.stringify(editor.getJSON());
      onChange(json);
      saveJsonDraft(localStorage, lessonDraftKey, json);
      setSavedAt(new Date().toLocaleTimeString());
    },
  });

  useEffect(() => {
    if (!editor || initialJson) return;
    try {
      pruneDrafts(localStorage);
      const json = loadJsonDraft(localStorage, lessonDraftKey);
      if (json) editor.commands.setContent(safeParse(json));
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  editorRef.current = editor;
  if (!editor) return null;
  const btn = (icon: string, label: string, active: boolean, run: () => void) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={active ? "cm-tool cm-tool--on" : "cm-tool"}
      onMouseDown={(e) => { e.preventDefault(); run(); }}
    >
      <Icon name={icon} />
    </button>
  );
  const sep = <span className="cm-tool-sep" aria-hidden="true" />;
  const words = editor.storage.characterCount?.words?.() ?? 0;
  const chars = charCountState(
    editor.storage.characterCount?.characters?.() ?? 0, EDITOR_PROFILES.lesson);
  const applyLink = () => {
    const url = (linkUrl ?? "").trim();
    const safe = url.startsWith("/") && !url.startsWith("//")
      || /^https?:\/\//i.test(url);
    if (url && safe) editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
    setLinkUrl(null);
  };

  return (
    <div className="cm-editor">
      <div className="cm-toolbar" role="toolbar" aria-label="Lesson formatting">
        {btn("h2", "Heading 2", editor.isActive("heading", { level: 2 }), () => editor.chain().focus().toggleHeading({ level: 2 }).run())}
        {btn("h3", "Heading 3", editor.isActive("heading", { level: 3 }), () => editor.chain().focus().toggleHeading({ level: 3 }).run())}
        {sep}
        {btn("bold", "Bold", editor.isActive("bold"), () => editor.chain().focus().toggleBold().run())}
        {btn("italic", "Italic", editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run())}
        {btn("underline", "Underline", editor.isActive("underline"), () => editor.chain().focus().toggleUnderline().run())}
        {btn("strike", "Strikethrough", editor.isActive("strike"), () => editor.chain().focus().toggleStrike().run())}
        {btn("code", "Inline code", editor.isActive("code"), () => editor.chain().focus().toggleCode().run())}
        {btn("highlight", "Highlight", editor.isActive("highlight"), () => editor.chain().focus().toggleHighlight().run())}
        {sep}
        {btn("bullet", "Bullet list", editor.isActive("bulletList"), () => editor.chain().focus().toggleBulletList().run())}
        {btn("ordered", "Numbered list", editor.isActive("orderedList"), () => editor.chain().focus().toggleOrderedList().run())}
        {btn("task", "Checklist", editor.isActive("taskList"), () => editor.chain().focus().toggleTaskList().run())}
        {btn("quote", "Quote", editor.isActive("blockquote"), () => editor.chain().focus().toggleBlockquote().run())}
        {sep}
        {btn("table", "Insert table", editor.isActive("table"), () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}
        {btn("link", "Link", editor.isActive("link"), () => setLinkUrl(editor.getAttributes("link").href ?? ""))}
        {btn("mention", "Mention resource (@)", picker, () => setPicker(!picker))}
        {btn("image", "Upload image", false, () => fileRef.current?.click())}
        {btn("video", "Embed YouTube video", false, () => setVideoUrl(""))}
        {sep}
        {btn("undo", "Undo", false, () => editor.chain().focus().undo().run())}
        {btn("redo", "Redo", false, () => editor.chain().focus().redo().run())}
        <span className="cm-toolbar-spacer" />
        <button type="button" title={preview ? "Back to editing" : "Preview lesson"}
          aria-pressed={preview}
          className={preview ? "cm-tool cm-tool--on cm-tool--label" : "cm-tool cm-tool--label"}
          onMouseDown={(e) => { e.preventDefault(); setPreview(!preview); }}>
          <Icon name={preview ? "pencil" : "eye"} /> {preview ? "Edit" : "Preview"}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={UPLOAD_ACCEPT}
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) void uploadAndInsert(files);
            e.target.value = "";
          }}
        />
      </div>
      {picker && (
        <ResourcePicker
          onClose={() => setPicker(false)}
          onPick={(m) => {
            editor.chain().focus().insertContent([
              { type: "resourceMention", attrs: m },
              { type: "text", text: " " },
            ]).run();
            setPicker(false);
          }}
        />
      )}
      {videoUrl !== null && (
        <div className="cm-toolbar" style={{ gap: 8 }}>
          <input autoFocus value={videoUrl} placeholder="YouTube URL" style={{ flex: 1 }}
            onChange={(e) => setVideoUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && videoUrl) { e.preventDefault(); editor.chain().focus().setYoutubeVideo({ src: videoUrl }).run(); setVideoUrl(null); }
              if (e.key === "Escape") setVideoUrl(null);
            }} />
          <button type="button" className="cm-tool" onMouseDown={(e) => {
            e.preventDefault();
            if (videoUrl) editor.chain().focus().setYoutubeVideo({ src: videoUrl }).run();
            setVideoUrl(null);
          }}>Embed</button>
        </div>
      )}
      {linkUrl !== null && (
        <div className="cm-toolbar" style={{ gap: 8 }}>
          <input
            autoFocus
            value={linkUrl}
            placeholder="https://…"
            style={{ flex: 1 }}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); applyLink(); }
              if (e.key === "Escape") setLinkUrl(null);
            }}
          />
          <button type="button" className="cm-tool" onMouseDown={(e) => { e.preventDefault(); applyLink(); }}>Apply</button>
          <button type="button" className="cm-tool" onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().unsetLink().run();
            setLinkUrl(null);
          }}>Remove</button>
        </div>
      )}
      <BubbleMenu editor={editor}>
        <div className="cm-toolbar" style={{ borderRadius: 10, boxShadow: "0 6px 24px rgba(0,0,0,.18)" }}>
          {btn("bold", "Bold", editor.isActive("bold"), () => editor.chain().focus().toggleBold().run())}
          {btn("italic", "Italic", editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run())}
          {btn("underline", "Underline", editor.isActive("underline"), () => editor.chain().focus().toggleUnderline().run())}
          {btn("highlight", "Highlight", editor.isActive("highlight"), () => editor.chain().focus().toggleHighlight().run())}
          {btn("link", "Link", editor.isActive("link"), () => setLinkUrl(editor.getAttributes("link").href ?? ""))}
        </div>
      </BubbleMenu>
      {editor.isActive("image") && (
        <div className="cm-toolbar" style={{ gap: 8 }}>
          <label htmlFor="lesson-image-alt">Image description (alt text)</label>
          <input
            id="lesson-image-alt"
            style={{ flex: 1 }}
            maxLength={300}
            placeholder="Describe the image for screen readers"
            value={String(editor.getAttributes("image").alt ?? "")}
            onChange={(e) =>
              editor.chain().updateAttributes("image", { alt: e.target.value }).run()}
          />
          <button type="button" className="cm-tool"
            onMouseDown={(e) => { e.preventDefault(); editor.chain().focus().deleteSelection().run(); }}>
            Remove image
          </button>
        </div>
      )}
      {preview ? (
        <div className="tiptap" dangerouslySetInnerHTML={{ __html: editor.getHTML() }} />
      ) : (
        <EditorContent editor={editor} />
      )}
      <p className="cm-muted" style={{ padding: "0 14px 10px", margin: 0 }} role="status" aria-live="polite">
        {words} words
        {chars.near ? ` · ${chars.count.toLocaleString("en-US")} / ${chars.limit.toLocaleString("en-US")} characters${chars.over ? " — too long" : ""}` : ""}
        {savedAt ? ` · draft saved ${savedAt}` : ""}
        {uploadStatus ? ` · ${uploadStatus}` : ""}
        {failedUploads.length > 0 && (
          <button type="button" className="cm-tool" style={{ marginLeft: 8 }}
            onClick={() => void uploadAndInsert(failedUploads)}>
            Retry upload
          </button>
        )}
      </p>
    </div>
  );
}
