// Kontrak G slice 2 guard: one editor core. LessonEditor is a thin
// React skin over wysiwyg.ts (spike: core + injected lesson
// extensions accepts a full lesson doc and round-trips Portable
// Text; core alone rejects taskItem, which is why the skin injects
// table/task/text-align instead of the core importing them into the
// member bundle). Duplicated slash/bubble/link/upload/draft systems
// in the skin must stay dead.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { filterSlashCommands, normalizeMediaDoc } from "../src/wysiwyg";
import { EDITOR_PROFILES } from "../src/editor-profiles";

const src = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const lesson = () => src("plugins/community/src/LessonEditor.tsx");
const wys = () => src("plugins/community/src/wysiwyg.ts");

describe("one editor core (Kontrak G)", () => {
  test("slash commands are profile-true", () => {
    const member = filterSlashCommands("", "member").map((c) => c.id);
    expect(member).toContain("mention");
    expect(member).not.toContain("table");
    expect(member).not.toContain("heading2");
    // Batch C: post composer/edit surfaces carry headings.
    const post = filterSlashCommands("", "member", "composer").map((c) => c.id);
    expect(post).toContain("heading2"); expect(post).toContain("heading3");
    expect(filterSlashCommands("", "member", "comment").map((c) => c.id)).not.toContain("heading2");
    const admin = filterSlashCommands("", "admin").map((c) => c.id);
    expect(admin).toContain("heading2");
    expect(admin).not.toContain("table");
    expect(admin).not.toContain("task");
    const lessonIds = filterSlashCommands("", "lesson").map((c) => c.id);
    expect(lessonIds).toContain("table");
    expect(lessonIds).toContain("task");
    expect(lessonIds).toContain("media");
    expect(lessonIds).toContain("video");
    // Lesson mentions are resources, never member mentions.
    expect(lessonIds).not.toContain("mention");
    expect(filterSlashCommands("tabel", "lesson")[0]?.id).toBe("table");
    expect(filterSlashCommands("checklist", "lesson")[0]?.id).toBe("task");
    // Profile table and core menu name the same slash ids.
    expect([...EDITOR_PROFILES.lesson.slashCommands].sort())
      .toEqual([...lessonIds].sort());
    expect([...EDITOR_PROFILES.member.slashCommands].sort())
      .toEqual([...member].sort());
  });

  test("embed media nodes always carry src (save converter needs it)", () => {
    const doc = normalizeMediaDoc({ type: "doc", content: [
      { type: "media", attrs: { kind: "embed", provider: "vimeo", providerId: "123456789" } },
      { type: "media", attrs: { kind: "embed", src: "https://www.loom.com/share/abcdef0123456789" } },
    ] });
    expect(doc.content[0].attrs.src).toContain("vimeo.com/123456789");
    expect(doc.content[1].attrs.provider).toBe("loom");
  });

  test("skin injects lesson extensions; core never imports them", () => {
    expect(lesson()).toContain("initWysiwyg(root, {");
    expect(lesson()).toContain("extensions: [");
    expect(lesson()).toContain("@tiptap/extension-table");
    expect(lesson()).toContain("@tiptap/extension-task-list");
    // Member bundle guard (ED-34): table/task/text-align stay out.
    expect(wys()).not.toContain("extension-table");
    expect(wys()).not.toContain("extension-task");
    expect(wys()).not.toContain("extension-text-align");
    expect(wys()).not.toContain("@tiptap/react");
  });

  test("duplicated slash/bubble/link/upload systems stay dead in skin", () => {
    const skin = lesson();
    for (const dead of [
      "makeSlashCommands", "SLASH_ITEMS", "BubbleMenu", "useEditor",
      "EditorContent", "uploadImages", "FileHandler", "StarterKit",
      "cleanPastedHtml", "MediaNode", "linkUrl", "videoUrl",
      "failedUploads",
    ]) expect(skin).not.toContain(dead);
    // Toolbar delegates to the core doors instead.
    expect(skin).toContain('wys?.command("link")');
    expect(skin).toContain('wys?.command("video")');
    expect(skin).toContain('wys?.command("media")');
    // Draft: shared envelope, account-bound, json payload unchanged.
    expect(skin).toContain("saveJsonDraft");
    expect(skin).toContain("loadJsonDraft");
    expect(skin).toContain("data-editor-account");
  });

  test("core keeps lesson nodes only when extensions are injected", () => {
    expect(wys()).toContain("keepLessonNodes");
    expect(wys()).toContain('"table", "tableRow", "tableHeader", "tableCell", "taskList", "taskItem"');
    // Member/admin downgrade path still exists (no silent crash).
    expect(wys()).toContain('n.type === "table" && !keepLessonNodes');
  });
});
