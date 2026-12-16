// Shared WYSIWYG editor for every send/publish surface (post, comment,
// edit, quest, review, event). One pattern everywhere:
// - Type / inside the box -> command popup INSIDE the input (no buttons
//   outside, no prompt()).
// - Paste/type a YouTube, image or link URL -> it renders in place,
//   realtime: what you write is what you see.
// - Serializes to the existing plain-text body format (URLs on their own
//   line) so server rendering (linkify) shows exactly the same thing.
// Markup: <div data-wys data-name="body" data-placeholder="...">initial
// text</div>. A hidden input with data-name stays in sync, so existing
// FormData submit handlers keep working unchanged.

export interface Wysiwyg {
  command(id: "image" | "youtube" | "link" | "mention"): void;
  getText(): string;
  setText(text: string): void;
  clear(): void;
  focus(): void;
  isEmpty(): boolean;
  el: HTMLElement;
}

const COMMANDS = [
  { id: "image", label: "Image", hint: "attach an image" },
  { id: "youtube", label: "YouTube", hint: "embed a video" },
  { id: "link", label: "Link", hint: "add a link" },
  { id: "mention", label: "Mention", hint: "mention a member or resource" },
] as const;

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

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const style = document.createElement("style");
  style.textContent = `
.wys{position:relative}
.wys__box{padding:12px 14px;border-radius:12px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);font:inherit;font-size:16px;line-height:1.55;min-height:48px;outline:none;overflow-wrap:anywhere;white-space:pre-wrap}
.wys__box:focus{border-color:color-mix(in srgb,currentColor 45%,transparent)}
.wys__box:empty::before,.wys__box.is-empty::before{content:attr(data-placeholder);opacity:.5;pointer-events:none}
.wys--title-first .wys__box>:first-child{font-size:19px;font-weight:700}
.wys__box img.wys__img{display:block;max-width:100%;border-radius:10px;margin:8px 0}
.wys__yt{position:relative;display:block;width:100%;aspect-ratio:16/9;margin:8px 0;border:0;padding:0;border-radius:10px;overflow:hidden;cursor:pointer;background:#000}
.wys__yt img{width:100%;height:100%;object-fit:cover;display:block}
.wys__yt span{position:absolute;inset:0;display:grid;place-items:center;color:#fff;font-size:34px;text-shadow:0 2px 12px rgba(0,0,0,.6)}
.wys__yt iframe{width:100%;height:100%;border:0}
.wys__chip{display:inline-block;padding:1px 9px;border-radius:999px;background:color-mix(in srgb,currentColor 10%,transparent);font-weight:650}
.wys__pop{position:absolute;left:8px;right:8px;bottom:calc(100% + 6px);z-index:30;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:12px;background:var(--color-bg,#fbf9f5);box-shadow:0 12px 32px rgba(20,18,16,.18);padding:6px;max-height:min(320px,60dvh);overflow-y:auto}
.wys__pop[hidden]{display:none}
.wys__pop--below{bottom:auto;top:calc(100% + 6px)}
.wys__pop button{display:flex;gap:10px;align-items:baseline;width:100%;text-align:left;padding:11px 12px;min-height:44px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;cursor:pointer}
.wys__pop button.is-active,.wys__pop button:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
.wys__pop b{font-size:14.5px}.wys__pop small{opacity:.6;font-size:13px}
.wys__pop form{display:flex;gap:8px;padding:6px}
.wys__pop input{flex:1;min-width:0;padding:11px 12px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 22%,transparent);background:transparent;color:inherit;font:inherit;font-size:16px}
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
  const initial = root.textContent ?? "";
  root.textContent = "";
  root.classList.add("wys");
  if (root.dataset.titleFirst !== undefined) root.classList.add("wys--title-first");
  const box = document.createElement("div");
  box.className = "wys__box";
  box.contentEditable = "true";
  box.setAttribute("role", "textbox");
  box.setAttribute("aria-multiline", "true");
  box.setAttribute("aria-label", root.dataset.label ?? root.dataset.placeholder ?? "Write");
  box.dataset.placeholder = root.dataset.placeholder ?? "Write something — type / for commands";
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
  if (root.dataset.name) hidden.name = root.dataset.name;
  root.appendChild(box); root.appendChild(pop); root.appendChild(file); root.appendChild(hidden);
  if (root.dataset.hint !== undefined) {
    const hint = document.createElement("p");
    hint.className = "wys__hint";
    hint.textContent = "Paste an image or YouTube link and it renders in place.";
    root.appendChild(hint);
  }

  // --- DOM <-> plain-text body format ---
  const ytBlock = (url: string, id: string) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "wys__yt"; b.contentEditable = "false";
    b.dataset.url = url; b.setAttribute("aria-label", "Play YouTube video");
    const img = document.createElement("img");
    img.src = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`; img.alt = ""; img.loading = "lazy";
    const play = document.createElement("span"); play.textContent = "▶";
    b.appendChild(img); b.appendChild(play);
    b.addEventListener("click", () => {
      const frame = document.createElement("iframe");
      frame.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1`;
      frame.allow = "autoplay; encrypted-media; picture-in-picture";
      frame.allowFullscreen = true; frame.title = "YouTube video";
      b.replaceChildren(frame);
    });
    return b;
  };
  const imgBlock = (url: string) => {
    const img = document.createElement("img");
    img.className = "wys__img"; img.src = url; img.alt = ""; img.dataset.url = url;
    img.contentEditable = "false";
    return img;
  };
  const lineFor = (text: string): HTMLElement => {
    const div = document.createElement("div");
    const trimmed = text.trim();
    const yt = youtubeId(trimmed);
    if (yt) div.appendChild(ytBlock(trimmed, yt));
    else if (isImageUrl(trimmed)) div.appendChild(imgBlock(trimmed));
    else if (/^https?:\/\/\S+$/.test(trimmed)) {
      const a = document.createElement("a");
      a.href = trimmed; a.textContent = trimmed; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
      div.appendChild(a);
    } else if (/^@[\w.-]+$/.test(trimmed)) {
      const chip = document.createElement("span");
      chip.className = "wys__chip"; chip.textContent = trimmed; chip.contentEditable = "false";
      div.appendChild(chip);
    } else {
      // Inline parity with server linkify on edit prefill: **bold**,
      // *italic*, links, media paths and @mentions render in place
      // instead of showing as raw markers/URLs.
      const token = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|https?:\/\/[^\s<]+|\/api\/community\/media\/community\/[A-Za-z0-9-]+\.(?:png|jpg|webp|gif)|(?<=^|\s)@[\w][\w.-]*)/g;
      let last = 0;
      for (const m of text.matchAll(token)) {
        if (m.index > last) div.appendChild(document.createTextNode(text.slice(last, m.index)));
        const t = m[0];
        if (t.startsWith("**")) {
          const b = document.createElement("strong"); b.textContent = t.slice(2, -2); div.appendChild(b);
        } else if (t.startsWith("*")) {
          const i = document.createElement("em"); i.textContent = t.slice(1, -1); div.appendChild(i);
        } else if (t.startsWith("@")) {
          const chip = document.createElement("span");
          chip.className = "wys__chip"; chip.textContent = t; chip.contentEditable = "false";
          div.appendChild(chip);
        } else if (t.startsWith("/api/")) {
          div.appendChild(imgBlock(t));
        } else {
          const trail = t.match(/[.,;:!?)]+$/)?.[0] ?? "";
          const url = trail ? t.slice(0, -trail.length) : t;
          const yt = youtubeId(url);
          if (yt) div.appendChild(ytBlock(url, yt));
          else if (isImageUrl(url)) div.appendChild(imgBlock(url));
          else {
            const a = document.createElement("a");
            a.href = url; a.textContent = url; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
            div.appendChild(a);
          }
          if (trail) div.appendChild(document.createTextNode(trail));
        }
        last = m.index + t.length;
      }
      if (last < text.length) div.appendChild(document.createTextNode(text.slice(last)));
      if (!div.childNodes.length) div.textContent = text;
    }
    if (!div.childNodes.length) div.appendChild(document.createElement("br"));
    return div;
  };
  const serializeNode = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    const el = node as HTMLElement;
    if (el.tagName === "BR") return "\n";
    if (el.dataset?.url) return `\n${el.dataset.url}\n`;
    if (el.tagName === "A") {
      const href = (el as HTMLAnchorElement).href;
      const label = (el.textContent ?? "").trim();
      return label && label !== href ? `${label} ${href}` : href;
    }
    // Ctrl+B / Ctrl+I in contentEditable produce strong/em; serialize
    // to the **bold** / *italic* the server renders, don't drop them.
    if (el.tagName === "STRONG" || el.tagName === "B")
      return `**${[...el.childNodes].map(serializeNode).join("")}**`;
    if (el.tagName === "EM" || el.tagName === "I")
      return `*${[...el.childNodes].map(serializeNode).join("")}*`;
    if (el.classList?.contains("wys__chip")) return el.textContent ?? "";
    const inner = [...el.childNodes].map(serializeNode).join("");
    return /^(DIV|P|LI)$/.test(el.tagName) ? `${inner}\n` : inner;
  };
  const getText = () =>
    [...box.childNodes].map(serializeNode).join("").replace(/\n{3,}/g, "\n\n").trim();
  const sync = () => {
    hidden.value = getText();
    box.classList.toggle("is-empty", !hidden.value);
    root.dispatchEvent(new CustomEvent("wys:input", { bubbles: true, detail: { text: hidden.value } }));
  };
  const setText = (text: string) => {
    box.replaceChildren(...(text ? text.split("\n").map(lineFor) : []));
    sync();
  };

  const placeCaretEnd = () => {
    box.focus();
    const sel = getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(box); range.collapse(false);
    sel.removeAllRanges(); sel.addRange(range);
  };
  const insertBlock = (block: HTMLElement) => {
    const div = document.createElement("div");
    div.appendChild(block);
    const sel = getSelection();
    const anchor = sel?.anchorNode;
    const line = anchor && box.contains(anchor)
      ? (anchor.nodeType === Node.TEXT_NODE ? anchor.parentElement : anchor as HTMLElement)?.closest(".wys__box > div")
      : null;
    if (line) line.insertAdjacentElement('afterend', div); else box.appendChild(div);
    const after = document.createElement("div");
    after.appendChild(document.createElement("br"));
    div.insertAdjacentElement('afterend', after);
    const range = document.createRange();
    range.setStart(after, 0); range.collapse(true);
    sel?.removeAllRanges(); sel?.addRange(range);
    box.focus(); sync();
  };
  const insertText = (text: string) => {
    document.execCommand("insertText", false, text);
    sync();
  };

  // --- slash popup, inside the input ---
  let activeIdx = 0;
  let filtered: readonly (typeof COMMANDS)[number][] = COMMANDS;
  const slashQuery = (): string | null => {
    const sel = getSelection();
    if (!sel?.anchorNode || !box.contains(sel.anchorNode)) return null;
    const before = (sel.anchorNode.textContent ?? "").slice(0, sel.anchorOffset);
    const m = before.match(/(^|\s)\/([a-z]*)$/i);
    return m ? m[2].toLowerCase() : null;
  };
  const eraseSlash = () => {
    const sel = getSelection();
    if (!sel?.anchorNode) return;
    const node = sel.anchorNode;
    const before = (node.textContent ?? "").slice(0, sel.anchorOffset);
    const m = before.match(/\/[a-z]*$/i);
    if (!m) return;
    const range = document.createRange();
    range.setStart(node, sel.anchorOffset - m[0].length);
    range.setEnd(node, sel.anchorOffset);
    range.deleteContents();
  };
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
  const askInline = (label: string, placeholder: string, done: (v: string) => void) => {
    pop.replaceChildren();
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.placeholder = placeholder; input.setAttribute("aria-label", label);
    const go = document.createElement("button");
    go.type = "submit"; go.textContent = "Insert";
    form.appendChild(input); form.appendChild(go);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = input.value.trim();
      closePop();
      if (v) done(v);
      box.focus();
    });
    pop.appendChild(form);
    pop.hidden = false;
    // Media insert opens below the editor, never over the Title above
    // it; reveal it by scrolling the dialog, not by flipping above.
    revealPopInDialog();
    placePop(true);
    input.focus();
  };
  const runCommand = (id: string) => {
    eraseSlash(); closePop();
    if (id === "image") file.click();
    else if (id === "youtube") askInline("YouTube link", "Paste YouTube link", (v) => {
      const yt = youtubeId(v);
      if (yt) insertBlock(ytBlock(v, yt)); else insertText(v);
    });
    else if (id === "link") askInline("Link", "Paste link", (v) => {
      const yt = youtubeId(v);
      if (yt) insertBlock(ytBlock(v, yt));
      else if (isImageUrl(v)) insertBlock(imgBlock(v));
      else insertText(v);
    });
    else if (id === "mention") askInline("Mention", "Name or link", (v) => {
      if (/^https?:\/\//.test(v)) insertText(v);
      else insertText(`@${v.replace(/^@/, "").replace(/\s+/g, "")} `);
    });
  };
  const renderPop = (query: string) => {
    filtered = COMMANDS.filter((c) => c.id.startsWith(query) || c.label.toLowerCase().startsWith(query));
    if (!filtered.length) { closePop(); return; }
    activeIdx = Math.min(activeIdx, filtered.length - 1);
    pop.replaceChildren(...filtered.map((c, i) => {
      const b = document.createElement("button");
      b.type = "button"; b.setAttribute("role", "menuitem");
      b.className = i === activeIdx ? "is-active" : "";
      const name = document.createElement("b"); name.textContent = `/${c.id}`;
      const hint = document.createElement("small"); hint.textContent = c.hint;
      b.appendChild(name); b.appendChild(hint);
      b.addEventListener("mousedown", (e) => { e.preventDefault(); runCommand(c.id); });
      return b;
    }));
    pop.hidden = false;
    // Slash menu: above by default; dialog/Title surfaces force below
    // inside placePop. Explicit false clears any stale media intent.
    placePop(false);
  };

  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    file.value = "";
    if (!f) return;
    const url = await uploadImage(f);
    if (url) insertBlock(imgBlock(url));
  });

  box.addEventListener("input", () => {
    sync();
    const q = slashQuery();
    if (q === null) { if (!pop.querySelector("form")) closePop(); }
    else renderPop(q);
  });
  box.addEventListener("keydown", (e) => {
    if (!pop.hidden && pop.querySelector("button")) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        activeIdx = (activeIdx + (e.key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length;
        renderPop(slashQuery() ?? "");
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        runCommand(filtered[activeIdx].id);
        return;
      }
      if (e.key === "Escape") { e.preventDefault(); closePop(); return; }
    }
    // Enter-to-send surfaces (comment): plain Enter submits, Shift+Enter
    // is a new line. Slash popup above wins first.
    if (e.key === "Enter" && !e.shiftKey && root.dataset.enterSend !== undefined) {
      e.preventDefault();
      root.closest("form")?.requestSubmit();
      return;
    }
    // Typed URL + space/Enter becomes a live embed/link in place.
    if (e.key === " " || e.key === "Enter") {
      const sel = getSelection();
      const before = sel?.anchorNode ? (sel.anchorNode.textContent ?? "").slice(0, sel.anchorOffset) : "";
      const m = before.match(/(^|\s)(https?:\/\/\S+)$/);
      if (m) {
        const url = m[2];
        const yt = youtubeId(url);
        if (yt || isImageUrl(url)) {
          e.preventDefault();
          const node = sel!.anchorNode!;
          const range = document.createRange();
          range.setStart(node, sel!.anchorOffset - url.length);
          range.setEnd(node, sel!.anchorOffset);
          range.deleteContents();
          insertBlock(yt ? ytBlock(url, yt) : imgBlock(url));
        }
      }
    }
  });
  box.addEventListener("paste", async (e) => {
    const imageFile = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
    if (imageFile) {
      e.preventDefault();
      const url = await uploadImage(imageFile);
      if (url) insertBlock(imgBlock(url));
      return;
    }
    const text = (e.clipboardData?.getData("text") ?? "").trim();
    const yt = youtubeId(text);
    if (yt) { e.preventDefault(); insertBlock(ytBlock(text, yt)); }
    else if (isImageUrl(text)) { e.preventDefault(); insertBlock(imgBlock(text)); }
    else if (/^https?:\/\/\S+$/.test(text)) {
      e.preventDefault();
      const a = document.createElement("a");
      a.href = text; a.textContent = text; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
      const sel = getSelection();
      if (sel?.rangeCount) {
        const range = sel.getRangeAt(0);
        range.deleteContents(); range.insertNode(a);
        range.setStartAfter(a); range.collapse(true);
        sel.removeAllRanges(); sel.addRange(range);
      }
      insertText(" ");
    }
    // Plain text paste: strip formatting by inserting text only.
    else if (text) { e.preventDefault(); insertText(e.clipboardData?.getData("text") ?? ""); }
  });
  window.addEventListener("resize", () => placePop());
  document.addEventListener("scroll", () => placePop(), { capture: true, passive: true });
  box.addEventListener("blur", () => setTimeout(() => { if (!pop.contains(document.activeElement)) closePop(); }, 120));

  setText(initial.trim());
  const api: Wysiwyg = {
    command: (id) => runCommand(id),
    getText, setText,
    clear: () => setText(""),
    focus: placeCaretEnd,
    isEmpty: () => !getText(),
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
