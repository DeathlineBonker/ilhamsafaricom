/** In-page confirm modal replacing native confirm() (invisible to
 *  automation, unstyled, and inconsistent across surfaces). This is
 *  the ONE confirm face for member + Manage (useConfirm delegates
 *  here). On phone a short decision is a bottom sheet hugging its
 *  content (contract refine §3): stacked full-width buttons,
 *  confirm/alt above, Cancel quiet below, no X. Geometry is the one
 *  sheet owner in dialog.ts; this module only ensures it is present
 *  in hosts without CommunityLayout/admin styles. */
import { closeDialog, DIALOG_SHEET_CSS, openDialog } from "./dialog";

export type ConfirmChoice = "confirm" | "alt" | "cancel";

/** Three real choices: confirm / alt / cancel. Escape and backdrop
 *  are ALWAYS "cancel" — never the alt action. (The downgrade flow
 *  used a boolean confirm with cancelLabel "Immediate instead", so
 *  pressing Escape to back out advanced to "Downgrade NOW?".) */
export function choiceDialog(opts: {
  title: string; body?: string; confirmLabel?: string;
  altLabel: string; cancelLabel?: string; danger?: boolean; altDanger?: boolean;
}): Promise<ConfirmChoice> {
  return buildDialog(opts);
}

export function confirmDialog(opts: {
  title: string; body?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean;
}): Promise<boolean> {
  return buildDialog(opts).then((c) => c === "confirm");
}

function buildDialog(opts: {
  title: string; body?: string; confirmLabel?: string; altLabel?: string;
  cancelLabel?: string; danger?: boolean; altDanger?: boolean;
}): Promise<ConfirmChoice> {
  return new Promise((resolve) => {
    ensureSheetCss();
    const dlg = document.createElement("dialog");
    dlg.className = "cm-confirm cm-sheet";
    dlg.setAttribute("aria-label", opts.title);
    const h = document.createElement("p");
    h.style.cssText = "margin:0;font-size:17px;font-weight:700;overflow-wrap:anywhere";
    h.textContent = opts.title;
    dlg.appendChild(h);
    if (opts.body) {
      const p = document.createElement("p");
      p.style.cssText = "margin:10px 0 0;font-size:14.5px;line-height:1.55;opacity:.8;overflow-wrap:anywhere";
      p.textContent = opts.body;
      dlg.appendChild(p);
    }
    const row = document.createElement("div");
    row.className = "cm-confirm__row";
    const mkBtn = (label: string, danger: boolean, primary: boolean) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText = primary || danger
        ? `padding:10px 18px;border-radius:8px;border:0;font:inherit;font-weight:700;cursor:pointer;${danger ? "background:#c0392b;color:#fff" : "background:var(--color-highlight,#e8c15a);color:#1c1a18"}`
        : "padding:10px 18px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit;font:inherit;font-weight:650;cursor:pointer";
      return b;
    };
    const cancel = mkBtn(opts.cancelLabel ?? "Cancel", false, false);
    cancel.className = "cm-confirm__cancel";
    const alt = opts.altLabel ? mkBtn(opts.altLabel, !!opts.altDanger, false) : null;
    if (alt) alt.className = "cm-confirm__alt";
    const ok = mkBtn(opts.confirmLabel ?? "Confirm", !!opts.danger, true);
    ok.className = "cm-confirm__ok";
    row.appendChild(cancel);
    if (alt) row.appendChild(alt);
    row.appendChild(ok);
    dlg.appendChild(row);
    (document.querySelector(".cm") ?? document.body).appendChild(dlg);
    const done = (v: ConfirmChoice) => { closeDialog(dlg); dlg.remove(); resolve(v); };
    cancel.addEventListener("click", () => done("cancel"));
    alt?.addEventListener("click", () => done("alt"));
    ok.addEventListener("click", () => done("confirm"));
    // One dialog wiring (dialog.ts): Escape/backdrop = cancel, veto
    // the default close so done() resolves exactly once.
    openDialog(dlg, { onRequestClose: () => { done("cancel"); return false; } });
    cancel.focus();
  });
}

/** Geometry lives in dialog.ts (DIALOG_SHEET_CSS, one sheet owner);
 *  inject it only when no host already delivered it (CommunityLayout
 *  and admin/styles do; the EmDash admin host may not). */
function ensureSheetCss(): void {
  if (document.getElementById("cm-sheet-css")) return;
  const style = document.createElement("style");
  style.id = "cm-sheet-css";
  style.textContent = DIALOG_SHEET_CSS;
  document.head.appendChild(style);
}
