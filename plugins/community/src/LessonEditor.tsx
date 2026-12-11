// Tiptap lesson editor (Slice 5.5). Admin-only; members never load this.
import Image from "@tiptap/extension-image";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { BubbleMenu } from "@tiptap/react/menus";
import { useEffect } from "react";

export function LessonEditor({
  resetKey,
  onChange,
}: {
  resetKey: number;
  onChange: (json: string) => void;
}) {
  const editor = useEditor({
    extensions: [StarterKit, Image, Placeholder.configure({ placeholder: "Write your lesson…" })],
    content: "",
    immediatelyRender: false,
    onUpdate: ({ editor }) => onChange(JSON.stringify(editor.getJSON())),
  });

  useEffect(() => {
    editor?.commands.clearContent();
  }, [resetKey, editor]);

  if (!editor) return null;
  const btn = (label: string, active: boolean, run: () => void) => (
    <button
      type="button"
      className={active ? "cm-tool cm-tool--on" : "cm-tool"}
      onMouseDown={(e) => { e.preventDefault(); run(); }}
    >
      {label}
    </button>
  );
  return (
    <div className="cm-editor">
      <div className="cm-toolbar">
        {btn("H2", editor.isActive("heading", { level: 2 }), () =>
          editor.chain().focus().toggleHeading({ level: 2 }).run())}
        {btn("B", editor.isActive("bold"), () => editor.chain().focus().toggleBold().run())}
        {btn("I", editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run())}
        {btn("• List", editor.isActive("bulletList"), () =>
          editor.chain().focus().toggleBulletList().run())}
        {btn("1. List", editor.isActive("orderedList"), () =>
          editor.chain().focus().toggleOrderedList().run())}
        {btn("Quote", editor.isActive("blockquote"), () =>
          editor.chain().focus().toggleBlockquote().run())}
        {btn("Link", editor.isActive("link"), () => {
          const url = window.prompt("Link URL");
          if (url) editor.chain().focus().setLink({ href: url }).run();
        })}
        {btn("Image", false, () => {
          const url = window.prompt("Image URL");
          if (url) editor.chain().focus().setImage({ src: url }).run();
        })}
      </div>
      <BubbleMenu editor={editor}>
        <div className="cm-toolbar" style={{ borderRadius: 10, boxShadow: "0 6px 24px rgba(0,0,0,.18)" }}>
          {btn("B", editor.isActive("bold"), () => editor.chain().focus().toggleBold().run())}
          {btn("I", editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run())}
          {btn("H2", editor.isActive("heading", { level: 2 }), () =>
            editor.chain().focus().toggleHeading({ level: 2 }).run())}
          {btn("Link", editor.isActive("link"), () => {
            const url = window.prompt("Link URL");
            if (url) editor.chain().focus().setLink({ href: url }).run();
          })}
        </div>
      </BubbleMenu>
      <EditorContent editor={editor} />
    </div>
  );
}
