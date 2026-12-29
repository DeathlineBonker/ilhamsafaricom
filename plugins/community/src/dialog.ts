// Kontrak F slice 1: ONE owner for opening/closing every <dialog>
// (member + Manage). Surfaces own their content and geometry (CSS);
// this module owns the wiring that used to be hand-assembled per
// surface: showModal, backdrop-close, Escape via escape-stack (only
// the topmost layer closes per press), native-cancel interception,
// focus returning to the opener, and body scroll-lock (refcounted,
// so nested dialogs unlock only when the last one closes).
//
// Slice 2: this module also owns dialog GEOMETRY (one sheet owner,
// was three: CommunityLayout block, confirm-dialog injected CSS,
// admin/styles). Every <dialog> carries cm-sheet (short decision:
// bottom sheet on phone/short landscape, centered above) or cm-work
// (fullscreen work surface on phone/short landscape; Manage window
// fullscreen already at tablet). Surfaces own size/appearance only.
// The class in the selector (.cm dialog.cm-sheet) outranks Astro
// scoped surface rules, which is what lets the geometry drop every
// !important the old owners needed. DIALOG_SHEET_CSS is delivered by
// CommunityLayout (member), admin/styles (Manage, both hosts), and
// confirm-dialog itself when standalone in the EmDash admin host.
//
// Owner-controlled close: pass onRequestClose and return false to
// veto — the owner then closes itself (React unmount, dirty guard,
// confirm resolution) via closeDialog. Returning nothing accepts the
// default close. backdropClose:false keeps backdrop clicks inert
// (editors with unsaved work); Escape still requests close.
import { pushEscape } from "./escape-stack";

export type DialogCloseReason = "escape" | "backdrop" | "cancel";

export interface OpenDialogOptions {
  onRequestClose?: (reason: DialogCloseReason) => boolean | void;
  onClose?: () => void;
  backdropClose?: boolean;
  /** Element focus returns to on close. Default: the element focused
   *  at open time. false = owner restores focus itself. */
  returnFocus?: HTMLElement | false | null;
  scrollLock?: boolean;
}

interface DialogState {
  popEscape: () => void;
  onClick: (e: MouseEvent) => void;
  onPickerDone: (e: Event) => void;
  pickerGuardUntil: number;
  onCancel: (e: Event) => void;
  onCloseEvent: () => void;
  returnFocus: HTMLElement | null;
  locked: boolean;
  onClose?: () => void;
}

// Acceptance 2026-12-24: lock refcount + dialog state live on
// window, not module scope — this module is imported by many
// separate script bundles, and two refcounts unlock the page
// while a layer above is still open (and closeDialog from one
// bundle must find the state another bundle registered).
interface DialogOwnerState {
  states: WeakMap<HTMLDialogElement, DialogState>;
  lockCount: number;
  prevOverflow: string;
  viewportSyncInstalled: boolean;
}
function owner(): DialogOwnerState {
  const host = (typeof window !== "undefined" ? window : globalThis) as unknown as {
    __cmDialogOwner?: DialogOwnerState;
  };
  host.__cmDialogOwner ??= {
    states: new WeakMap(), lockCount: 0, prevOverflow: "",
    viewportSyncInstalled: false,
  };
  return host.__cmDialogOwner;
}

/** The one scroll-lock refcount: dialogs and non-dialog layers
 *  (media viewer, classroom drawer, Manage windows) all acquire
 *  here, so nested layers unlock only when the last one closes. */
export function lockScroll(): void {
  const o = owner();
  if (o.lockCount++ === 0) {
    o.prevOverflow = document.body.style.overflow ?? "";
    document.body.style.overflow = "hidden";
  }
}

export function unlockScroll(): void {
  const o = owner();
  if (o.lockCount > 0 && --o.lockCount === 0)
    document.body.style.overflow = o.prevOverflow;
}

function cleanup(dlg: HTMLDialogElement): void {
  const state = owner().states.get(dlg);
  if (!state) return;
  owner().states.delete(dlg);
  state.popEscape();
  dlg.removeEventListener("click", state.onClick);
  dlg.removeEventListener("change", state.onPickerDone);
  dlg.removeEventListener("cancel", state.onPickerDone);
  dlg.removeEventListener("cancel", state.onCancel);
  dlg.removeEventListener("close", state.onCloseEvent);
  if (state.locked) unlockScroll();
  state.onClose?.();
  if (state.returnFocus?.isConnected) state.returnFocus.focus({ preventScroll: true });
}

/** Open a dialog through the one wiring. Returns false when the
 *  dialog is already open (callers may open unconditionally). */
export function openDialog(dlg: HTMLDialogElement, opts: OpenDialogOptions = {}): boolean {
  if (!dlg || dlg.open) return false;
  installViewportSync();
  const active = document.activeElement as HTMLElement | null;
  const returnFocus = opts.returnFocus === false
    ? null
    : opts.returnFocus ?? (active && active !== document.body ? active : null);
  const requestClose = (reason: DialogCloseReason) => {
    if (opts.onRequestClose?.(reason) === false) return;
    closeDialog(dlg);
  };
  // Picker guard (one owner, every dialog): a native file picker
  // consumes its own Escape/click for a real user, but a leaked
  // first Escape/backdrop click right after cancel/change must
  // not close the dialog underneath. Short window, consumed once.
  const pickerGuardActive = () => {
    if (Date.now() > state.pickerGuardUntil) return false;
    state.pickerGuardUntil = 0;
    return true;
  };
  const state: DialogState = {
    pickerGuardUntil: 0,
    onPickerDone: (e) => {
      const t = e.target as HTMLInputElement | null;
      if (t && t !== (dlg as unknown as HTMLInputElement) && t.type === "file")
        state.pickerGuardUntil = Date.now() + 350;
    },
    // Registered before showModal so a layer opened above this
    // dialog later (menu, confirm) sits above it on the stack.
    // Owner identity = the dialog itself, so a history Back can
    // close a layer above this dialog without closing this one.
    popEscape: pushEscape(() => {
      if (!dlg.open) return false;
      if (pickerGuardActive()) return;
      requestClose("escape");
    }, dlg),
    onClick: (e) => {
      if (opts.backdropClose !== false && e.target === dlg) {
        if (pickerGuardActive()) return;
        requestClose("backdrop");
      }
    },
    // Native Escape also fires cancel; the stack handler above
    // claims the keydown first, so this is the fallback path.
    onCancel: (e) => {
      if (e.target !== dlg) return; // file-picker cancel, not dialog
      e.preventDefault();
      if (pickerGuardActive()) return;
      requestClose("cancel");
    },
    // Close paths that bypass closeDialog (form method="dialog",
    // a surface calling dlg.close()) still release lock/focus.
    onCloseEvent: () => cleanup(dlg),
    returnFocus,
    locked: opts.scrollLock !== false,
    onClose: opts.onClose,
  };
  owner().states.set(dlg, state);
  dlg.addEventListener("click", state.onClick);
  dlg.addEventListener("change", state.onPickerDone);
  dlg.addEventListener("cancel", state.onPickerDone);
  dlg.addEventListener("cancel", state.onCancel);
  dlg.addEventListener("close", state.onCloseEvent);
  if (state.locked) lockScroll();
  dlg.showModal();
  // Batch D (Settings Escape): showModal auto-focuses the first
  // focusable — in Settings that is the Close button, which
  // carries a tooltip. The tooltip layer then registers ABOVE
  // the dialog on the Escape stack, so the first Escape only
  // hid the tooltip and Settings looked unclosable. When the
  // auto-focused element is a tooltip trigger, focus the dialog
  // itself instead; surfaces that focus a field after open
  // (composer, editors) still win, they run after this returns.
  const focused = document.activeElement as HTMLElement | null;
  if (focused && focused !== dlg && focused.dataset?.tooltip) {
    if (dlg.tabIndex < 0) dlg.tabIndex = -1;
    dlg.focus({ preventScroll: true });
  }
  return true;
}

/** Close through the one wiring: releases Escape registration,
 *  scroll-lock and focus synchronously. Safe when already closed. */
export function closeDialog(dlg: HTMLDialogElement | null | undefined, returnValue?: string): void {
  if (!dlg) return;
  if (dlg.open) dlg.close(returnValue);
  cleanup(dlg);
}

/** Keyboard/viewport owner (was CommunityLayout-only, so Manage and
 *  calendar dialogs in other hosts measured 100dvh and hid their
 *  Save foot behind the iOS keyboard on tablet — M-01). iOS Safari
 *  dvh does not shrink for the virtual keyboard: --vvh = visible
 *  height, --kb-inset = layout-viewport strip the keyboard covers,
 *  so a bottom sheet/fullscreen work dialog can sit on top of it.
 *  Android Chrome resizes content, landing as inset 0 + shorter
 *  --vvh. No-op without visualViewport: CSS falls back to 100dvh. */
export function installViewportSync(): void {
  if (typeof window === "undefined" || owner().viewportSyncInstalled) return;
  const vv = window.visualViewport;
  if (!vv) return;
  owner().viewportSyncInstalled = true;
  const sync = () => {
    const rootEl = document.documentElement;
    rootEl.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
    const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    rootEl.style.setProperty("--kb-inset", `${inset}px`);
  };
  vv.addEventListener("resize", sync);
  vv.addEventListener("scroll", sync);
  sync();
}

/** The one dialog geometry. Desktop/tablet centered appearance stays
 *  with each surface; only the sheet/work treatment + the two
 *  JS-built dialogs (confirm, report — no surface stylesheet) live
 *  here. Safe-area vars fall back to env() outside .cm. */
export const DIALOG_SHEET_CSS = `
dialog.cm-confirm{position:fixed;left:50%;top:50%;translate:-50% -50%;margin:0;width:min(420px,calc(100vw - 32px));max-height:calc(var(--vvh,100dvh) - 32px);overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box;border:0;border-radius:16px;padding:24px;background:var(--color-bg,#fbf9f5);color:inherit;box-shadow:0 24px 64px rgb(0 0 0/.28)}
.cm-confirm__row{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px;margin-top:20px}
.cm-confirm__row button{min-height:44px}
dialog.cm-report{height:fit-content;max-height:calc(var(--vvh,100dvh) - 32px);overflow-y:auto;box-sizing:border-box;border:1px solid rgb(0 0 0/.15);border-radius:16px;padding:20px;max-width:min(400px,calc(100vw - 32px));width:100%;background:var(--color-bg,#fbf9f5);color:inherit}
@media(max-width:1024px){
.cm-root dialog.cm-work{left:0;right:0;top:auto;bottom:var(--kb-inset,0px);translate:none;margin:0;width:100dvw;max-width:100dvw;height:var(--vvh,100dvh);max-height:var(--vvh,100dvh);border:0;border-radius:0}
}
@media(max-width:640px),(orientation:landscape) and (max-height:500px){
:is(.cm dialog.cm-sheet,.cm-root dialog.cm-sheet,dialog.cm-confirm,dialog.consent.cm-sheet){left:0;right:0;bottom:var(--kb-inset,0px);top:auto;translate:none;margin:0;width:100dvw;max-width:100dvw;height:fit-content;max-height:calc(var(--vvh,100dvh) - max(12px,var(--safe-top,env(safe-area-inset-top,0px))));border-radius:16px 16px 0 0}
:is(.cm dialog.cm-sheet:not(.gate-modal):not(.cm-report),.cm-root dialog.cm-sheet,dialog.cm-confirm,dialog.consent.cm-sheet){padding-bottom:max(24px,calc(12px + var(--safe-bottom,env(safe-area-inset-bottom,0px))))}
:is(.cm dialog.cm-work,.cm-root dialog.cm-work){left:0;right:0;top:auto;bottom:var(--kb-inset,0px);translate:none;margin:0;width:100dvw;max-width:100dvw;height:var(--vvh,100dvh);max-height:var(--vvh,100dvh);border:0;border-radius:0;padding-bottom:0}
.cm dialog.cm__post-modal{overflow:hidden}
.cm dialog.cm__settings[open]{display:flex;flex-direction:column}
.cm dialog .composer-dialog__head{padding-top:max(18px,var(--safe-top,0px))}
.cm dialog .event-modal__close{top:max(12px,var(--safe-top,0px))}
.cm dialog.event-editor{padding-top:max(24px,var(--safe-top,0px));padding-bottom:max(24px,calc(12px + var(--safe-bottom,0px)))}
.cm dialog .event-modal__foot,.cm dialog .gate-modal__foot{padding-bottom:max(24px,calc(12px + var(--safe-bottom,0px)))}
.cm dialog.cm-report{max-height:calc(var(--vvh,100dvh)*.85)}
.cm dialog.cm-report>button:last-child{position:sticky;bottom:0;width:100%;min-height:52px;background:var(--color-bg,#fbf9f5);padding-bottom:max(12px,var(--safe-bottom,0px))}
.cm dialog.gate-modal .gate-modal__cover{height:150px;overflow:hidden}
.cm dialog.gate-modal .gate-modal__cover img{height:100%;object-fit:cover}
:is(.cm-confirm__row,.cm-root .cm-dialog .cm-actions){flex-direction:column;flex-wrap:nowrap;align-items:stretch}
:is(.cm-confirm__row,.cm-root .cm-dialog .cm-actions) button{width:100%;min-height:52px;margin:0;flex:none}
.cm-confirm__ok{order:1}
.cm-confirm__alt{order:2}
.cm-confirm__cancel{order:3}
}
/* Manage focused: SidePanel desktop geometry — right-hand panel,
   full height, list stays visible behind the scrim. At/below 1024
   the cm-work rules above own it (fullscreen sheet), so this block
   is desktop-only and never fights them. Entrance keyframes live
   in admin/styles (cm-window-in / cm-side-panel-in on --cm-anim);
   here is the exit + backdrop fade: transition with allow-discrete
   keeps the dialog rendered while it fades/slides out, for as long
   as the owner keeps it mounted (wiring unchanged). */
@media(min-width:1025px){
.cm-root dialog.cm-window.cm-side-panel{left:auto;right:0;top:0;bottom:auto;translate:none;margin:0;width:min(560px,100dvw);max-width:100dvw;height:var(--vvh,100dvh);min-height:0;max-height:var(--vvh,100dvh);border-radius:14px 0 0 14px}
}
.cm-root dialog.cm-window{transition:opacity var(--cm-anim,200ms ease-out),transform var(--cm-anim,200ms ease-out),display var(--cm-anim,200ms ease-out) allow-discrete,overlay var(--cm-anim,200ms ease-out) allow-discrete}
.cm-root dialog.cm-window:not([open]){opacity:0;transform:translateY(8px)}
@media(min-width:1025px){
.cm-root dialog.cm-window.cm-side-panel:not([open]){transform:translateX(32px)}
}
.cm-root dialog.cm-window::backdrop{transition:opacity var(--cm-anim,200ms ease-out),display var(--cm-anim,200ms ease-out) allow-discrete,overlay var(--cm-anim,200ms ease-out) allow-discrete}
.cm-root dialog.cm-window:not([open])::backdrop{opacity:0}
@starting-style{
.cm-root dialog.cm-window[open]::backdrop{opacity:0}
}
@media (prefers-reduced-motion:reduce){
.cm-root dialog.cm-window,.cm-root dialog.cm-window::backdrop{transition:none}
}`;
