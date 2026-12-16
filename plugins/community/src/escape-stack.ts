// D3: one Escape owner. Every dismissible layer (menu, share sheet,
// Manage window/confirm, post menu, bell/account details) registers
// here while open instead of adding its own document keydown listener
// with ad-hoc "is something above me?" querySelector guards.
//
// Semantics: only the TOPMOST registered layer sees Escape. Its
// handler returns false to decline (e.g. a native <dialog> opened
// above it should get the native cancel instead); any other return
// claims the key — preventDefault stops the native dialog cancel, so
// exactly one layer closes per press. Layers that never register
// (native dialogs, editor-internal panels/menus in wysiwyg.ts, which
// handle Escape in capture phase inside the editor) keep their
// existing behavior untouched.
export type EscapeHandler = () => boolean | void;

const stack: EscapeHandler[] = [];
let listening = false;

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== "Escape" || stack.length === 0) return;
  const top = stack[stack.length - 1];
  if (top() === false) return;
  e.preventDefault();
  e.stopPropagation();
}

/** Register a layer; returns the unregister function. Call it when
 *  the layer closes by any other path (click, selection, unmount). */
export function pushEscape(handler: EscapeHandler): () => void {
  stack.push(handler);
  if (!listening && typeof document !== "undefined") {
    document.addEventListener("keydown", onKeydown);
    listening = true;
  }
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const i = stack.indexOf(handler);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** Test/introspection only. */
export function escapeDepth(): number {
  return stack.length;
}
