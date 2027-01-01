// D3: one Escape owner. Every dismissible layer (menu, share sheet,
// Manage window/confirm, post menu, bell/account details) registers
// here while open instead of adding its own document keydown listener
// with ad-hoc "is something above me?" querySelector guards.
//
// Semantics: only the TOPMOST registered layer sees Escape. Its
// handler returns false to decline (e.g. a native <dialog> opened
// above it should get the native cancel instead); any other return
// claims the key — preventDefault stops the native dialog cancel, so
// exactly one layer closes per press. Dialogs register through
// dialog.ts, menus/tooltip/edit layers through overlay.ts.
//
// Acceptance 2026-12-24: the stack lives on window, not in module
// scope. This module is imported by many separate script bundles
// (layout, PostModal/CommentThread fragments, viewer, Base); module
// scope does not guarantee one instance across bundles, and two
// stacks each closing their top layer is exactly how one Back
// closed a menu AND the post modal under it. One window stack is
// correct whatever the bundler does (same pattern as the Base
// popstate guard).
//
// Registered NON-popup / capture-phase handlers (Kontrak F §3.5 —
// the complete list; anything else handling Escape is a bug):
// - wysiwyg.ts editor panels + suggestion menu: capture phase inside
//   the editor, form/menu first, never the surrounding dialog.
// - SettingsTab/ClassroomTab rename inputs: cancels inline rename.
// (Kontrak G: media/viewer + admin/ResourcePicker migrated onto
// this stack — no longer exceptions.)
export type EscapeHandler = () => boolean | void;

interface EscapeEntry {
  handler: EscapeHandler;
  /** Identity of the owning layer (the dialog element for dialogs).
   *  Lets a history Back close the top layer only when it is not
   *  the modal that owns the history entry. */
  owner?: unknown;
}

interface EscapeStackState {
  stack: EscapeEntry[];
  listeningDocs: WeakSet<Document>;
}

function state(): EscapeStackState {
  const host = (typeof window !== "undefined" ? window : globalThis) as unknown as {
    __cmEscapeStack?: EscapeStackState;
  };
  host.__cmEscapeStack ??= { stack: [], listeningDocs: new WeakSet() };
  return host.__cmEscapeStack;
}

function onKeydown(e: KeyboardEvent): void {
  const { stack } = state();
  if (e.key !== "Escape" || stack.length === 0) return;
  const top = stack[stack.length - 1];
  if (top.handler() === false) return;
  e.preventDefault();
  e.stopPropagation();
}

/** Register a layer; returns the unregister function. Call it when
 *  the layer closes by any other path (click, selection, unmount). */
export function pushEscape(handler: EscapeHandler, owner?: unknown): () => void {
  const s = state();
  const entry: EscapeEntry = { handler, owner };
  s.stack.push(entry);
  // Bind per document identity: a swapped document (ClientRouter
  // shell replacement in tests) must get its own listener, or
  // Escape silently stops reaching the stack.
  if (typeof document !== "undefined" && !s.listeningDocs.has(document)) {
    document.addEventListener("keydown", onKeydown);
    s.listeningDocs.add(document);
  }
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const i = s.stack.indexOf(entry);
    if (i >= 0) s.stack.splice(i, 1);
  };
}

/** Close the topmost layer only when it is not `owner`'s own layer.
 *  Returns true when a layer above consumed the dismissal (the
 *  caller — a history Back — must then keep its own layer open).
 *  This replaces the synthetic Escape keydown the Back handler used
 *  to dispatch: an untrusted event never triggers native popover/
 *  dialog behaviour, it only reached our own listeners. */
export function closeTopEscapeLayerExcept(owner: unknown): boolean {
  const { stack } = state();
  const top = stack[stack.length - 1];
  if (!top || top.owner === owner) return false;
  return top.handler() !== false;
}
