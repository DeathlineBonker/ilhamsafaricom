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
import { uploadImage } from "./admin/upload";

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
          let items: typeof SLASH_ITEMS = [];
          let selected = 0;
          let commandFn: ((item: (typeof SLASH_ITEMS)[number]) => void) | null = null;
          const paint = () => {
            if (!el) return;
            el.innerHTML = items
              .map(
                (i, idx) =>
                  `<div data-idx="${idx}" style="padding:7px 12px;cursor:pointer;border-radius:6px;${idx === selected ? "background:rgba(127,127,127,.25)" : ""}">${i.title}</div>`,
              )
              .join("");
            el.querySelectorAll("[data-idx]").forEach((node) => {
              node.addEventListener("mousedown", (e) => {
                e.preventDefault();
                commandFn?.(items[Number((node as HTMLElement).dataset.idx)]);
              });
            });
          };
          return {
            onStart: (props: any) => {
              items = props.items;
              selected = 0;
              commandFn = props.command;
              el = document.createElement("div");
              el.style.cssText =
                "position:fixed;z-index:9999;background:#fff;color:#1c1a18;border:1px solid rgba(127,127,127,.4);border-radius:10px;padding:6px;box-shadow:0 10px 32px rgba(0,0,0,.2);font-size:13.5px;min-width:180px";
              const rect = props.clientRect?.();
              if (rect) { el.style.left = `${rect.left}px`; el.style.top = `${rect.bottom + 6}px`; }
              document.body.appendChild(el);
              paint();
            },
            onUpdate: (props: any) => {
              items = props.items;
              commandFn = props.command;
              const rect = props.clientRect?.();
              if (el && rect) { el.style.left = `${rect.left}px`; el.style.top = `${rect.bottom + 6}px`; }
              paint();
            },
            onKeyDown: (props: any) => {
              if (props.event.key === "ArrowDown") { selected = Math.min(selected + 1, items.length - 1); paint(); return true; }
              if (props.event.key === "ArrowUp") { selected = Math.max(selected - 1, 0); paint(); return true; }
              if (props.event.key === "Enter") { if (items[selected]) commandFn?.(items[selected]); return true; }
              return false;
            },
            onExit: () => { el?.remove(); el = null; },
          };
        },
      }),
    ];
  },
});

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
  onChange,
}: {
  initialJson: string;
  draftKey: string;
  onChange: (json: string) => void;
}) {
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [savedAt, setSavedAt] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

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
      CharacterCount,
      Typography,
      SlashCommands,
      FileHandler.configure({
        allowedMimeTypes: ["image/png", "image/jpeg", "image/webp", "image/gif"],
        onDrop: (ed, files, pos) => {
          files.forEach((file) => {
            void uploadImage(file).then((url) =>
              ed.chain().insertContentAt(pos, { type: "image", attrs: { src: url } }).run(),
            );
          });
        },
        onPaste: (ed, files) => {
          files.forEach((file) => {
            void uploadImage(file).then((url) => ed.chain().focus().setImage({ src: url }).run());
          });
        },
      }),
    ],
    content: initialJson ? safeParse(initialJson) : "",
    immediatelyRender: false,
    onUpdate: ({ editor }) => {
      const json = JSON.stringify(editor.getJSON());
      onChange(json);
      try {
        localStorage.setItem(`sdq-lesson-draft:${draftKey}`, json);
        setSavedAt(new Date().toLocaleTimeString());
      } catch { /* storage blocked: editing still works */ }
    },
  });

  useEffect(() => {
    if (!editor || initialJson) return;
    try {
      const draft = localStorage.getItem(`sdq-lesson-draft:${draftKey}`);
      if (draft && draft.length > 30) editor.commands.setContent(safeParse(draft));
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  if (!editor) return null;
  const btn = (label: string, active: boolean, run: () => void, title?: string) => (
    <button
      type="button"
      title={title ?? label}
      className={active ? "cm-tool cm-tool--on" : "cm-tool"}
      onMouseDown={(e) => { e.preventDefault(); run(); }}
    >
      {label}
    </button>
  );
  const words = editor.storage.characterCount?.words?.() ?? 0;
  const applyLink = () => {
    if (linkUrl) editor.chain().focus().extendMarkRange("link").setLink({ href: linkUrl }).run();
    setLinkUrl(null);
  };

  return (
    <div className="cm-editor">
      <div className="cm-toolbar">
        {btn("H2", editor.isActive("heading", { level: 2 }), () => editor.chain().focus().toggleHeading({ level: 2 }).run())}
        {btn("H3", editor.isActive("heading", { level: 3 }), () => editor.chain().focus().toggleHeading({ level: 3 }).run())}
        {btn("B", editor.isActive("bold"), () => editor.chain().focus().toggleBold().run(), "Bold")}
        {btn("I", editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run(), "Italic")}
        {btn("U", editor.isActive("underline"), () => editor.chain().focus().toggleUnderline().run(), "Underline")}
        {btn("S", editor.isActive("strike"), () => editor.chain().focus().toggleStrike().run(), "Strikethrough")}
        {btn("Code", editor.isActive("code"), () => editor.chain().focus().toggleCode().run(), "Inline code")}
        {btn("Mark", editor.isActive("highlight"), () => editor.chain().focus().toggleHighlight().run(), "Highlight")}
        {btn("• List", editor.isActive("bulletList"), () => editor.chain().focus().toggleBulletList().run())}
        {btn("1. List", editor.isActive("orderedList"), () => editor.chain().focus().toggleOrderedList().run())}
        {btn("☑ Tasks", editor.isActive("taskList"), () => editor.chain().focus().toggleTaskList().run(), "Checklist")}
        {btn("Quote", editor.isActive("blockquote"), () => editor.chain().focus().toggleBlockquote().run())}
        {btn("Table", editor.isActive("table"), () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}
        {btn("Link", editor.isActive("link"), () => setLinkUrl(editor.getAttributes("link").href ?? ""))}
        {btn("Image", false, () => fileRef.current?.click(), "Upload image")}
        {btn("Video", false, () => setVideoUrl(""), "Embed YouTube")}
        {btn("↩", false, () => editor.chain().focus().undo().run(), "Undo")}
        {btn("↪", false, () => editor.chain().focus().redo().run(), "Redo")}
        {btn(preview ? "Edit" : "Preview", preview, () => setPreview(!preview))}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void uploadImage(file).then((url) => editor.chain().focus().setImage({ src: url }).run());
            e.target.value = "";
          }}
        />
      </div>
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
          {btn("B", editor.isActive("bold"), () => editor.chain().focus().toggleBold().run())}
          {btn("I", editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run())}
          {btn("U", editor.isActive("underline"), () => editor.chain().focus().toggleUnderline().run())}
          {btn("Mark", editor.isActive("highlight"), () => editor.chain().focus().toggleHighlight().run())}
          {btn("Link", editor.isActive("link"), () => setLinkUrl(editor.getAttributes("link").href ?? ""))}
        </div>
      </BubbleMenu>
      {preview ? (
        <div className="tiptap" dangerouslySetInnerHTML={{ __html: editor.getHTML() }} />
      ) : (
        <EditorContent editor={editor} />
      )}
      <p className="cm-muted" style={{ padding: "0 14px 10px", margin: 0 }}>
        {words} words{savedAt ? ` · draft saved ${savedAt}` : ""}
      </p>
    </div>
  );
}
