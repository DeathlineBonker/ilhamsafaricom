// Shared WYSIWYG editor for every send/publish surface (post, comment,
// edit, quest, review, event). TipTap (vanilla @tiptap/core) is the
// editing engine; Portable Text is the stored rich format and the
// legacy plain-text body is a projection of it (see ./portable).
// One pattern everywhere:
// - Type / inside the box -> command popup INSIDE the input (no buttons
//   outside, no prompt()).
// - Paste/type a YouTube, image or link URL -> it renders in place,
//   realtime: what you write is what you see.
// Markup: <div data-wys data-name="body" data-placeholder="...">initial
// legacy plain text</div>. Two hidden inputs stay in sync so existing
// FormData submit handlers keep working unchanged: name="body" holds
// the plain projection, name="body_pt" holds the Portable Text JSON.
// Optional attrs: data-profile="admin"|"lesson" enables headings
// (member surfaces have no heading node at all), data-enter-send makes
// plain Enter submit the form, data-hint shows the hint line,
// data-label sets the aria-label.
import { Editor, Node as EditorNode, mergeAttributes, type Content } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import Youtube from "@tiptap/extension-youtube";
import Placeholder from "@tiptap/extension-placeholder";
import {
  legacyTextToPortable,
  portableToTiptapJson,
  tiptapJsonToPortable,
  portableToPlain,
  type PortableText,
  type TiptapNode,
} from "./portable";
import { ResourceMention } from "./mention";

export interface Wysiwyg {
  command(id: "image" | "youtube" | "link" | "mention"): void;
  getText(): string;
  setText(text: string): void;
  clear(): void;
  focus(): void;
  isEmpty(): boolean;
  el: HTMLElement;
}

type CommandId =
  | "image" | "youtube" | "link" | "mention"
  | "bold" | "italic" | "bullet" | "numbered" | "quote" | "heading";

const COMMANDS: { id: CommandId; label: string; hint: string; profile?: boolean }[] = [
  { id: "image", label: "Image", hint: "attach an image" },
  { id: "youtube", label: "YouTube", hint: "embed a video" },
  { id: "link", label: "Link", hint: "add a link" },
  { id: "mention", label: "Mention", hint: "mention a member" },
  { id: "bold", label: "Bold", hint: "make text bold" },
  { id: "italic", label: "Italic", hint: "make text italic" },
  { id: "bullet", label: "Bullet list", hint: "start a bullet list" },
  { id: "numbered", label: "Numbered list", hint: "start a numbered list" },
  { id: "quote", label: "Quote", hint: "quote text" },
  { id: "heading", label: "Heading", hint: "section heading", profile: true },
];

export function youtubeId(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.replace(/^www\.|^m\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.split("/")[1] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else id = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/?#]+)/)?.[1] ?? null;
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

export type SlashPlacement = "above" | "below";

/**
 * Slash popup placement: above the input by default, but flip below
 * when there is not enough room above (composer near the top of the
 * viewport) and below has more room.
 */
export function slashPlacement(
  spaceAbove: number,
  spaceBelow: number,
  popHeight: number,
  gap = 6,
): SlashPlacement {
  if (popHeight + gap <= spaceAbove) return "above";
  return spaceBelow > spaceAbove ? "below" : "above";
}

/**
 * Popup placement with an optional below preference. The media-insert
 * form (and any popup inside a modal composer) prefers below the
 * editor: above it sits the Title field, and the insert form must
 * never cover the title the member just typed. Below wins when it
 * fits or simply has more room; otherwise fall back to above.
 *
 * neverAbove is the hard version for surfaces where a Title field sits
 * directly above the editor in layout coordinates (composer dialog,
 * edit-post form). There "above" overlaps the Title at every scroll
 * position — scrolling the dialog moves Title and editor together —
 * so the panel stays below and is height-capped / scrolled into view
 * instead of flipping up over the Title when space below shrinks.
 */
export function popPlacement(
  spaceAbove: number,
  spaceBelow: number,
  popHeight: number,
  preferBelow = false,
  gap = 6,
  neverAbove = false,
): SlashPlacement {
  if (neverAbove) return "below";
  if (!preferBelow) return slashPlacement(spaceAbove, spaceBelow, popHeight, gap);
  if (popHeight + gap <= spaceBelow) return "below";
  return spaceBelow >= spaceAbove ? "below" : "above";
}

/**
 * Height cap for the popup on its chosen side. No tall floor: a
 * 120px minimum used to push the panel past the dialog/viewport edge
 * when less room was available, clipping the Insert row. 44px keeps
 * one tap target reachable; the panel scrolls internally beyond it.
 */
export function popMaxHeight(available: number): number {
  return Math.max(44, Math.min(320, available));
}

const isImageUrl = (url: string) =>
  /\.(png|jpe?g|webp|gif)(\?[^\s]*)?$/i.test(url) ||
  /^\/api\/community\/media\/community\/[A-Za-z0-9-]+\.(png|jpg|webp|gif)$/.test(url);

/** Bare domains get https://; only http(s)/mailto survive. */
function normalizeUrl(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`;
  try {
    const u = new URL(withScheme);
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? withScheme : null;
  } catch { return null; }
}

// Member mention chip. Portable Text mention inlines come back from
// portableToTiptapJson as `mention` nodes (resource mentions as
// `resourceMention`, shared with the lesson editor), so both nodes
// must exist in the schema or loading prefilled/draft content throws.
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

/**
 * portableToTiptapJson can emit nodes/marks this editor's schema does
 * not carry (heading on member surfaces, codeBlock, divider, table,
 * task lists, code/underline/strike/highlight marks from richer
 * profiles). ProseMirror throws on unknown types, so downgrade them
 * to the closest supported shape instead of crashing the editor:
 * heading/codeBlock/table become paragraphs, task lists become bullet
 * lists, dividers and unsupported marks are dropped.
 */
function sanitizeDoc(node: TiptapNode, richProfile: boolean): TiptapNode | null {
  const textOf = (n: TiptapNode): string =>
    n.type === "text" ? n.text ?? "" : (n.content ?? []).map(textOf).join("");
  const para = (text: string): TiptapNode => ({
    type: "paragraph",
    ...(text ? { content: [{ type: "text", text }] } : {}),
  });
  const walk = (n: TiptapNode): TiptapNode | null => {
    if (!n || typeof n.type !== "string") return null;
    if (n.type === "horizontalRule") return null;
    if (n.type === "codeBlock") return para(textOf(n));
    if (n.type === "table") {
      const rows = (n.content ?? []).map((row) =>
        (row.content ?? []).map((cell) => textOf(cell)).filter(Boolean).join(" · "));
      return para(rows.filter(Boolean).join("\n"));
    }
    const type =
      n.type === "heading" && !richProfile ? "paragraph"
      : n.type === "taskList" ? "bulletList"
      : n.type === "taskItem" ? "listItem"
      : n.type;
    const known = ["doc", "paragraph", "heading", "blockquote", "bulletList",
      "orderedList", "listItem", "text", "hardBreak", "image", "youtube",
      "mention", "resourceMention"];
    if (!known.includes(type)) {
      const text = textOf(n);
      return text ? para(text) : null;
    }
    const out: TiptapNode = { type };
    if (n.attrs) out.attrs = n.attrs;
    if (n.type === "text") {
      out.text = n.text ?? "";
      const marks = (n.marks ?? []).filter((m) =>
        ["bold", "italic", "link"].includes(m.type));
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

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const style = document.createElement("style");
  style.textContent = `
.wys{position:relative}
.wys__box{padding:12px 14px;border-radius:12px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);font:inherit;font-size:16px;line-height:1.55;min-height:48px;outline:none;overflow-wrap:anywhere;max-height:var(--wys-max-height,min(50dvh,420px));overflow-y:auto;overscroll-behavior:contain}
.wys__box:focus{border-color:color-mix(in srgb,currentColor 45%,transparent)}
.wys__box p{margin:0 0 .55em}.wys__box p:last-child{margin-bottom:0}
.wys__box p.is-editor-empty:first-child::before{content:attr(data-placeholder);opacity:.5;pointer-events:none;float:left;height:0}
.wys--title-first .wys__box>:first-child{font-size:19px;font-weight:700}
.wys__box h2{font-size:21px;line-height:1.3;margin:.7em 0 .35em}
.wys__box h3{font-size:18px;line-height:1.35;margin:.7em 0 .35em}
.wys__box ul,.wys__box ol{margin:0 0 .55em;padding-left:1.45em}
.wys__box li p{margin:0}
.wys__box blockquote{margin:0 0 .55em;padding-left:14px;border-left:3px solid color-mix(in srgb,currentColor 28%,transparent);opacity:.92}
.wys__box a{text-decoration:underline;text-underline-offset:2px}
.wys__box .wys__chip,.wys__box a.mention-chip{display:inline-block;padding:1px 9px;border-radius:999px;background:color-mix(in srgb,currentColor 10%,transparent);font-weight:650;text-decoration:none;white-space:nowrap}
.wys__box img{display:block;max-width:100%;height:auto;border-radius:10px;margin:8px 0}
.wys__box img.ProseMirror-selectednode{outline:2px solid color-mix(in srgb,currentColor 55%,transparent);outline-offset:2px}
.wys__box div[data-youtube-video]{margin:8px 0;border-radius:10px;overflow:hidden;background:#000;aspect-ratio:16/9}
.wys__box div[data-youtube-video] iframe{display:block;width:100%;height:100%;border:0}
.wys__pop{position:absolute;left:8px;right:8px;bottom:calc(100% + 6px);z-index:30;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:12px;background:var(--color-bg,#fbf9f5);box-shadow:0 12px 32px rgba(20,18,16,.18);padding:6px;max-height:min(320px,60dvh);overflow-y:auto}
.wys__pop[hidden]{display:none}
.wys__pop--below{bottom:auto;top:calc(100% + 6px)}
.wys__pop button{display:flex;gap:10px;align-items:baseline;width:100%;text-align:left;padding:11px 12px;min-height:44px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;cursor:pointer}
.wys__pop button.is-active,.wys__pop button:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
.wys__pop b{font-size:14.5px}.wys__pop small{opacity:.6;font-size:13px}
.wys__pop form{display:flex;flex-wrap:wrap;gap:8px;padding:6px}
.wys__pop input{flex:1 1 140px;min-width:0;padding:11px 12px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 22%,transparent);background:transparent;color:inherit;font:inherit;font-size:16px}
.wys__pop form button{width:auto;background:#3f5244;color:#fbf9f5;font-weight:650;justify-content:center}
.wys__hint{font-size:12.5px;opacity:.55;margin-top:6px}
@media(max-width:640px){.wys__pop{left:0;right:0}}`;
  document.head.appendChild(style);
}

async function uploadImage(file: File): Promise<string | null> {
  const up = new FormData();
  up.append("file", file);
  const res = await fetch("/api/community/upload", {
    method: "POST", headers: { "X-EmDash-Request": "1" }, body: up,
  }).catch(() => null);
  const out = (await res?.json().catch(() => ({}))) as { data?: { url?: string } };
  return res?.ok ? out.data?.url ?? null : null;
}

export function initWysiwyg(root: HTMLElement): Wysiwyg {
  if ((root as unknown as { _wys?: Wysiwyg })._wys) return (root as unknown as { _wys: Wysiwyg })._wys;
  injectStyles();
  const initial = (root.textContent ?? "").trim();
  const name = root.dataset.name ?? "";
  const profile = root.dataset.profile;
  const richProfile = profile === "admin" || profile === "lesson";
  const placeholder = root.dataset.placeholder ?? "Write something — type / for commands";
  root.textContent = "";
  root.classList.add("wys");
  if (root.dataset.titleFirst !== undefined) root.classList.add("wys--title-first");
  const mount = document.createElement("div");
  const pop = document.createElement("div");
  pop.className = "wys__pop";
  pop.hidden = true;
  pop.setAttribute("role", "menu");
  const file = document.createElement("input");
  file.type = "file";
  file.accept = "image/png,image/jpeg,image/webp,image/gif";
  file.hidden = true;
  const hidden = document.createElement("input");
  hidden.type = "hidden";
  if (name) hidden.name = name;
  const hiddenPt = document.createElement("input");
  hiddenPt.type = "hidden";
  if (name) hiddenPt.name = `${name}_pt`;
  root.appendChild(mount); root.appendChild(pop); root.appendChild(file);
  root.appendChild(hidden); root.appendChild(hiddenPt);
  if (root.dataset.hint !== undefined) {
    const hint = document.createElement("p");
    hint.className = "wys__hint";
    hint.textContent = "Type / for commands. Paste an image or YouTube link and it renders in place.";
    root.appendChild(hint);
  }

  // Draft autosave, keyed by field name + page. The occurrence index
  // keeps same-name editors on one page (quest submissions) from
  // restoring each other's drafts. No data-name (admin React field)
  // means no draft: its owner manages the value.
  let draftKey: string | null = null;
  if (name) {
    const sameName = [...document.querySelectorAll<HTMLElement>("[data-wys]")]
      .filter((el) => el.dataset.name === name);
    const idx = Math.max(0, sameName.indexOf(root));
    draftKey = `wys-draft:${location.pathname}:${name}:${idx}`;
  }
  const readDraft = (): unknown => {
    if (!draftKey || initial) return null; // never clobber prefilled content
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) && parsed.length ? parsed : null;
    } catch { return null; }
  };

  // --- popup (slash menu + inline insert forms), inside the input ---
  let popMode: "slash" | "form" | null = null;
  let activeIdx = 0;
  let filtered: typeof COMMANDS = COMMANDS;
  let slashRange: { from: number; to: number } | null = null;
  // The open panel's below-preference, remembered so scroll/resize
  // re-placement tracks the dialog scroll with the same placement
  // intent instead of re-deciding from scratch — re-deciding on
  // scroll is what flipped the media panel up over the Title when
  // focusing its input scrolled the dialog and shrank space below.
  let popPreferBelow = false;
  const closePop = () => {
    pop.hidden = true; pop.replaceChildren();
    pop.classList.remove("wys__pop--below"); pop.style.maxHeight = "";
    popPreferBelow = false;
    popMode = null;
    lastSlashQuery = null;
  };
  // A Title input directly before the editor in the same form
  // (composer dialog, edit-post) must never be covered.
  const hasTitleAbove = () => {
    const title = root.closest("form")?.querySelector('input[name="title"]');
    return !!title && !!(title.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING);
  };
  // Flip below the input when the space above cannot hold the popup;
  // cap its height to the chosen side so it never leaves the viewport.
  // No argument = re-place on scroll/resize with the remembered intent.
  const placePop = (preferBelow?: boolean) => {
    if (pop.hidden) return;
    if (preferBelow !== undefined) popPreferBelow = preferBelow;
    pop.style.maxHeight = "";
    const rect = root.getBoundingClientRect();
    // Inside a modal composer the dialog, not the viewport, bounds the
    // popup — and below is required so it never covers the Title.
    const dialog = root.closest("dialog");
    const bounds = dialog?.getBoundingClientRect();
    const boundTop = Math.max(0, bounds?.top ?? 0);
    const boundBottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
    const spaceAbove = rect.top - boundTop;
    const spaceBelow = boundBottom - rect.bottom;
    const side = popPlacement(
      spaceAbove, spaceBelow, pop.offsetHeight,
      popPreferBelow || !!dialog, 6, !!dialog || hasTitleAbove(),
    );
    pop.classList.toggle("wys__pop--below", side === "below");
    const available = (side === "below" ? spaceBelow : spaceAbove) - 12;
    pop.style.maxHeight = `${popMaxHeight(available)}px`;
  };
  // On open inside a dialog, scroll the dialog just enough that the
  // whole below-editor panel (Insert row included) is inside it,
  // instead of flipping the panel above the editor over the Title.
  // Open-only: scroll tracking afterwards must not fight the member
  // scrolling back up.
  const revealPopInDialog = () => {
    const dialog = root.closest("dialog");
    if (!dialog) return;
    pop.style.maxHeight = "";
    const desiredBottom = root.getBoundingClientRect().bottom + 6 + pop.offsetHeight;
    const excess = desiredBottom - dialog.getBoundingClientRect().bottom + 12;
    if (excess > 0) dialog.scrollTop += excess;
  };
  const showForm = (form: HTMLFormElement) => {
    pop.replaceChildren(form);
    pop.hidden = false;
    popMode = "form";
    // Media insert opens below the editor, never over the Title above
    // it; reveal it by scrolling the dialog, not by flipping above.
    revealPopInDialog();
    placePop(true);
    form.querySelector("input")?.focus();
  };
  const askInline = (label: string, hint: string, done: (v: string) => void) => {
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.placeholder = hint; input.setAttribute("aria-label", label);
    const go = document.createElement("button");
    go.type = "submit"; go.textContent = "Insert";
    form.appendChild(input); form.appendChild(go);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = input.value.trim();
      closePop();
      if (v) done(v);
      editor.commands.focus();
    });
    showForm(form);
  };

  // --- editor ---
  let suppressDraft = false;
  const portable = () => tiptapJsonToPortable(editor.getJSON());
  const getText = () => portableToPlain(portable()).trim();
  const sync = (saveDraft: boolean) => {
    const pt = portable();
    const text = portableToPlain(pt).trim();
    hidden.value = text;
    hiddenPt.value = JSON.stringify(pt);
    if (saveDraft && draftKey && !suppressDraft) {
      try {
        if (text) localStorage.setItem(draftKey, hiddenPt.value);
        else localStorage.removeItem(draftKey);
      } catch { /* storage blocked: editing still works */ }
    }
    root.dispatchEvent(new CustomEvent("wys:input", { bubbles: true, detail: { text, pt } }));
  };

  const insertText = (text: string) => {
    editor.chain().focus().insertContent({ type: "text", text }).run();
  };
  const insertImage = (url: string) => {
    editor.chain().focus().setImage({ src: url }).run();
  };
  const insertYoutube = (id: string) => {
    editor.chain().focus()
      .setYoutubeVideo({ src: `https://www.youtube.com/watch?v=${id}` }).run();
  };
  const uploadAndInsert = async (f: File) => {
    const url = await uploadImage(f);
    if (url) insertImage(url);
  };
  /** URL insert shared by link/youtube commands and paste: embeds win. */
  const insertUrl = (raw: string, label?: string) => {
    const url = normalizeUrl(raw);
    if (!url) { if (raw.trim()) insertText(raw.trim()); return; }
    const yt = youtubeId(url);
    if (yt) { insertYoutube(yt); return; }
    if (isImageUrl(url)) { insertImage(url); return; }
    const { from, to } = editor.state.selection;
    const selected = editor.state.doc.textBetween(from, to, " ");
    if (selected && (!label || label === selected)) {
      // Link the selection in place instead of replacing it.
      editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
      return;
    }
    editor.chain().focus().insertContent([
      { type: "text", text: label || url, marks: [{ type: "link", attrs: { href: url } }] },
      { type: "text", text: " " },
    ]).run();
  };
  const askLink = () => {
    const { from, to } = editor.state.selection;
    const selected = editor.state.doc.textBetween(from, to, " ");
    const form = document.createElement("form");
    const urlInput = document.createElement("input");
    urlInput.placeholder = "Paste link";
    urlInput.setAttribute("aria-label", "Link URL");
    urlInput.inputMode = "url";
    const labelInput = document.createElement("input");
    labelInput.placeholder = "Link text (optional)";
    labelInput.setAttribute("aria-label", "Link text");
    labelInput.value = selected;
    const go = document.createElement("button");
    go.type = "submit"; go.textContent = "Insert";
    form.appendChild(urlInput); form.appendChild(labelInput); form.appendChild(go);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const url = urlInput.value.trim();
      const label = labelInput.value.trim();
      closePop();
      if (url) insertUrl(url, label || undefined);
      editor.commands.focus();
    });
    showForm(form);
  };

  const runCommand = (id: CommandId) => {
    if (slashRange) {
      editor.chain().focus().deleteRange(slashRange).run();
      slashRange = null;
    }
    closePop();
    if (id === "image") file.click();
    else if (id === "youtube") askInline("YouTube link", "Paste YouTube link", (v) => {
      const yt = youtubeId(v) ?? youtubeId(normalizeUrl(v) ?? "");
      if (yt) insertYoutube(yt); else insertUrl(v);
    });
    else if (id === "link") askLink();
    else if (id === "mention") askInline("Mention", "Member name", (v) => {
      if (/^https?:\/\//.test(v)) insertUrl(v);
      else insertText(`@${v.replace(/^@/, "").replace(/\s+/g, "")} `);
    });
    else if (id === "bold") editor.chain().focus().toggleBold().run();
    else if (id === "italic") editor.chain().focus().toggleItalic().run();
    else if (id === "bullet") editor.chain().focus().toggleBulletList().run();
    else if (id === "numbered") editor.chain().focus().toggleOrderedList().run();
    else if (id === "quote") editor.chain().focus().toggleBlockquote().run();
    else if (id === "heading") editor.chain().focus().toggleHeading({ level: 2 }).run();
  };

  const slashQuery = (): string | null => {
    const { selection } = editor.state;
    if (!selection.empty) return null;
    const $from = selection.$from;
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
    const m = before.match(/(^|\s)\/([a-z]*)$/i);
    if (!m) { slashRange = null; return null; }
    slashRange = { from: selection.from - m[0].length + m[1].length, to: selection.from };
    return m[2].toLowerCase();
  };
  let lastSlashQuery: string | null = null;
  const renderPop = (query: string) => {
    filtered = COMMANDS.filter((c) =>
      (!c.profile || richProfile) &&
      (c.id.startsWith(query) || c.label.toLowerCase().startsWith(query)));
    if (!filtered.length) { closePop(); return; }
    if (query !== lastSlashQuery) { activeIdx = 0; lastSlashQuery = query; }
    activeIdx = Math.min(activeIdx, filtered.length - 1);
    pop.replaceChildren(...filtered.map((c, i) => {
      const b = document.createElement("button");
      b.type = "button"; b.setAttribute("role", "menuitem");
      b.className = i === activeIdx ? "is-active" : "";
      const cmdName = document.createElement("b"); cmdName.textContent = `/${c.id}`;
      const hint = document.createElement("small"); hint.textContent = c.hint;
      b.appendChild(cmdName); b.appendChild(hint);
      b.addEventListener("mousedown", (e) => { e.preventDefault(); runCommand(c.id); });
      return b;
    }));
    pop.hidden = false;
    popMode = "slash";
    // Slash menu: above by default; dialog/Title surfaces force below
    // inside placePop. Explicit false clears any stale media intent.
    placePop(false);
  };
  const refreshSlash = () => {
    if (popMode === "form") return;
    const q = slashQuery();
    if (q === null) { if (popMode === "slash") closePop(); }
    else renderPop(q);
  };

  const draft = readDraft();
  const editor = new Editor({
    element: mount,
    extensions: [
      StarterKit.configure({
        // Member surfaces: no heading node, and no marks/blocks the
        // Portable Text projection does not carry.
        heading: richProfile ? { levels: [2, 3] } : false,
        strike: false,
        underline: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        link: {
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
          HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
        },
      }),
      Image,
      Youtube.configure({ nocookie: true }),
      Mention,
      ResourceMention,
      Placeholder.configure({ placeholder }),
    ],
    content: sanitizeDoc(portableToTiptapJson(
      (draft as PortableText | null) ?? legacyTextToPortable(initial),
    ), richProfile) as Content,
    editorProps: {
      attributes: {
        class: "wys__box",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": root.dataset.label ?? placeholder,
      },
      handleKeyDown: (_view, event) => {
        if (popMode === "slash" && !pop.hidden) {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            activeIdx = (activeIdx + (event.key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length;
            renderPop(slashQuery() ?? "");
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            runCommand(filtered[activeIdx].id);
            return true;
          }
          if (event.key === "Escape") {
            // Close the popup only — never the dialog around it.
            event.preventDefault(); event.stopPropagation();
            closePop();
            return true;
          }
        }
        // Enter-to-send surfaces (comment): plain Enter submits,
        // Shift+Enter is a new line. Lists/quotes keep Enter local.
        if (event.key === "Enter" && !event.shiftKey && root.dataset.enterSend !== undefined
          && !editor.isActive("bulletList") && !editor.isActive("orderedList")
          && !editor.isActive("blockquote")) {
          event.preventDefault();
          root.closest("form")?.requestSubmit();
          return true;
        }
        // Typed YouTube/image URL + space/Enter becomes a live embed
        // in place (plain links autolink via the link extension).
        if (event.key === " " || event.key === "Enter") {
          const { selection } = editor.state;
          if (selection.empty) {
            const $from = selection.$from;
            const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
            const m = before.match(/(^|\s)(https?:\/\/\S+)$/);
            if (m) {
              const yt = youtubeId(m[2]);
              if (yt || isImageUrl(m[2])) {
                event.preventDefault();
                editor.chain().focus()
                  .deleteRange({ from: selection.from - m[2].length, to: selection.from })
                  .run();
                if (yt) insertYoutube(yt); else insertImage(m[2]);
                return true;
              }
            }
          }
        }
        return false;
      },
      handlePaste: (_view, event) => {
        const imageFile = [...(event.clipboardData?.files ?? [])]
          .find((f) => f.type.startsWith("image/"));
        if (imageFile) {
          event.preventDefault();
          void uploadAndInsert(imageFile);
          return true;
        }
        const text = (event.clipboardData?.getData("text/plain") ?? "").trim();
        const yt = youtubeId(text);
        if (yt) { event.preventDefault(); insertYoutube(yt); return true; }
        if (isImageUrl(text)) { event.preventDefault(); insertImage(text); return true; }
        return false; // rich paste / link-on-paste handle the rest
      },
      handleDrop: (_view, event) => {
        const imageFile = [...(event.dataTransfer?.files ?? [])]
          .find((f) => f.type.startsWith("image/"));
        if (!imageFile) return false;
        event.preventDefault();
        void uploadAndInsert(imageFile);
        return true;
      },
    },
    onUpdate: () => { sync(true); refreshSlash(); },
    onSelectionUpdate: () => refreshSlash(),
    onBlur: () => setTimeout(() => {
      if (!root.contains(document.activeElement)) closePop();
    }, 120),
  });

  file.addEventListener("change", () => {
    const f = file.files?.[0];
    file.value = "";
    if (f) void uploadAndInsert(f);
  });
  // Escape with focus in an inline form input: close the popup only,
  // hand focus back to the editor, and keep the surrounding dialog open.
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && popMode === "form" && !pop.hidden) {
      e.preventDefault(); e.stopPropagation();
      closePop();
      editor.commands.focus();
    }
  }, { capture: true });
  window.addEventListener("resize", () => placePop());
  document.addEventListener("scroll", () => placePop(), { capture: true, passive: true });

  const setText = (text: string) => {
    suppressDraft = true;
    editor.commands.setContent(
      sanitizeDoc(portableToTiptapJson(legacyTextToPortable(text)), richProfile) as Content,
      { emitUpdate: false },
    );
    suppressDraft = false;
    slashRange = null;
    sync(false);
  };
  sync(false);
  const api: Wysiwyg = {
    command: (id) => runCommand(id),
    getText,
    setText,
    clear: () => {
      setText("");
      if (draftKey) { try { localStorage.removeItem(draftKey); } catch { /* ignore */ } }
    },
    focus: () => { editor.chain().focus("end").run(); },
    isEmpty: () => editor.isEmpty,
    el: root,
  };
  (root as unknown as { _wys: Wysiwyg })._wys = api;
  return api;
}

export function wysiwygOf(el: Element | null): Wysiwyg | null {
  return el ? initWysiwyg(el as HTMLElement) : null;
}

// Auto-init every [data-wys], including ones added later (edit comment).
function initAll(scope: Document | HTMLElement = document) {
  scope.querySelectorAll<HTMLElement>("[data-wys]").forEach((el) => initWysiwyg(el));
}
if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => initAll());
  else initAll();
  new MutationObserver((mutations) => {
    for (const m of mutations) m.addedNodes.forEach((n) => {
      if (n instanceof HTMLElement) {
        if (n.matches("[data-wys]")) initWysiwyg(n);
        initAll(n);
      }
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
}
