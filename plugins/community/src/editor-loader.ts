// ED-34/41: lazy editor loader. This module is tiny and TipTap-free;
// the editor core (wysiwyg.ts + TipTap, ~436 kB raw / ~138 kB gzip at
// PR #171) is a dynamic-import chunk that only loads when a member
// actually opens/focuses an editor. Hover/focus on an editor or its
// open-trigger preloads the chunk so the first click feels instant.
// Pages that never open an editor (visitor, Plans, About, Leaderboard)
// never download TipTap at all.
import type { Wysiwyg } from "./wysiwyg";

type EditorModule = typeof import("./wysiwyg");

let modulePromise: Promise<EditorModule> | null = null;

/** Load (once) the editor core chunk. */
export function loadEditor(): Promise<EditorModule> {
  modulePromise ??= import("./wysiwyg").catch((err) => {
    modulePromise = null;
    throw err;
  });
  return modulePromise;
}

/** Warm the chunk without initializing anything (hover/focus intent). */
export function preloadEditor(): void {
  void loadEditor().catch(() => { modulePromise = null; });
}

const pending = new WeakMap<HTMLElement, Promise<Wysiwyg>>();

/** Initialize one [data-wys] element, loading the chunk if needed. */
export function initEditor(el: HTMLElement): Promise<Wysiwyg> {
  const existing = (el as unknown as { _wys?: Wysiwyg })._wys;
  if (existing) return Promise.resolve(existing);
  let promise = pending.get(el);
  if (!promise) {
    promise = loadEditor().then((m) => m.initWysiwyg(el))
      .catch((err) => { pending.delete(el); throw err; });
    pending.set(el, promise);
  }
  return promise;
}

/** Elements whose hover/focus means "editor is about to open". */
const TRIGGER_SELECTOR = [
  "[data-wys]",
  "#composer-open",
  "[data-add-event]",
  "[data-edit-event]",
  "[data-media]",
  "[data-editor-trigger]",
  "[data-reply]",
].join(",");

/**
 * Install lazy auto-init for a page (CommunityLayout). Initial
 * [data-wys] elements are NOT initialized on load; they initialize on
 * first pointer/focus/click intent. Editors added later (edit-comment
 * box) initialize immediately — adding one is already an open action.
 * Returns a teardown function.
 */
let lazyEditorsInstalled = false;
export function installLazyEditors(root: Document = document): () => void {
  const arm = (el: HTMLElement) => {
    if (el.dataset.wysArmed !== undefined) return;
    el.dataset.wysArmed = "";
    // Focusable placeholder so keyboard users can tab to the editor;
    // init replaces it with the real textbox on focus.
    if (!el.classList.contains("wys")) {
      el.tabIndex = 0;
      el.setAttribute("role", "textbox");
      el.setAttribute("aria-multiline", "true");
      if (el.dataset.label) el.setAttribute("aria-label", el.dataset.label);
    }
  };
  root.querySelectorAll<HTMLElement>("[data-wys]").forEach(arm);
  // LT-17: dipanggil ulang tiap astro:page-load untuk arm editor
  // DOM baru; listener/observer dokumen hanya sekali, kalau tidak
  // tiap pindah tab menambah satu set handler.
  if (lazyEditorsInstalled) return () => {};
  lazyEditorsInstalled = true;

  const onIntent = (e: Event) => {
    const target = e.target as HTMLElement | null;
    const trigger = target?.closest?.(TRIGGER_SELECTOR) as HTMLElement | null;
    if (!trigger) return;
    if (trigger.matches("[data-wys]")) {
      const wasPlaceholder = !trigger.classList.contains("wys");
      void initEditor(trigger).then((editor) => {
        if (wasPlaceholder && (e.type === "focusin" || e.type === "click"))
          editor.focus();
      }).catch(() => { /* placeholder stays; next intent retries */ });
    } else {
      preloadEditor();
    }
  };
  // pointerdown/touchstart = press intent, before the click lands:
  // Reply preloads TipTap on first touch, not after the tap.
  const events = ["pointerover", "pointerdown", "focusin", "click", "touchstart"] as const;
  for (const type of events)
    root.addEventListener(type, onIntent, { passive: true });

  // Submit guard: a prefilled editor submitted without ever being
  // focused (quest resubmit, post edit) must initialize first so its
  // hidden body/body_pt inputs exist — otherwise FormData would send
  // an empty body and wipe the content.
  const onSubmit = (e: SubmitEvent) => {
    const form = e.target as HTMLFormElement;
    if (form.dataset.wysSubmitReady !== undefined) return;
    const uninit = [...form.querySelectorAll<HTMLElement>("[data-wys][data-name]")]
      .filter((el) => !el.classList.contains("wys"));
    if (!uninit.length) return;
    e.preventDefault();
    e.stopPropagation();
    void Promise.all(uninit.map((el) => initEditor(el)))
      .then(() => {
        form.dataset.wysSubmitReady = "";
        form.requestSubmit(e.submitter ?? undefined);
        delete form.dataset.wysSubmitReady;
      })
      .catch(() => { /* chunk failed: leave form untouched */ });
  };
  root.addEventListener("submit", onSubmit, true);

  let routerSwapping = false;
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      m.addedNodes.forEach((n) => {
        if (!(n instanceof HTMLElement)) return;
        const editors = n.matches("[data-wys]")
          ? [n]
          : [...n.querySelectorAll<HTMLElement>("[data-wys]")];
        for (const el of editors) {
          arm(el);
          // Editors inside the post modal stay lazy until focus/click
          // intent (reading a post must not init two TipTap instances);
          // elsewhere a dynamically added editor = user just opened it
          // (edit comment/reply): initialize now. LT-17 exception:
          // a router swap adds the whole page at once — that is a
          // page load, not an open action, so arm only and stay lazy
          // (otherwise every tab hop would boot TipTap).
          if (!el.closest("#cm-post-modal") && !routerSwapping)
            void initEditor(el).catch(() => {});
        }
      });
    }
  });
  observer.observe(root.documentElement, { childList: true, subtree: true });
  // Router swap window: before-swap .. page-load (see above).
  root.addEventListener("astro:before-swap", () => { routerSwapping = true; });
  root.addEventListener("astro:page-load", () => { routerSwapping = false; });

  return () => {
    for (const type of events) root.removeEventListener(type, onIntent);
    root.removeEventListener("submit", onSubmit, true);
    observer.disconnect();
  };
}
