// Shared editor core for every send/publish surface (post, comment,
// edit, quest, review, event, admin descriptions, Manage lessons).
// LessonEditor.tsx is a thin React skin over this core (Kontrak G):
// it injects the lesson-only extensions (table/task/text-align, so
// they never enter the member bundle) and owns only the Manage
// toolbar/preview/resource-picker; slash/bubble/link/upload/draft/
// paste/media live here, once. TipTap (vanilla
// @tiptap/core) is the editing engine; Portable Text is the stored
// rich format and the legacy plain-text body is a projection of it
// (see ./portable). Editor refine R2 (ED-01..ED-12, ED-40):
// - "/" slash command and "@" member mention are @tiptap/suggestion
//   menus positioned by Floating UI at the cursor (the EmDash pattern),
//   rendered as ARIA listboxes. No media buttons outside the editor:
//   one "+" button inserts the slash trigger for discoverability.
// - Bubble menu on selection (bold/italic/code/link), link edit /
//   unlink / open panel, insert forms anchored at the cursor with
//   inline validation errors, Cmd/Ctrl+K for link, shortcut help.
// Markup: <div data-wys data-name="body" data-placeholder="...">initial
// legacy plain text</div>. Two hidden inputs stay in sync so existing
// FormData submit handlers keep working unchanged: name="body" holds
// the plain projection, name="body_pt" holds the Portable Text JSON.
// Optional attrs: data-profile="admin"|"lesson" enables headings,
// code block and divider (member surfaces have no heading node at
// all, D3), data-enter-send makes plain Enter submit the form,
// data-hint shows the first-time hint line, data-label aria-label.
import {
  Editor, Extension, Node as EditorNode, getMarkRange, mergeAttributes,
  type AnyExtension, type Content,
} from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { memberJson } from "./member-api";
import Image from "@tiptap/extension-image";
import Youtube from "@tiptap/extension-youtube";
import Placeholder from "@tiptap/extension-placeholder";
import Typography from "@tiptap/extension-typography";
import Highlight from "@tiptap/extension-highlight";
import CharacterCount from "@tiptap/extension-character-count";
import { BubbleMenu } from "@tiptap/extension-bubble-menu";
import { Suggestion, type SuggestionProps } from "@tiptap/suggestion";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  autoUpdate, computePosition, flip, offset, shift, size,
  type VirtualElement,
} from "@floating-ui/dom";
import {
  legacyTextToPortable,
  parsePortableText,
  portableCharCount,
  portableToTiptapJson,
  tiptapJsonToPortable,
  portableToPlain,
  type PortableText,
  type TiptapNode,
} from "./portable";
// R4/R5 (ED-23/24/35/37/38/39): profile/draft/paste/upload cores.
import {
  charCountState, editorProfile, starterKitSwitches,
} from "./editor-profiles";
import {
  clearDraft, draftIdentityFor, draftKey as makeDraftKey, loadDraft,
  pruneDrafts, saveDraft as persistDraft,
} from "./editor-drafts";
import { cleanPastedHtml } from "./editor-paste";
import {
  uploadImages, validateUploadFile,
} from "./media/upload-client";
import {
  MEDIA_PATH_RE, embedPageUrl, kindFromSrc, parseEmbedInput, providerLabels,
  providersForSurface, recognizeEmbed, renderMediaHtml, uploadAccept,
} from "./media/registry";
import type { MediaBlock, UploadKind, UploadedMedia } from "./media/model";
import { ResourceMention, parseInternalUrl } from "./mention";
import { COMMUNITY_PATH } from "./constants";

export interface Wysiwyg {
  command(id: SlashCommandId): void;
  /** Upload + insert files picked outside the editor. Attach buttons
   *  open their picker synchronously in the click (user activation
   *  intact, O2) and hand the chosen files here once the editor is
   *  ready — the upload path stays the one uploadAndInsert below. */
  insertFiles(files: File[]): void;
  /** The TipTap instance, for skins that render their own toolbar
   *  (LessonEditor). Content/draft/upload stay core-owned. */
  editor: Editor;
  destroy(): void;
  getText(): string;
  getPortable(): PortableText;
  setPortable(pt: PortableText | string | null | undefined): void;
  setText(text: string): void;
  clear(): void;
  focus(): void;
  isEmpty(): boolean;
  /** C3 reply-to-reply prefill: insert a member @mention chip at the
   *  start, only into an empty editor (never clobbers a draft).
   *  Returns whether it inserted. */
  insertMention(member: { id: string; name: string }): boolean;
  el: HTMLElement;
}

export type SlashCommandId =
  | "media" | "video" | "link" | "mention"
  | "bold" | "italic" | "code"
  | "bullet" | "numbered" | "quote"
  | "heading2" | "heading3" | "codeBlock" | "divider"
  | "table" | "task";

export interface SlashCommand {
  id: SlashCommandId;
  label: string;
  hint: string;
  icon: string;
  group: "Insert" | "Format" | "Blocks";
  keywords: string[];
  /** Admin/lesson profile only (headings, code block, divider). */
  rich?: boolean;
  /** Lesson profile only (table/task nodes are injected by the
   *  LessonEditor skin; other surfaces have no such nodes). */
  lessonOnly?: boolean;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { id: "media", label: "Media", hint: "Image, audio, PDF, PPT, ZIP", icon: "📎", group: "Insert", keywords: ["gambar", "foto", "picture", "upload", "photo", "image", "audio", "pdf", "ppt", "pptx", "presentasi", "file", "lampiran", "attach"] },
  // Hint + provider keywords dari provider contract registry
  // (surface editor): provider baru muncul di slash tanpa salinan.
  { id: "video", label: "Video", hint: providerLabels("editor"), icon: "▶", group: "Insert", keywords: ["video", "yt", "embed", "presentasi", "presentation", ...providersForSurface("editor")] },
  { id: "link", label: "Link", hint: "", icon: "↗", group: "Insert", keywords: ["tautan", "url", "href"] },
  { id: "mention", label: "Mention member", hint: "", icon: "@", group: "Insert", keywords: ["member", "anggota", "sebut", "tag"] },
  { id: "bold", label: "Bold", hint: "", icon: "B", group: "Format", keywords: ["tebal", "strong"] },
  { id: "italic", label: "Italic", hint: "", icon: "I", group: "Format", keywords: ["miring", "em"] },
  { id: "code", label: "Code", hint: "", icon: "</>", group: "Format", keywords: ["kode", "monospace", "inline"] },
  { id: "bullet", label: "Bullet list", hint: "", icon: "•", group: "Blocks", keywords: ["daftar", "list", "titik", "ul"] },
  { id: "numbered", label: "Numbered list", hint: "", icon: "1.", group: "Blocks", keywords: ["daftar", "angka", "ordered", "ol"] },
  { id: "quote", label: "Quote", hint: "", icon: "❝", group: "Blocks", keywords: ["kutipan", "blockquote"] },
  { id: "heading2", label: "Heading 2", hint: "", icon: "H2", group: "Blocks", keywords: ["judul", "h2", "heading"], rich: true },
  { id: "heading3", label: "Heading 3", hint: "", icon: "H3", group: "Blocks", keywords: ["judul", "h3", "heading"], rich: true },
  { id: "codeBlock", label: "Code block", hint: "", icon: "{ }", group: "Blocks", keywords: ["kode", "blok", "pre"], rich: true },
  { id: "divider", label: "Divider", hint: "", icon: "—", group: "Blocks", keywords: ["garis", "pemisah", "hr", "line"], rich: true },
  { id: "task", label: "Checklist", hint: "Checkboxes", icon: "☑", group: "Blocks", keywords: ["checklist", "task", "todo", "centang", "tugas"], rich: true, lessonOnly: true },
  { id: "table", label: "Table", hint: "3 × 3", icon: "▦", group: "Blocks", keywords: ["tabel", "table", "grid", "kolom"], rich: true, lessonOnly: true },
];

/** Pure: slash menu filtering. Prefix matches rank before substring
 *  matches; Indonesian keywords (gambar/foto/tautan) find the command. */
export function filterSlashCommands(
  query: string,
  profile: boolean | "member" | "admin" | "lesson",
  surface?: string,
): SlashCommand[] {
  const q = query.trim().toLowerCase();
  const richProfile = profile === true || profile === "admin" || profile === "lesson";
  // Batch C: post composer/edit surfaces carry headings for members;
  // comment/other member surfaces keep the lean profile.
  const postSurface = surface === "composer" || surface === "post";
  const available = SLASH_COMMANDS.filter((c) =>
    (!c.rich || richProfile || (postSurface && (c.id === "heading2" || c.id === "heading3")))
    && (!c.lessonOnly || profile === "lesson")
    // Lesson mentions are resources (toolbar picker + pasted internal
    // URL chip), never member mentions.
    && !(profile === "lesson" && c.id === "mention"));
  if (!q) return available;
  const scored = available.flatMap((c) => {
    const hay = [c.id.toLowerCase(), c.label.toLowerCase(), ...c.keywords];
    if (hay.some((h) => h.startsWith(q))) return [{ c, score: 0 }];
    if (hay.some((h) => h.includes(q))) return [{ c, score: 1 }];
    return [];
  });
  return scored.sort((a, b) => a.score - b.score).map((s) => s.c);
}

/** Pure: floating-menu max-height. Never floor above the space the
 *  viewport actually offers (the old 160px floor pushed the slash
 *  menu off-screen near the bottom edge); the menu scrolls inside. */
export function menuMaxHeight(availableHeight: number, cap = 340): number {
  if (!Number.isFinite(availableHeight) || availableHeight <= 0) return 0;
  return Math.max(0, Math.min(cap, Math.floor(availableHeight)));
}

export { youtubeIdFromUrl as youtubeId } from "./media/registry";

/** Own uploaded media only — external hotlinks never enter (R4). */
const isOwnMediaUrl = (url: string) => MEDIA_PATH_RE.test(url.trim());
const isOwnImageUrl = (url: string) =>
  isOwnMediaUrl(url) && /\.(png|jpg|webp|gif)$/.test(url.trim());

/** Bare domains get https://; internal paths stay; only
 *  http(s)/mailto/internal survive. Null = invalid (show inline error,
 *  never silently degrade to plain text, ED-11). */
export function normalizeUrl(raw: string): string | null {
  const v = raw.trim();
  if (!v || /[\s<>"'`\\]/.test(v)) return null;
  if (v.startsWith("//")) return null;
  if (v.startsWith("/")) return v;
  if (v.startsWith("#")) return v;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`;
  try {
    const u = new URL(withScheme);
    if (!["http:", "https:", "mailto:"].includes(u.protocol)) return null;
    if (u.protocol !== "mailto:" && (!u.hostname.includes(".") && u.hostname !== "localhost"))
      return null;
    return withScheme;
  } catch { return null; }
}

export type InsertValidation =
  | { ok: true; url: string }
  | { ok: false; error: string };

/** Pure: insert-form validation with a human error (ED-11). */
export function validateInsertUrl(
  kind: "link" | "video" | "media", raw: string,
): InsertValidation {
  const v = raw.trim();
  if (!v) return { ok: false, error: "Paste a URL first." };
  if (kind === "video") {
    // One embed door (parseEmbedInput): provider URL in any form
    // or the whole iframe embed code; video + presentation
    // providers (Slides/Canva enter here, no second slash
    // command). Result is always the canonical page URL — raw
    // HTML is never stored.
    const parsed = parseEmbedInput(v, "editor");
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return { ok: true, url: parsed.url };
  }
  const url = normalizeUrl(v);
  if (!url)
    return { ok: false, error: "That link is not valid. Use https://… or a /community/… path." };
  if (kind === "media" && !isOwnMediaUrl(url))
    return { ok: false, error: "External media links are not accepted — upload the file instead." };
  return { ok: true, url };
}

/** Pure: split trailing sentence punctuation off a typed URL so
 *  autolink does not swallow it (ED-15). Balanced ")" stays. */
export function splitUrlPunctuation(url: string): { url: string; trail: string } {
  let trail = "";
  let rest = url;
  while (rest) {
    const last = rest[rest.length - 1];
    if (".,;:!?".includes(last)) { trail = last + trail; rest = rest.slice(0, -1); }
    else if (last === ")" && (rest.match(/\(/g) ?? []).length < (rest.match(/\)/g) ?? []).length) {
      trail = last + trail; rest = rest.slice(0, -1);
    } else break;
  }
  return { url: rest, trail };
}

// Member mention chip. Portable Text mention inlines come back from
// portableToTiptapJson as `mention` nodes (resource mentions as
// `resourceMention`, shared with the lesson editor), so both nodes
// must exist in the schema or loading prefilled/draft content throws.
// The chip stores the member id (ED-17); the label is display only.
const Mention = EditorNode.create({
  name: "mention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      id: { default: "" },
      label: { default: "" },
      kind: { default: null },
      href: { default: null },
    };
  },
  parseHTML() {
    return [{
      tag: "span[data-wys-mention]",
      getAttrs: (el) => {
        const e = el as HTMLElement;
        return {
          id: e.getAttribute("data-wys-mention") ?? "",
          label: (e.textContent ?? "").replace(/^@/, ""),
        };
      },
    }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, {
      class: "wys__chip",
      "data-wys-mention": String(node.attrs.id ?? ""),
    }), `@${String(node.attrs.label ?? node.attrs.id ?? "")}`];
  },
  renderText({ node }) {
    return `@${String(node.attrs.label ?? node.attrs.id ?? "")}`;
  },
});

/** Embed blocks arriving from portableToTiptapJson carry
 *  provider/providerId but no src; the converter back recognizes an
 *  embed only from attrs.src, so fill it (and the reverse) or the
 *  block would be dropped on save. Pure; mutates and returns doc. */
export function normalizeMediaDoc<T>(doc: T): T {
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (n.type === "media" && n.attrs?.kind === "embed") {
      if (!n.attrs.src && n.attrs.provider && n.attrs.providerId)
        n.attrs.src = embedPageUrl(n.attrs);
      else if (n.attrs.src && !n.attrs.provider) {
        const ref = recognizeEmbed(String(n.attrs.src));
        if (ref) { n.attrs.provider = ref.provider; n.attrs.providerId = ref.providerId; }
      }
    }
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return doc;
}

/**
 * portableToTiptapJson can emit nodes/marks this editor's schema does
 * not carry (heading/codeBlock/divider on member surfaces, table, task
 * lists, underline/strike/highlight marks from richer profiles).
 * ProseMirror throws on unknown types, so downgrade them to the
 * closest supported shape instead of crashing the editor.
 */
function sanitizeDoc(
  node: TiptapNode, richProfile: boolean, keepLessonNodes = false, allowHeading = richProfile,
): TiptapNode {
  const textOf = (n: TiptapNode): string =>
    n.type === "text" ? n.text ?? "" : (n.content ?? []).map(textOf).join("");
  const para = (text: string): TiptapNode => ({
    type: "paragraph",
    ...(text ? { content: [{ type: "text", text }] } : {}),
  });
  const walk = (n: TiptapNode): TiptapNode | null => {
    if (!n || typeof n.type !== "string") return null;
    if (n.type === "horizontalRule") return richProfile ? { type: "horizontalRule" } : null;
    if (n.type === "codeBlock" && !richProfile) return para(textOf(n));
    if (n.type === "table" && !keepLessonNodes) {
      const rows = (n.content ?? []).map((row) =>
        (row.content ?? []).map((cell) => textOf(cell)).filter(Boolean).join(" · "));
      return para(rows.filter(Boolean).join("\n"));
    }
    const type =
      n.type === "heading" && !allowHeading ? "paragraph"
      : n.type === "taskList" && !keepLessonNodes ? "bulletList"
      : n.type === "taskItem" && !keepLessonNodes ? "listItem"
      : n.type;
    const known = ["doc", "paragraph", "heading", "blockquote", "bulletList",
      "orderedList", "listItem", "text", "hardBreak", "image", "youtube", "media",
      "mention", "resourceMention", "codeBlock", "horizontalRule",
      ...(keepLessonNodes
        ? ["table", "tableRow", "tableHeader", "tableCell", "taskList", "taskItem"]
        : [])];
    if (!known.includes(type)) {
      const text = textOf(n);
      return text ? para(text) : null;
    }
    const out: TiptapNode = { type };
    if (n.attrs) out.attrs = { ...n.attrs };
    if (type === "media" && out.attrs?.kind === "embed"
      && !out.attrs.src && out.attrs.provider && out.attrs.providerId)
      out.attrs.src = embedPageUrl(out.attrs as any);
    if (n.type === "text") {
      out.text = n.text ?? "";
      const marks = (n.marks ?? []).filter((m) =>
        ["bold", "italic", "link", "code",
          ...(richProfile ? ["underline", "strike", "highlight"] : [])]
          .includes(m.type));
      if (marks.length) out.marks = marks;
    }
    if (n.content) {
      out.content = n.content
        .map(walk)
        .filter((c): c is TiptapNode => c !== null);
    }
    return out;
  };
  const doc = walk(node);
  if (!doc || doc.type !== "doc" || !doc.content?.length)
    return { type: "doc", content: [{ type: "paragraph" }] };
  return doc;
}


/** R4 media node: every non-image kind renders in the editor with
 *  the registry markup (data-media-*) on the editor surface:
 *  host-facade embeds keep their facade, provider-facade and
 *  presentation embeds render static — no live player in the
 *  editor (provider contract, Tahap 3). */
const MediaNode = EditorNode.create({
  name: "media",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      kind: { default: "file" }, src: { default: null },
      provider: { default: null }, providerId: { default: null },
      width: { default: null }, height: { default: null },
      alt: { default: null }, caption: { default: null },
      poster: { default: null }, name: { default: null },
      size: { default: null }, mime: { default: null },
      duration: { default: null },
    };
  },
  parseHTML() {
    return [{
      tag: "[data-media-kind]",
      getAttrs: (el) => {
        const e = el as HTMLElement;
        return {
          kind: e.getAttribute("data-media-kind") ?? "file",
          provider: e.getAttribute("data-media-provider"),
          providerId: e.getAttribute("data-media-provider-id"),
          src: e.querySelector("img,video,audio,a")?.getAttribute("src")
            ?? e.querySelector("a")?.getAttribute("href"),
        };
      },
    }];
  },
  renderHTML({ node }) {
    return ["div", {
      "data-wys-media": String(node.attrs.kind ?? "file"),
      "data-media-kind": String(node.attrs.kind ?? "file"),
    }, String(node.attrs.name ?? node.attrs.src ?? "Media")];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("div");
      dom.setAttribute("data-wys-media", String(node.attrs.kind ?? "file"));
      dom.contentEditable = "false";
      const block = { _type: "media", _key: "", ...node.attrs } as MediaBlock;
      dom.innerHTML = renderMediaHtml(block, { surface: "editor" })
        || `<p class="media media--file">${String(node.attrs.name ?? "Uploading…")}</p>`;
      // Facade/file links must not navigate away while editing.
      dom.addEventListener("click", (e) => e.preventDefault());
      return { dom };
    };
  },
});

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const style = document.createElement("style");
  style.textContent = `
.wys{position:relative;display:flex;flex-direction:column;min-height:0}.wys__mount{flex:1 1 auto;min-height:var(--wys-min-height,48px);display:flex;flex-direction:column}.wys__mount>.wys__box{flex:1 1 auto;min-height:0}
.wys__box{padding:var(--spacing-3) var(--spacing-3-5);border-radius:var(--radius);border:1px solid color-mix(in srgb,currentColor 20%,transparent);font:inherit;font-size:var(--font-size-base);line-height:1.55;min-height:var(--wys-min-height,48px);outline:none;overflow-wrap:anywhere;max-height:var(--wys-max-height,min(50dvh,420px));overflow-y:auto;overscroll-behavior:contain}
.wys__box:focus{border-color:color-mix(in srgb,currentColor 45%,transparent)}
.wys__box p{margin:0 0 .55em}.wys__box p:last-child{margin-bottom:0}
.wys__box p.is-editor-empty:first-child::before{content:attr(data-placeholder);opacity:.5;pointer-events:none;float:left;height:0}
.wys--title-first .wys__box>:first-child{font-size:19px;font-weight:700}
.wys__box h2{font-size:21px;line-height:1.3;margin:.7em 0 .35em}
.wys__box h3{font-size:var(--font-size-lg);line-height:1.35;margin:.7em 0 .35em}
.wys__box ul,.wys__box ol{margin:0 0 .55em;padding-left:1.45em}
.wys__box li p{margin:0}
.wys__box blockquote{margin:0 0 .55em;padding-left:var(--spacing-3-5);border-left:3px solid color-mix(in srgb,currentColor 28%,transparent);opacity:.92}
.wys__box a{text-decoration:underline;text-underline-offset:var(--spacing-0-5);cursor:pointer}
.wys__box code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.92em;padding:var(--spacing-px) var(--spacing-1-25);border-radius:5px;background:color-mix(in srgb,currentColor 9%,transparent)}
.wys__box pre{margin:0 0 .55em;padding:var(--spacing-3) var(--spacing-3-5);border-radius:var(--radius-input);background:color-mix(in srgb,currentColor 8%,transparent);overflow-x:auto}
.wys__box pre code{padding:0;background:none}
.wys__box hr{border:0;border-top:1px solid color-mix(in srgb,currentColor 25%,transparent);margin:var(--spacing-3-5) 0}
.wys__box .wys__chip,.wys__box a.mention-chip{display:inline-block;padding:var(--spacing-px) var(--spacing-2-25);border-radius:var(--radius-full);background:color-mix(in srgb,currentColor 10%,transparent);font-weight:650;text-decoration:none;white-space:nowrap}
.wys__box img{display:block;max-width:100%;height:auto;border-radius:var(--radius-input);margin:var(--spacing-2) 0}
.wys__box img.ProseMirror-selectednode{outline:2px solid color-mix(in srgb,currentColor 55%,transparent);outline-offset:var(--spacing-0-5)}
.wys__box div[data-youtube-video]{margin:var(--spacing-2) 0;border-radius:var(--radius-input);overflow:hidden;background:#000;aspect-ratio:16/9}
.wys__box div[data-youtube-video] iframe{display:block;width:100%;height:100%;border:0}
.wys__bar{display:flex;align-items:center;gap:var(--spacing-1-5);margin-top:var(--spacing-1)}
.wys__bar button{min-width:var(--tap-target);min-height:var(--tap-target);border:0;border-radius:var(--radius-input);background:none;color:inherit;font:inherit;font-size:var(--font-size-lg);cursor:pointer;opacity:.65;display:grid;place-items:center}
.wys__bar button:hover,.wys__bar button:focus-visible{opacity:1;background:color-mix(in srgb,currentColor 8%,transparent)}
.wys__hint{font-size:var(--font-size-ui-sm);opacity:.55;margin:0;flex:1;min-width:0}
.wys__menu{position:fixed;margin:0;inset:auto;z-index:80;width:min(320px,calc(100vw - 16px));max-height:min(340px,60dvh);overflow-y:auto;overscroll-behavior:contain;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:var(--radius-card);background:var(--color-bg,#fbf9f5);color:var(--color-text,inherit);box-shadow:0 16px 40px rgba(20,18,16,.22);padding:var(--spacing-1-5);box-sizing:border-box}
.wys__group{font-size:var(--font-size-2xs);font-weight:700;letter-spacing:.06em;text-transform:uppercase;opacity:.5;padding:var(--spacing-2) var(--spacing-2-5) var(--spacing-1)}
.wys__opt{display:flex;gap:var(--spacing-2-5);align-items:center;width:100%;text-align:left;padding:var(--spacing-2) var(--spacing-2-5);min-height:var(--tap-target);border:0;border-radius:9px;background:none;color:inherit;font:inherit;cursor:pointer;box-sizing:border-box}
.wys__opt.is-active{background:color-mix(in srgb,currentColor 9%,transparent)}
.wys__opt .wys__icon{flex:none;width:30px;height:30px;display:grid;place-items:center;border-radius:var(--radius-sm);background:color-mix(in srgb,currentColor 8%,transparent);font-size:var(--font-size-ui-sm);font-weight:700}
.wys__opt .wys__avatar{flex:none;width:30px;height:30px;border-radius:50%;object-fit:cover;display:grid;place-items:center;background:color-mix(in srgb,currentColor 12%,transparent);font-size:var(--font-size-xs);font-weight:700}
.wys__opt .wys__meta{flex:1;min-width:0}
.wys__opt b{display:block;font-size:var(--font-size-ui);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wys__opt small{display:block;opacity:.6;font-size:var(--font-size-ui-sm);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wys__empty{padding:var(--spacing-3) var(--spacing-2-5);font-size:var(--font-size-sm);opacity:.65}
.wys__panel{position:fixed;margin:0;inset:auto;z-index:90;width:min(360px,calc(100vw - 16px));border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:var(--radius-card);background:var(--color-bg,#fbf9f5);color:var(--color-text,inherit);box-shadow:0 16px 40px rgba(20,18,16,.22);padding:var(--spacing-3-5);box-sizing:border-box;overflow-y:auto;overscroll-behavior:contain}
.wys__panel h3{margin:0 0 var(--spacing-2-5);font-size:var(--font-size-ui)}
.wys__panel form{display:flex;flex-direction:column;gap:var(--spacing-2)}
.wys__panel input{width:100%;box-sizing:border-box;padding:var(--spacing-2-75) var(--spacing-3);min-height:var(--tap-target);border-radius:9px;border:1px solid color-mix(in srgb,currentColor 22%,transparent);background:transparent;color:inherit;font:inherit;font-size:var(--font-size-base)}
.wys__panel input[aria-invalid="true"]{border-color:#c2410c}
.wys__error{margin:0;font-size:var(--font-size-ui-sm);color:#c2410c}
.wys__panel-actions{display:flex;gap:var(--spacing-2);flex-wrap:wrap;align-items:center;margin-top:var(--spacing-0-5)}
.wys__panel-actions button,.wys__panel-actions a{min-height:var(--tap-target);padding:var(--spacing-2) var(--spacing-4);border-radius:9px;border:0;background:#3f5244;color:#fbf9f5;font:inherit;font-size:var(--font-size-sm);font-weight:650;cursor:pointer;display:inline-flex;align-items:center;text-decoration:none}
.wys__panel-actions .wys__ghost{background:none;color:inherit;opacity:.7}
.wys__panel-actions .wys__ghost:hover{opacity:1}
.wys__shortcuts{margin:0;display:grid;grid-template-columns:auto 1fr;gap:var(--spacing-2) var(--spacing-3-5);font-size:var(--font-size-sm)}
.wys__shortcuts dt{font-weight:700;white-space:nowrap}
.wys__shortcuts dd{margin:0;opacity:.75}
.wys__bubble{position:fixed;z-index:85;display:flex;gap:var(--spacing-0-5);max-width:calc(100vw - 16px);overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;padding:var(--spacing-1);border-radius:11px;background:var(--color-bg,#fbf9f5);color:var(--color-text,inherit);border:1px solid color-mix(in srgb,currentColor 18%,transparent);box-shadow:0 10px 28px rgba(20,18,16,.2)}
.wys__bubble button{min-width:var(--tap-target);min-height:var(--tap-target);border:0;border-radius:var(--radius-sm);background:none;color:inherit;font:inherit;font-size:var(--font-size-ui);cursor:pointer;display:grid;place-items:center;padding:0 var(--spacing-2-5)}
.wys__bubble button:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
.wys__bubble button.is-active{background:color-mix(in srgb,currentColor 14%,transparent);font-weight:750}
.wys__sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.wys__box mark{background:color-mix(in srgb,#f5c542 45%,transparent);color:inherit;border-radius:3px;padding:0 var(--spacing-0-5)}
.wys__box img[data-uploading]{opacity:.55}.wys__upload-preview{display:flex;flex-wrap:wrap;gap:var(--spacing-2);margin:var(--spacing-2) 0}.wys__upload-preview img{max-width:100%;border-radius:var(--radius-input)}.wys__bubble[popover]{margin:0;inset:auto}
.wys__box .media{margin:var(--spacing-2) 0}.wys__box .media__img{margin:0}.wys__box .media__video{width:100%;border-radius:var(--radius-input);background:#000}.wys__box .media__audio{width:100%}.wys__box .media--embed{position:relative;border-radius:var(--radius-input);overflow:hidden;background:#000;aspect-ratio:16/9}.wys__box .media--embed.media--vertical{aspect-ratio:9/16;max-width:320px}.wys__box .media__embed-static{display:grid;place-items:center;height:100%;background:var(--color-brand);color:var(--color-on-brand);font-weight:650;text-decoration:none}.wys__box .media__file{display:inline-flex;gap:var(--spacing-2);padding:var(--spacing-2-5) var(--spacing-3-5);border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:var(--radius-input);text-decoration:none}.wys__box .media--presentation .media__frame,.wys__box .media--embed .media__frame{display:block;width:100%;height:100%;border:0}.wys__box .media--pdf .media__pdf{display:block;width:100%;height:min(70dvh,560px);border:0;border-radius:var(--radius-input);background:#fff}
.wys__box [data-wys-media].ProseMirror-selectednode{outline:2px solid color-mix(in srgb,currentColor 55%,transparent);outline-offset:var(--spacing-0-5)}
[data-surface="comment"] .wys__box{padding-right:var(--spacing-13)}
.wys__meta{display:flex;align-items:center;gap:var(--spacing-2-5);flex-wrap:wrap;margin-top:var(--spacing-0-5);font-size:var(--font-size-ui-sm)}
.wys__status{opacity:.75}.wys__status button{min-height:var(--tap-target);min-width:var(--tap-target);border:0;border-radius:var(--radius-sm);background:none;color:inherit;font:inherit;font-weight:650;cursor:pointer;text-decoration:underline}
.wys__count{margin-left:auto;opacity:.6;font-variant-numeric:tabular-nums}.wys__count--over{color:#c2410c;opacity:1;font-weight:700}
.wys__warning{margin:var(--spacing-1) 0 0;font-size:var(--font-size-ui-sm);color:#b45309}
.wys__alt{display:flex;align-items:center;gap:var(--spacing-2);flex-wrap:wrap;margin-top:var(--spacing-1-5);font-size:var(--font-size-ui-sm)}
.wys__alt input{flex:1;min-width:180px;box-sizing:border-box;padding:var(--spacing-2-25) var(--spacing-2-75);min-height:var(--tap-target);border-radius:9px;border:1px solid color-mix(in srgb,currentColor 22%,transparent);background:transparent;color:inherit;font:inherit;font-size:var(--font-size-base)}
.wys__alt[hidden]{display:none}
.wys__bubble button[hidden]{display:none}
.wys--bare .wys__box{border:0;border-radius:0;max-height:none;min-height:var(--wys-min-height,300px);padding:var(--spacing-6) var(--spacing-7);line-height:1.75;font-size:var(--font-size-lg)}
.wys__box table{border-collapse:collapse;width:100%;margin:var(--spacing-3) 0}
.wys__box th,.wys__box td{border:1px solid color-mix(in srgb,currentColor 22%,transparent);padding:var(--spacing-2) var(--spacing-2-5);text-align:left;vertical-align:top}
.wys__box th{background:color-mix(in srgb,currentColor 6%,transparent)}
.wys__box ul[data-type="taskList"]{list-style:none;padding-left:var(--spacing-0-5)}
.wys__box ul[data-type="taskList"] li{display:flex;gap:var(--spacing-2);align-items:flex-start}
.wys__box ul[data-type="taskList"] li>label{flex:none;margin-top:var(--spacing-0-75)}
.wys__box ul[data-type="taskList"] li>div{flex:1;min-width:0}
.wys__alt button{min-height:var(--tap-target);min-width:var(--tap-target);border:0;border-radius:9px;background:none;color:inherit;font:inherit;cursor:pointer;opacity:.75}`;
  document.head.appendChild(style);
}

interface MemberItem { id: string; name: string; avatar_url: string; level: number }

let menuSeq = 0;

export interface WysiwygOptions {
  /** Extra TipTap extensions injected by a skin (LessonEditor's
   *  table/task/text-align). Their presence also stops sanitizeDoc
   *  downgrading those nodes. Core never imports them, so they stay
   *  out of the member bundle (ED-34). */
  extensions?: AnyExtension[];
  /** Skin hook for a pasted internal community URL (lesson resource
   *  chip). Return true when handled; core preventDefaults first. */
  pasteInternalUrl?: (url: string, editor: Editor) => boolean;
}

export function initWysiwyg(root: HTMLElement, opts: WysiwygOptions = {}): Wysiwyg {
  if ((root as unknown as { _wys?: Wysiwyg })._wys) return (root as unknown as { _wys: Wysiwyg })._wys;
  injectStyles();
  const initial = (root.textContent ?? "").trim();
  const name = root.dataset.name ?? "";
  // ED-35: explicit profile config (member/admin/lesson).
  const profile = editorProfile(root.dataset.profile);
  const richProfile = profile.name !== "member";
  const postSurface = root.dataset.surface === "composer" || root.dataset.surface === "post";
  const keepLessonNodes = !!opts.extensions?.length;
  // R1 data-pt prefill wins over plain text.
  const initialPt = parsePortableText(root.dataset.pt);
  // Lazy-loader placeholder attrs: inner textbox owns them now.
  root.removeAttribute("tabindex"); root.removeAttribute("role");
  root.removeAttribute("aria-multiline"); root.removeAttribute("aria-label");
  const placeholder = root.dataset.placeholder ??
    "Write something… type / to add media, video, link";
  root.textContent = "";
  root.classList.add("wys");
  if (root.dataset.titleFirst !== undefined) root.classList.add("wys--title-first");
  // Bare: the skin provides the frame (Manage lesson editor card).
  if (root.dataset.bare !== undefined) root.classList.add("wys--bare");
  // Floating UI elements must live inside the modal dialog when there
  // is one: a top-layer <dialog> covers anything appended to <body>.
  const container: HTMLElement = root.closest("dialog") ?? root;
  const mount = document.createElement("div");
  mount.className = "wys__mount";
  const file = document.createElement("input");
  file.type = "file";
  file.accept = uploadAccept(richProfile ? ["image", "video", "audio", "file"] : ["image", "audio", "file"], richProfile);
  file.multiple = true; // ED-23 multi-file
  file.hidden = true;
  const hidden = document.createElement("input");
  hidden.type = "hidden";
  if (name) hidden.name = name;
  const hiddenPt = document.createElement("input");
  hiddenPt.type = "hidden";
  if (name) hiddenPt.name = `${name}_pt`;
  // Slash "/" is the insert door; bar carries only the hint.
  const bar = document.createElement("div");
  bar.className = "wys__bar";
  const hint = document.createElement("p");
  hint.className = "wys__hint";
  hint.textContent = "/ media · @ mention";
  if (root.dataset.hint !== undefined) bar.appendChild(hint);
  else hint.remove();
  const live = document.createElement("span");
  live.className = "wys__sr";
  live.setAttribute("aria-live", "polite");
  // ED-23/24/35/38: status, char count, downgrade warning, alt panel.
  const meta = document.createElement("div");
  meta.className = "wys__meta";
  const status = document.createElement("span");
  status.className = "wys__status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const count = document.createElement("span");
  count.className = "wys__count";
  count.hidden = true;
  meta.appendChild(status); meta.appendChild(count);
  const warning = document.createElement("p");
  warning.className = "wys__warning";
  warning.hidden = true;
  const altPanel = document.createElement("div");
  altPanel.className = "wys__alt";
  altPanel.hidden = true;
  const altLabel = document.createElement("label");
  altLabel.textContent = "Image description (alt text)";
  const altInput = document.createElement("input");
  altInput.maxLength = 300;
  altInput.placeholder = "Describe the image for screen readers";
  altLabel.htmlFor = altInput.id = `wys-alt-${Math.random().toString(36).slice(2, 8)}`;
  const altRemove = document.createElement("button");
  altRemove.type = "button";
  altRemove.textContent = "Remove image";
  altPanel.appendChild(altLabel); altPanel.appendChild(altInput);
  altPanel.appendChild(altRemove);
  root.appendChild(mount); root.appendChild(bar); root.appendChild(meta);
  root.appendChild(warning); root.appendChild(altPanel);
  root.appendChild(file);
  root.appendChild(hidden); root.appendChild(hiddenPt); root.appendChild(live);
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  const showStatus = (text: string, retry?: () => void) => {
    if (statusTimer) clearTimeout(statusTimer);
    status.textContent = text;
    if (retry) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Retry";
      btn.addEventListener("click", retry);
      status.appendChild(btn);
    }
  };

  const SLASH_USED_KEY = "wys-slash-used";
  const slashUsed = () => {
    try { return localStorage.getItem(SLASH_USED_KEY) === "1"; } catch { return false; }
  };
  const markSlashUsed = () => {
    try { localStorage.setItem(SLASH_USED_KEY, "1"); } catch { /* ignore */ }
    updateHint();
  };
  // Alt/remove controls exist only for a selected (attached) image.
  // .wys__alt is display:flex, so the [hidden] guard above is what
  // actually hides it when no image is selected.
  function refreshAltPanel() {
    const isImage = editor.isActive("image");
    altPanel.hidden = !isImage;
    if (isImage && document.activeElement !== altInput)
      altInput.value = String(editor.getAttributes("image").alt ?? "");
  }
  function updateHint() {
    if (!hint.isConnected) return;
    hint.hidden = slashUsed() || !editor.isEmpty;
  }

  // ED-37: draft per account/surface/content id + expiry. Legacy
  // pre-account drafts are pruned, never restored (could be another
  // account's). No data-name (admin React) or data-no-draft = no draft.
  let draftKey: string | null = null;
  if (name && root.dataset.noDraft === undefined) {
    try { pruneDrafts(localStorage); } catch { /* ignore */ }
    const accountId = root.dataset.accountId
      ?? root.closest<HTMLElement>("[data-editor-account]")?.dataset.editorAccount
      ?? "anon";
    const identity = draftIdentityFor(root, accountId, location.pathname);
    if (!root.dataset.contentId) {
      const sameName = [...document.querySelectorAll<HTMLElement>("[data-wys]")]
        .filter((el) => el.dataset.name === name && !el.dataset.contentId);
      const idx = Math.max(0, sameName.indexOf(root));
      if (idx > 0) identity.contentId = `${identity.contentId}:${idx}`;
    }
    draftKey = makeDraftKey(identity);
  }
  const readDraft = (): PortableText | null => {
    if (!draftKey || initial || initialPt) return null;
    try { return loadDraft(localStorage, draftKey); } catch { return null; }
  };

  let menuOpen = 0;
  let panelCleanup: (() => void) | null = null;
  const panelOpen = () => panelCleanup !== null;

  const portable = () => tiptapJsonToPortable(editor.getJSON());
  const getText = () => portableToPlain(portable()).trim();
  let suppressDraft = false;
  const sync = (saveDraft: boolean) => {
    const pt = portable();
    const text = portableToPlain(pt).trim();
    hidden.value = text;
    hiddenPt.value = JSON.stringify(pt);
    if (saveDraft && draftKey && !suppressDraft) {
      try {
        if (text) persistDraft(localStorage, draftKey, pt);
        else clearDraft(localStorage, draftKey);
      } catch { /* storage blocked: editing still works */ }
    }
    // ED-38: character count near the profile limit.
    const state = charCountState(portableCharCount(pt), profile, root.dataset.surface);
    count.hidden = !state.near;
    count.textContent = state.near
      ? `${state.count.toLocaleString("en-US")} / ${state.limit.toLocaleString("en-US")}${state.over ? " — too long" : ""}`
      : "";
    count.classList.toggle("wys__count--over", state.over);
    root.dispatchEvent(new CustomEvent("wys:input", { bubbles: true, detail: { text, pt } }));
  };

  // --- floating panel (insert forms / link edit / shortcut help) ---
  const selectionRect = (): DOMRect => {
    const { from, to } = editor.state.selection;
    try {
      const a = editor.view.coordsAtPos(from);
      const b = editor.view.coordsAtPos(to);
      const left = Math.min(a.left, b.left), right = Math.max(a.right, b.right);
      const top = Math.min(a.top, b.top), bottom = Math.max(a.bottom, b.bottom);
      return new DOMRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top));
    } catch {
      return root.getBoundingClientRect();
    }
  };
  // O2: editor panel + slash/mention listbox ride the same top
  // layer as overlay.ts menus (popover="manual": we own dismiss +
  // Escape order) with Floating UI position — a fixed element
  // inside the modal dialog clipped to the dialog box and used
  // dialog-relative coordinates. No Popover API: same element,
  // same position math, appended to the dialog container instead.
  type PopoverEl = HTMLElement & {
    showPopover?: () => void; hidePopover?: () => void;
  };
  const showTopLayer = (el: HTMLElement): boolean => {
    const pop = el as PopoverEl;
    if (typeof pop.showPopover !== "function") return false;
    el.setAttribute("popover", "manual");
    try { pop.showPopover(); return true; }
    catch { el.removeAttribute("popover"); return false; }
  };
  const hideTopLayer = (el: HTMLElement) => {
    try { (el as PopoverEl).hidePopover?.(); } catch { /* already hidden */ }
  };
  const closePanel = (restoreFocus = true, saved?: { from: number; to: number }) => {
    if (!panelCleanup) return;
    const cleanup = panelCleanup;
    panelCleanup = null;
    cleanup();
    if (restoreFocus) {
      if (saved) editor.chain().focus().setTextSelection(saved).run();
      else editor.commands.focus();
    }
  };
  interface PanelSpec {
    title: string;
    build: (panel: HTMLElement, close: (restore?: boolean) => void) => void;
    anchor?: () => DOMRect;
    saved?: { from: number; to: number };
  }
  const openPanel = (spec: PanelSpec) => {
    closePanel(false);
    // Bubble menu must not sit under/over the insert panel.
    const bubbleEl = container.querySelector<HTMLElement>(".wys__bubble");
    if (bubbleEl) bubbleEl.style.visibility = "hidden";
    const saved = spec.saved ?? {
      from: editor.state.selection.from, to: editor.state.selection.to,
    };
    const panel = document.createElement("div");
    panel.className = "wys__panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", spec.title);
    const heading = document.createElement("h3");
    heading.textContent = spec.title;
    panel.appendChild(heading);
    spec.build(panel, (restore = true) => closePanel(restore, saved));
    // Top layer first (body host, viewport coordinates); the dialog
    // container is only the no-Popover fallback host.
    document.body.appendChild(panel);
    if (!showTopLayer(panel)) container.appendChild(panel);
    const anchorRect = spec.anchor ?? selectionRect;
    const virtual: VirtualElement = {
      getBoundingClientRect: anchorRect,
      contextElement: editor.view.dom,
    };
    const update = () => {
      void computePosition(virtual, panel, {
        strategy: "fixed",
        placement: "bottom-start",
        middleware: [
          offset(8), flip({ padding: 8 }), shift({ padding: 8 }),
          size({
            padding: 8,
            apply({ availableHeight, availableWidth, elements }) {
              elements.floating.style.maxHeight = `${menuMaxHeight(availableHeight, Number.POSITIVE_INFINITY)}px`;
              elements.floating.style.maxWidth = `${menuMaxHeight(availableWidth, Number.POSITIVE_INFINITY)}px`;
            },
          }),
        ],
      }).then(({ x, y }) => {
        panel.style.left = `${x}px`;
        panel.style.top = `${y}px`;
      });
    };
    const stopAuto = autoUpdate(virtual, panel, update);
    const onOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      // The bar buttons toggle their own panels; closing here on
      // mousedown would make the following click reopen them.
      if (target.closest(".wys__bar")) return;
      if (!panel.contains(target)) closePanel(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Layered Escape (ED-05): form first, never the dialog.
        e.preventDefault(); e.stopPropagation();
        closePanel(true, saved);
      }
    };
    document.addEventListener("mousedown", onOutside, true);
    panel.addEventListener("keydown", onKey, true);
    panelCleanup = () => {
      stopAuto();
      document.removeEventListener("mousedown", onOutside, true);
      hideTopLayer(panel);
      panel.remove();
    };
    const firstField = panel.querySelector("input");
    if (firstField) { firstField.focus(); firstField.select(); }
    else panel.querySelector("button")?.focus();
  };

  interface FormField { name: string; label: string; placeholder: string; value?: string }
  const openFormPanel = (opts: {
    title: string;
    fields: FormField[];
    submitLabel: string;
    extra?: (actions: HTMLElement, close: (restore?: boolean) => void) => void;
    onSubmit: (values: Record<string, string>) => string | null;
  }) => {
    openPanel({
      title: opts.title,
      build: (panel, close) => {
        const form = document.createElement("form");
        const inputs = new Map<string, HTMLInputElement>();
        for (const f of opts.fields) {
          const input = document.createElement("input");
          input.name = f.name;
          input.placeholder = f.placeholder;
          input.value = f.value ?? "";
          input.setAttribute("aria-label", f.label);
          if (f.name === "url") input.inputMode = "url";
          input.autocomplete = "off";
          inputs.set(f.name, input);
          form.appendChild(input);
        }
        const error = document.createElement("p");
        error.className = "wys__error";
        error.setAttribute("role", "alert");
        error.hidden = true;
        form.appendChild(error);
        const actions = document.createElement("div");
        actions.className = "wys__panel-actions";
        const go = document.createElement("button");
        go.type = "submit";
        go.textContent = opts.submitLabel;
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "wys__ghost";
        cancel.textContent = "Cancel";
        cancel.addEventListener("click", () => close(true));
        actions.appendChild(go);
        actions.appendChild(cancel);
        opts.extra?.(actions, close);
        form.appendChild(actions);
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          const values = Object.fromEntries(
            [...inputs].map(([k, input]) => [k, input.value.trim()]));
          const problem = opts.onSubmit(values);
          if (problem) {
            error.textContent = problem;
            error.hidden = false;
            const first = inputs.get("url") ?? inputs.values().next().value;
            first?.setAttribute("aria-invalid", "true");
            first?.focus();
            return;
          }
          close(false);
        });
        panel.appendChild(form);
      },
    });
  };

  // --- insert actions ---
  const insertImage = (url: string) => {
    editor.chain().focus().setImage({ src: url }).run();
  };
  const insertEmbed = (url: string) => {
    const ref = recognizeEmbed(url);
    if (!ref) return;
    if (ref.provider === "youtube") {
      editor.chain().focus()
        .setYoutubeVideo({ src: `https://www.youtube.com/watch?v=${ref.providerId}` }).run();
    } else {
      editor.chain().focus().insertContent({
        type: "media",
        // src = provider page URL: tiptapJsonToPortable recognizes
        // embeds from attrs.src only (normalizeMediaDoc).
        attrs: { kind: "embed", provider: ref.provider, providerId: ref.providerId,
          src: embedPageUrl(ref as any),
          ...(ref.vertical ? { width: 9, height: 16 } : {}) },
      }).run();
    }
  };
  const uploadedNode = (m: UploadedMedia) => m.kind === "image"
    ? { type: "image", attrs: { src: m.url, alt: "" } }
    : { type: "media",
        attrs: { kind: m.kind, src: m.url, name: m.name, size: m.size, mime: m.mime,
          ...(m.width ? { width: m.width } : {}),
          ...(m.height ? { height: m.height } : {}),
          ...(m.duration ? { duration: m.duration } : {}) } };
  const uploadKinds: UploadKind[] = richProfile
    ? ["image", "video", "audio", "file"] : ["image", "audio", "file"];
  // Optimistic upload preview: a decoration widget, never a doc
  // node — object-URLs cannot enter portable text or a draft.
  // Replaced by the final node on success, removed on failure
  // (status + Retry below), URLs revoked either way.
  const uploadPreviewKey = new PluginKey("wysUploadPreview");
  const uploadPreview = Extension.create({
    name: "uploadPreview",
    addProseMirrorPlugins() {
      return [new Plugin({
        key: uploadPreviewKey,
        state: {
          init: () => ({ set: DecorationSet.empty, id: 0, urls: [] as string[] }),
          apply: (tr, prev) => {
            const meta = tr.getMeta(uploadPreviewKey) as
              | { add?: { id: number; pos: number; el: HTMLElement; urls: string[] }; remove?: number }
              | undefined;
            if (meta?.add) return {
              id: meta.add.id, urls: meta.add.urls,
              set: DecorationSet.create(tr.doc, [
                Decoration.widget(meta.add.pos, meta.add.el, { side: -1 }),
              ]),
            };
            if (meta?.remove !== undefined && meta.remove === prev.id)
              return { set: DecorationSet.empty, id: 0, urls: [] as string[] };
            return { ...prev, set: prev.set.map(tr.mapping, tr.doc) };
          },
        },
        props: {
          decorations: (state) => uploadPreviewKey.getState(state)?.set,
        },
      })];
    },
  });
  let uploadSeq = 0;
  const uploadAndInsert = async (files: File[], pos?: number) => {
    if (!files.length) return;
    for (const f of files) {
      const problem = validateUploadFile(f, { isStaff: richProfile, kinds: uploadKinds });
      if (problem) { showStatus(problem); return; }
    }
    const previewId = ++uploadSeq;
    const previewUrls = files
      .filter((f) => f.type.startsWith("image/"))
      .map((f) => URL.createObjectURL(f));
    if (previewUrls.length) {
      const el = document.createElement("div");
      el.className = "wys__upload-preview";
      el.setAttribute("aria-hidden", "true");
      for (const url of previewUrls) {
        const img = document.createElement("img");
        img.src = url; img.alt = "";
        img.setAttribute("data-uploading", "");
        el.appendChild(img);
      }
      const at = pos ?? editor.state.selection.from;
      editor.view.dispatch(editor.state.tr.setMeta(uploadPreviewKey, {
        add: { id: previewId, pos: at, el, urls: previewUrls },
      }));
    }
    showStatus(files.length > 1 ? `Uploading ${files.length} files…` : "Uploading…");
    const results = await uploadImages(files, {
      isStaff: richProfile, kinds: uploadKinds,
      onFileProgress: (i, frac) => showStatus(
        `Uploading file ${i + 1} of ${files.length} — ${Math.round(frac * 100)}%`),
    });
    const failed: File[] = [];
    let firstError = "";
    const nodes: ReturnType<typeof uploadedNode>[] = [];
    for (const r of results) {
      if (r.media) nodes.push(uploadedNode(r.media));
      else { failed.push(r.file); firstError ||= r.error ?? "Upload failed."; }
    }
    // Preview position mapped through any typing during upload.
    const previewPos = uploadPreviewKey.getState(editor.state)
      ?.set.find()[0]?.from;
    editor.view.dispatch(editor.state.tr.setMeta(uploadPreviewKey,
      { remove: previewId }));
    previewUrls.forEach((u) => URL.revokeObjectURL(u));
    if (nodes.length) {
      const at = previewPos ?? pos;
      if (at !== undefined) editor.chain().insertContentAt(at, nodes).run();
      else editor.chain().focus().insertContent(nodes).run();
    }
    if (failed.length) showStatus(firstError, () => void uploadAndInsert(failed, pos));
    else {
      showStatus(files.length > 1 ? "Files uploaded." : "Uploaded.");
      statusTimer = setTimeout(() => { status.textContent = ""; }, 3000);
    }
    live.textContent = status.textContent;
    sync(true);
  };
  /** URL insert shared by link command and paste: recognized video
   *  embeds win for a bare provider URL; own uploaded media inserts
   *  as media; external image URLs are hotlinks and stay plain links
   *  (never embedded silently, R4). A label keeps it a link. */
  const insertUrl = (url: string, label?: string) => {
    if (!label || label === url) {
      if (recognizeEmbed(url)) { insertEmbed(url); return; }
      if (isOwnImageUrl(url)) { insertImage(url); return; }
      if (isOwnMediaUrl(url)) {
        const kind = kindFromSrc(url) ?? "file";
        editor.chain().focus().insertContent({
          type: "media", attrs: { kind, src: url },
        }).run();
        return;
      }
    }
    const { from, to } = editor.state.selection;
    const selected = editor.state.doc.textBetween(from, to, " ");
    if (selected && (!label || label === selected)) {
      editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
      return;
    }
    editor.chain().focus().insertContent([
      { type: "text", text: label || url, marks: [{ type: "link", attrs: { href: url } }] },
      { type: "text", text: " " },
    ]).run();
  };

  const openLinkPanel = (editRange?: { from: number; to: number }) => {
    const { from, to } = editor.state.selection;
    const linkRange = editRange ??
      (editor.isActive("link")
        ? getMarkRange(editor.state.doc.resolve(from), editor.schema.marks.link)
        : undefined);
    const href = linkRange
      ? String(editor.state.doc.nodeAt(linkRange.from)?.marks
          .find((m: { type: { name: string } }) => m.type.name === "link")?.attrs.href ?? "")
      : "";
    const label = linkRange
      ? editor.state.doc.textBetween(linkRange.from, linkRange.to, " ")
      : editor.state.doc.textBetween(from, to, " ");
    openFormPanel({
      title: linkRange ? "Edit link" : "Add link",
      fields: [
        { name: "url", label: "Link URL", placeholder: "Paste link", value: href },
        { name: "label", label: "Link text", placeholder: "Link text (optional)", value: label },
      ],
      submitLabel: linkRange ? "Save" : "Insert",
      extra: linkRange ? (actions, close) => {
        const open = document.createElement("a");
        open.href = href;
        open.target = "_blank";
        open.rel = "noopener noreferrer nofollow";
        open.className = "wys__ghost";
        open.textContent = "Open";
        const unlink = document.createElement("button");
        unlink.type = "button";
        unlink.className = "wys__ghost";
        unlink.textContent = "Remove link";
        unlink.addEventListener("click", () => {
          editor.chain().focus()
            .setTextSelection(linkRange).unsetLink().run();
          close(false);
        });
        actions.appendChild(open);
        actions.appendChild(unlink);
      } : undefined,
      onSubmit: ({ url, label: text }) => {
        const check = validateInsertUrl("link", url);
        if (!check.ok) return check.error;
        if (linkRange) {
          editor.chain().focus().deleteRange(linkRange)
            .insertContentAt(linkRange.from, {
              type: "text", text: text || check.url,
              marks: [{ type: "link", attrs: { href: check.url } }],
            }).run();
        } else insertUrl(check.url, text || undefined);
        return null;
      },
    });
  };

  const openVideoPanel = () => openFormPanel({
    title: "Embed video",
    fields: [{ name: "url", label: "Video link or embed code", placeholder: `Paste ${providerLabels("editor")} link or embed code` }],
    submitLabel: "Embed",
    onSubmit: ({ url }) => {
      const check = validateInsertUrl("video", url);
      if (!check.ok) return check.error;
      insertEmbed(check.url);
      return null;
    },
  });

  const insertTrigger = (char: "/" | "@") => {
    // Collapse to the selection end first: "+" must never delete
    // selected text by replacing it with the trigger character.
    editor.chain().focus()
      .setTextSelection(editor.state.selection.to).run();
    const { selection } = editor.state;
    const $from = selection.$from;
    const before = $from.parentOffset > 0
      ? editor.state.doc.textBetween(selection.from - 1, selection.from) : "";
    const prefix = $from.parentOffset > 0 && before !== " " && before !== "\n" ? " " : "";
    editor.chain().focus().insertContent({ type: "text", text: `${prefix}${char}` }).run();
  };

  const runCommand = (id: SlashCommandId) => {
    markSlashUsed();
    if (id === "media") file.click();
    else if (id === "video") openVideoPanel();
    else if (id === "link") openLinkPanel();
    else if (id === "mention") insertTrigger("@");
    else if (id === "bold") editor.chain().focus().toggleBold().run();
    else if (id === "italic") editor.chain().focus().toggleItalic().run();
    else if (id === "code") editor.chain().focus().toggleCode().run();
    else if (id === "bullet") editor.chain().focus().toggleBulletList().run();
    else if (id === "numbered") editor.chain().focus().toggleOrderedList().run();
    else if (id === "quote") editor.chain().focus().toggleBlockquote().run();
    else if (id === "heading2") editor.chain().focus().toggleHeading({ level: 2 }).run();
    else if (id === "heading3") editor.chain().focus().toggleHeading({ level: 3 }).run();
    else if (id === "codeBlock") editor.chain().focus().toggleCodeBlock().run();
    else if (id === "divider") editor.chain().focus().setHorizontalRule().run();
    // Lesson-only nodes exist only when the skin injected them.
    else if (id === "task" && editor.schema.nodes.taskList)
      (editor.chain().focus() as any).toggleTaskList().run();
    else if (id === "table" && editor.schema.nodes.table)
      (editor.chain().focus() as any)
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
  };

  // --- ARIA listbox renderer shared by slash + mention menus ---
  interface MenuItem {
    key: string; label: string; hint: string;
    icon?: string; avatarUrl?: string; group?: string;
  }
  const listboxRenderer = <T,>(opts: {
    label: string;
    emptyText: string;
    loadingText?: string;
    toItem: (item: T) => MenuItem;
  }) => () => {
    let el: HTMLElement | null = null;
    let items: T[] = [];
    let active = 0;
    let commandFn: ((item: T) => void) | null = null;
    let unmount: (() => void) | null = null;
    const menuId = `wys-menu-${++menuSeq}`;
    const optionId = (i: number) => `${menuId}-opt-${i}`;
    const setAria = () => {
      const dom = editor.view.dom;
      dom.setAttribute("aria-expanded", "true");
      dom.setAttribute("aria-controls", menuId);
      if (items.length) dom.setAttribute("aria-activedescendant", optionId(active));
      else dom.removeAttribute("aria-activedescendant");
    };
    const paint = (loading: boolean) => {
      if (!el) return;
      el.replaceChildren();
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "wys__empty";
        empty.textContent = loading && opts.loadingText
          ? opts.loadingText : `${opts.emptyText} — Esc to close`;
        el.appendChild(empty);
        setAria();
        return;
      }
      active = Math.min(active, items.length - 1);
      let lastGroup: string | undefined;
      items.forEach((item, i) => {
        const view = opts.toItem(item);
        if (view.group && view.group !== lastGroup) {
          lastGroup = view.group;
          const head = document.createElement("div");
          head.className = "wys__group";
          head.setAttribute("aria-hidden", "true");
          head.textContent = view.group;
          el!.appendChild(head);
        }
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = optionId(i);
        btn.className = `wys__opt${i === active ? " is-active" : ""}`;
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", i === active ? "true" : "false");
        btn.tabIndex = -1;
        if (view.avatarUrl) {
          const img = document.createElement("img");
          img.className = "wys__avatar";
          img.src = view.avatarUrl;
          img.alt = "";
          img.loading = "lazy";
          btn.appendChild(img);
        } else if (view.icon !== undefined) {
          const icon = document.createElement("span");
          icon.className = "wys__icon";
          icon.setAttribute("aria-hidden", "true");
          icon.textContent = view.icon;
          btn.appendChild(icon);
        }
        const meta = document.createElement("span");
        meta.className = "wys__meta";
        const b = document.createElement("b");
        b.textContent = view.label;
        const small = document.createElement("small");
        small.textContent = view.hint;
        meta.appendChild(b); meta.appendChild(small);
        btn.appendChild(meta);
        btn.addEventListener("mousedown", (e) => {
          e.preventDefault();
          commandFn?.(item);
        });
        btn.addEventListener("mouseenter", () => {
          if (active !== i) { active = i; paint(false); }
        });
        el!.appendChild(btn);
      });
      el.querySelector(`#${CSS.escape(optionId(active))}`)
        ?.scrollIntoView({ block: "nearest" });
      setAria();
    };
    const move = (delta: number) => {
      if (!items.length) return;
      active = (active + delta + items.length) % items.length;
      paint(false);
    };
    return {
      onStart: (props: SuggestionProps<T, T>) => {
        items = props.items;
        active = 0;
        commandFn = props.command;
        el = document.createElement("div");
        el.className = "wys__menu";
        el.id = menuId;
        el.setAttribute("role", "listbox");
        el.setAttribute("aria-label", opts.label);
        paint(props.loading);
        unmount = props.mount(el);
        showTopLayer(el);
        menuOpen++;
      },
      onUpdate: (props: SuggestionProps<T, T>) => {
        items = props.items;
        commandFn = props.command;
        if (active >= items.length) active = 0;
        paint(props.loading);
      },
      onKeyDown: ({ event }: { event: KeyboardEvent }) => {
        if (event.key === "ArrowDown") { event.preventDefault(); move(1); return true; }
        if (event.key === "ArrowUp") { event.preventDefault(); move(-1); return true; }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          if (items[active]) commandFn?.(items[active]);
          return true;
        }
        if (event.key === "Escape") {
          // Menu first, never the surrounding dialog (ED-05).
          event.preventDefault(); event.stopPropagation();
          return true;
        }
        return false;
      },
      onExit: () => {
        if (el) hideTopLayer(el);
        unmount?.();
        unmount = null;
        el = null;
        menuOpen = Math.max(0, menuOpen - 1);
        const dom = editor.view.dom;
        dom.setAttribute("aria-expanded", "false");
        dom.removeAttribute("aria-controls");
        dom.removeAttribute("aria-activedescendant");
      },
    };
  };

  // Flip above the cursor when the menu would overflow the viewport
  // bottom, then cap height to the space on the chosen side.
  const floatingMiddleware = [
    flip({ padding: 8 }),
    shift({ padding: 8 }),
    size({
      padding: 8,
      apply({ availableHeight, elements }) {
        elements.floating.style.maxHeight = `${menuMaxHeight(availableHeight)}px`;
      },
    }),
  ];
  const notInCode = ({ state }: { state: EditorState }): boolean =>
    state.selection.$from.parent.type.name !== "codeBlock";

  const suggestions = Extension.create({
    name: "wysSuggestions",
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashCommand, SlashCommand>({
          editor: this.editor,
          pluginKey: new PluginKey("wysSlash"),
          char: "/",
          allowedPrefixes: [" "],
          container,
          placement: "bottom-start",
          offset: { mainAxis: 6 },
          // Our middleware already carries flip({padding:8}); the
          // plugin default would prepend a second, unpadded flip.
          flip: false,
          floatingUi: { strategy: "fixed", middleware: floatingMiddleware },
          allow: notInCode,
          // onStart fires with empty items while items() resolves
          // async, so the first position was computed for an empty
          // menu below the cursor; the full list then painted
          // clipped at the viewport bottom before autoUpdate
          // repositioned/flipped it. Seeding the full list makes
          // the first (still hidden) positioning see the real
          // height, so flip decides correctly on first open.
          initialItems: filterSlashCommands("", profile.name, root.dataset.surface),
          items: ({ query }) => filterSlashCommands(query, profile.name, root.dataset.surface),
          command: ({ editor: ed, range, props }) => {
            ed.chain().focus().deleteRange(range).run();
            runCommand(props.id);
          },
          render: listboxRenderer<SlashCommand>({
            label: "Insert",
            emptyText: "No results",
            toItem: (c) => ({
              key: c.id, label: c.label, hint: c.hint, icon: c.icon, group: c.group,
            }),
          }),
        }),
        ...(profile.name === "lesson" ? [] : [Suggestion<MemberItem, MemberItem>({
          editor: this.editor,
          pluginKey: new PluginKey("wysMention"),
          char: "@",
          allowedPrefixes: [" "],
          container,
          placement: "bottom-start",
          offset: { mainAxis: 6 },
          flip: false,
          floatingUi: { strategy: "fixed", middleware: floatingMiddleware },
          debounce: 200,
          allow: notInCode,
          items: async ({ query, signal }) => {
            const res = await memberJson<{ members?: MemberItem[] }>(
              "/api/community/feed", {
                method: "POST",
                body: JSON.stringify({ action: "member-search", query }),
                signal,
              }).catch(() => null);
            return res?.ok && Array.isArray(res.data?.members)
              ? res.data.members : [];
          },
          command: ({ editor: ed, range, props }) => {
            markSlashUsed();
            ed.chain().focus().deleteRange(range)
              .insertContent([
                { type: "mention", attrs: {
                  id: props.id, label: props.name, kind: "member",
                  href: `${COMMUNITY_PATH}/members#member-${props.id}`,
                } },
                { type: "text", text: " " },
              ]).run();
          },
          render: listboxRenderer<MemberItem>({
            label: "Mention a member",
            emptyText: "No members found",
            loadingText: "Searching members…",
            toItem: (m) => ({
              key: m.id, label: m.name, hint: `Level ${m.level}`,
              avatarUrl: m.avatar_url || undefined,
              icon: m.avatar_url ? undefined
                : m.name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase(),
            }),
          }),
        })]),
      ];
    },
  });

  // --- bubble menu (ED-09): selection formatting + link edit ---
  const bubble = document.createElement("div");
  bubble.className = "wys__bubble";
  bubble.setAttribute("role", "toolbar");
  bubble.setAttribute("aria-label", "Format text");
  const bubbleBtn = (label: string, title: string, action: () => void) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.addEventListener("mousedown", (e) => { e.preventDefault(); action(); });
    bubble.appendChild(btn);
    return btn;
  };
  const boldBtn = bubbleBtn("B", "Bold", () => editor.chain().focus().toggleBold().run());
  boldBtn.style.fontWeight = "750";
  const italicBtn = bubbleBtn("I", "Italic", () => editor.chain().focus().toggleItalic().run());
  italicBtn.style.fontStyle = "italic";
  const codeBtn = bubbleBtn("</>", "Code", () => editor.chain().focus().toggleCode().run());
  const underlineBtn = bubbleBtn("U", "Underline", () => editor.chain().focus().toggleUnderline().run());
  underlineBtn.style.textDecoration = "underline";
  underlineBtn.hidden = !richProfile;
  const highlightBtn = bubbleBtn("Highlight", "Highlight", () => editor.chain().focus().toggleHighlight().run());
  highlightBtn.hidden = !richProfile;
  const linkBtn = bubbleBtn("Link", "Add or edit link", () => openLinkPanel());
  const unlinkBtn = bubbleBtn("Unlink", "Remove link", () =>
    editor.chain().focus().extendMarkRange("link").unsetLink().run());
  // Bubble rides the same top layer as panels/menus: a fixed
  // element inside the modal dialog used dialog-relative
  // coordinates and overlapped media/alt-panel. BubbleMenu owns
  // visibility; each show re-raises the popover above the dialog.
  const bubbleObserver = new MutationObserver(() => {
    if (bubble.style.visibility === "visible" && !panelOpen()) {
      hideTopLayer(bubble);
      if (!showTopLayer(bubble) && bubble.parentElement !== container)
        container.appendChild(bubble);
    }
  });
  bubbleObserver.observe(bubble, { attributes: true, attributeFilter: ["style"] });
  const refreshBubble = () => {
    boldBtn.classList.toggle("is-active", editor.isActive("bold"));
    italicBtn.classList.toggle("is-active", editor.isActive("italic"));
    codeBtn.classList.toggle("is-active", editor.isActive("code"));
    underlineBtn.classList.toggle("is-active", editor.isActive("underline"));
    highlightBtn.classList.toggle("is-active", editor.isActive("highlight"));
    const inLink = editor.isActive("link");
    linkBtn.classList.toggle("is-active", inLink);
    unlinkBtn.hidden = !inLink;
  };

  const draft = readDraft();
  const editor: Editor = new Editor({
    element: mount,
    extensions: [
      StarterKit.configure({
        // ED-35: switches derived from the explicit profile (member:
        // no heading node D3, inline code D4; admin/lesson add
        // headings, code block, divider, underline/strike).
        ...starterKitSwitches(profile),
        ...(postSurface ? { heading: { levels: [2, 3] as [2, 3] } } : {}),
        link: {
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
          HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
        },
      }),
      Image,
      Youtube.configure({ nocookie: true }),
      MediaNode,
      Mention,
      ResourceMention,
      Placeholder.configure({ placeholder }),
      // Typography (curly quotes etc.) admin/lesson only (ED-10):
      // silently rewriting member text can confuse.
      ...(richProfile ? [Typography, Highlight] : []),
      // Lesson hard limit = server PT maxChars: typing/paste stops
      // at the cap instead of producing a body the server rejects.
      // Other profiles keep the near-limit counter only.
      CharacterCount.configure(profile.name === "lesson"
        ? { limit: profile.maxChars } : {}),
      ...(opts.extensions ?? []),
      uploadPreview,
      BubbleMenu.configure({
        element: bubble,
        appendTo: container,
        updateDelay: 0,
        resizeDelay: 0,
        shouldShow: ({ editor: ed, from, to }) => {
          const node = (ed.state.selection as { node?: { type: { name: string } } }).node;
          const mediaSelected = !!node
            && ["image", "media", "youtube"].includes(node.type.name);
          return ed.isEditable && ed.isFocused && !menuOpen && !panelOpen() &&
            !ed.isActive("codeBlock") && !mediaSelected &&
            (from !== to || ed.isActive("link"));
        },
        options: { strategy: "fixed", placement: "top", offset: 8, flip: true, shift: true },
      }),
      suggestions,
    ],
    content: sanitizeDoc(portableToTiptapJson(
      initialPt ?? draft ?? legacyTextToPortable(initial),
    ), richProfile, keepLessonNodes, richProfile || postSurface) as Content,
    editorProps: {
      attributes: {
        class: "wys__box",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": root.dataset.label ?? placeholder,
        "aria-haspopup": "listbox",
        "aria-expanded": "false",
      },
      handleClick: (_view, pos, event) => {
        // Clicking a link edits it (ED-14) instead of navigating.
        const target = event.target as HTMLElement;
        if (!target.closest("a[href]")) return false;
        const range = getMarkRange(
          editor.state.doc.resolve(pos), editor.schema.marks.link);
        if (!range) return false;
        event.preventDefault();
        editor.chain().focus().setTextSelection(range).run();
        openLinkPanel(range);
        return true;
      },
      handleKeyDown: (_view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
          event.preventDefault();
          openLinkPanel();
          return true;
        }
        if (menuOpen) return false; // suggestion plugin owns these keys
        // Enter-to-send surfaces (comment): plain Enter submits,
        // Shift+Enter is a new line. Lists/quotes keep Enter local.
        if (event.key === "Enter" && !event.shiftKey && root.dataset.enterSend !== undefined
          && !editor.isActive("bulletList") && !editor.isActive("orderedList")
          && !editor.isActive("blockquote")) {
          event.preventDefault();
          root.closest("form")?.requestSubmit();
          return true;
        }
        // Typed URL + space/Enter: YouTube/image become embeds, plain
        // URLs autolink without swallowing trailing punctuation.
        if ((event.key === " " || event.key === "Enter") && !editor.isActive("code")) {
          const { selection } = editor.state;
          if (selection.empty && !editor.isActive("link")) {
            const $from = selection.$from;
            const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
            const m = before.match(/(^|\s)((?:https?:\/\/|www\.)\S+)$/);
            if (m) {
              const { url, trail } = splitUrlPunctuation(m[2]);
              const href = normalizeUrl(url);
              if (href) {
                event.preventDefault();
                editor.chain().focus()
                  .deleteRange({ from: selection.from - m[2].length, to: selection.from })
                  .run();
                if (recognizeEmbed(href)) insertEmbed(href);
                else if (isOwnImageUrl(href)) insertImage(href);
                else editor.chain().focus().insertContent({
                  type: "text", text: url,
                  marks: [{ type: "link", attrs: { href } }],
                }).run();
                editor.chain().focus()
                  .insertContent({ type: "text", text: `${trail}${event.key === " " ? " " : ""}` })
                  .run();
                if (event.key === "Enter") editor.commands.enter();
                return true;
              }
            }
          }
        }
        return false;
      },
      handlePaste: (_view, event) => {
        const pastedFiles = [...(event.clipboardData?.files ?? [])];
        if (pastedFiles.length) {
          event.preventDefault();
          void uploadAndInsert(pastedFiles);
          return true;
        }
        const text = (event.clipboardData?.getData("text/plain") ?? "").trim();
        // Whole iframe embed code pasted into the body becomes
        // the embed itself (parseEmbedInput reads only its src;
        // raw HTML never enters the document). Bad code falls
        // through to normal paste, never silently swallowed.
        if (text.includes("<iframe")) {
          const parsed = parseEmbedInput(text, "editor");
          if (parsed.ok) {
            event.preventDefault();
            insertEmbed(parsed.url);
            return true;
          }
        }
        if (text && !/\s/.test(text)) {
        const internal = parseInternalUrl(text);
        if (internal && opts.pasteInternalUrl) {
          event.preventDefault();
          if (opts.pasteInternalUrl(text, editor)) return true;
        }
        if (internal) {
          // Internal community link: keep the canonical path as the
          // href instead of a raw absolute URL. (Resource chip with
          // the original title needs a title-resolution endpoint;
          // lesson keeps its picker pattern.)
          event.preventDefault();
          const u = new URL(text, location.origin);
          const path = `${u.pathname}${u.search}`;
          const { from, to } = editor.state.selection;
          const selected = editor.state.doc.textBetween(from, to, " ");
          insertUrl(path, selected || path);
          return true;
        }
        const url = normalizeUrl(text);
        if (url && /^(https?:\/\/|www\.)/.test(text)) {
          const { from, to } = editor.state.selection;
          if (from !== to) return false; // link-on-paste over selection
          event.preventDefault();
          insertUrl(url);
          return true;
        }
        }
        // ED-39: Docs/Word/web paste cleanup; external images are
        // never silently hotlinked.
        const html = event.clipboardData?.getData("text/html") ?? "";
        if (html && /<(p|div|ul|ol|li|h[1-6]|blockquote|table|strong|b|em|i|a|img)\b/i.test(html)) {
          const cleaned = cleanPastedHtml(html, profile);
          if (cleaned.html) {
            event.preventDefault();
            editor.chain().focus().insertContent(cleaned.html).run();
            if (cleaned.removedImages)
              showStatus("External media was not copied — upload the file instead.");
            return true;
          }
        }
        return false;
      },
      handleDrop: (view, event) => {
        const droppedFiles = [...(event.dataTransfer?.files ?? [])];
        if (!droppedFiles.length) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        void uploadAndInsert(droppedFiles, pos);
        return true;
      },
    },
    onUpdate: () => { sync(true); updateHint(); refreshBubble(); refreshAltPanel(); },
    onSelectionUpdate: () => { refreshBubble(); refreshAltPanel(); },
  });

  file.addEventListener("change", () => {
    const files = [...(file.files ?? [])];
    file.value = "";
    if (files.length) void uploadAndInsert(files);
  });
  altInput.addEventListener("input", () => {
    editor.chain().updateAttributes("image", { alt: altInput.value }).run();
  });
  altRemove.addEventListener("click", () => {
    editor.chain().focus().deleteSelection().run();
    refreshAltPanel();
  });

  const setText = (text: string) => {
    suppressDraft = true;
    editor.commands.setContent(
      sanitizeDoc(portableToTiptapJson(legacyTextToPortable(text)), richProfile, keepLessonNodes, richProfile || postSurface) as Content,
      { emitUpdate: false },
    );
    suppressDraft = false;
    sync(false);
    updateHint();
    refreshAltPanel();
  };
  sync(false);
  updateHint();
  refreshBubble();
  refreshAltPanel();
  const setPortable = (pt: PortableText | string | null | undefined) => {
    const parsed = typeof pt === "string" ? parsePortableText(pt) : pt;
    suppressDraft = true;
    editor.commands.setContent(
      sanitizeDoc(portableToTiptapJson(parsed ?? []), richProfile, keepLessonNodes, richProfile || postSurface) as Content,
      { emitUpdate: false },
    );
    suppressDraft = false;
    sync(false);
    updateHint();
    refreshAltPanel();
  };
  const api: Wysiwyg = {
    command: (id) => runCommand(id),
    insertFiles: (files) => { if (files.length) void uploadAndInsert(files); },
    editor,
    destroy: () => {
      bubbleObserver.disconnect();
      hideTopLayer(bubble);
      uploadPreviewKey.getState(editor.state)?.urls
        .forEach((u: string) => URL.revokeObjectURL(u));
      closePanel(false);
      editor.destroy();
      delete (root as unknown as { _wys?: Wysiwyg })._wys;
    },
    getText,
    getPortable: portable,
    setPortable,
    setText,
    clear: () => {
      setText("");
      if (draftKey) { try { clearDraft(localStorage, draftKey); } catch { /* ignore */ } }
    },
    focus: () => { editor.chain().focus("end").run(); },
    isEmpty: () => editor.isEmpty,
    insertMention: (member) => {
      if (!member.id || !editor.isEmpty) return false;
      return editor.chain().focus("start").insertContent([
        { type: "mention", attrs: {
          id: member.id, label: member.name, kind: "member",
          href: `${COMMUNITY_PATH}/members#member-${member.id}`,
        } },
        { type: "text", text: " " },
      ]).run();
    },
    el: root,
  };
  (root as unknown as { _wys: Wysiwyg })._wys = api;
  return api;
}

// ED-34: no auto-init on import — editor-loader.ts dynamic-imports
// this chunk on hover/focus/open intent, so community pages that
// never open an editor never download TipTap.
