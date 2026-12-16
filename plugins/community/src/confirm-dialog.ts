/** In-page confirm modal replacing native confirm() (invisible to
 *  automation, unstyled, and inconsistent across surfaces).
 *  Centering is owned solely by the global .cm dialog rule in
 *  CommunityLayout; this file sets size/appearance only and mounts
 *  inside .cm so that rule applies. On phone a short decision is a
 *  bottom sheet hugging its content (contract refine §3): stacked
 *  full-width buttons, confirm/alt above, Cancel quiet below, no X.
 *  The sheet CSS travels with this module so the same geometry holds
 *  outside .cm (EmDash admin host), where CommunityLayout is absent. */
import { pushEscape } from "./escape-stack";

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
    ensureConfirmSheetCss();
    const dlg = document.createElement("dialog");
    dlg.className = "cm-confirm";
    dlg.setAttribute("aria-label", opts.title);
    dlg.style.cssText = [
      "width:min(420px,calc(100vw - 32px))", "max-height:calc(100dvh - 32px)",
      "overflow-y:auto", "overscroll-behavior:contain", "box-sizing:border-box",
      "border:0", "border-radius:16px", "padding:24px",
      "background:var(--color-bg,#fbf9f5)", "color:inherit",
      "box-shadow:0 24px 64px rgb(0 0 0/.28)",
    ].join(";");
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
    row.style.cssText = "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px;margin-top:20px";
    const mkBtn = (label: string, danger: boolean, primary: boolean) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText = primary || danger
        ? `min-height:44px;padding:10px 18px;border-radius:8px;border:0;font:inherit;font-weight:700;cursor:pointer;${danger ? "background:#c0392b;color:#fff" : "background:var(--color-highlight,#e8c15a);color:#1c1a18"}`
        : "min-height:44px;padding:10px 18px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit;font:inherit;font-weight:650;cursor:pointer";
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
    // D3: one Escape owner — this dialog is the topmost layer while open.
    const popEscape = pushEscape(() => done("cancel"));
    const done = (v: ConfirmChoice) => { popEscape(); dlg.close(); dlg.remove(); resolve(v); };
    cancel.addEventListener("click", () => done("cancel"));
    alt?.addEventListener("click", () => done("alt"));
    ok.addEventListener("click", () => done("confirm"));
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); done("cancel"); });
    dlg.addEventListener("click", (e) => { if (e.target === dlg) done("cancel"); });
    dlg.showModal();
    cancel.focus();
  });
}

/** Phone sheet geometry for the short-decision class. !important
 *  because the dialog/row/buttons carry inline desktop styles. */
function ensureConfirmSheetCss(): void {
  if (document.getElementById("cm-confirm-sheet-css")) return;
  const style = document.createElement("style");
  style.id = "cm-confirm-sheet-css";
  style.textContent = `
@media (max-width:640px), (orientation:landscape) and (max-height:500px){
  dialog.cm-confirm{left:0 !important;right:0 !important;bottom:var(--kb-inset,0px) !important;top:auto !important;translate:none !important;margin:0 !important;width:100dvw !important;max-width:100dvw !important;height:fit-content !important;max-height:calc(var(--vvh,100dvh) - max(12px,env(safe-area-inset-top,0px))) !important;border-radius:16px 16px 0 0 !important;padding:24px 20px max(24px,calc(12px + env(safe-area-inset-bottom,0px))) !important}
  .cm-confirm__row{flex-direction:column !important;flex-wrap:nowrap !important}
  .cm-confirm__row button{width:100%;min-height:52px !important}
  .cm-confirm__ok{order:1}
  .cm-confirm__alt{order:2}
  .cm-confirm__cancel{order:3}
}`;
  document.head.appendChild(style);
}
