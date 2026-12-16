/** In-page confirm modal replacing native confirm() (invisible to
 *  automation, unstyled, and inconsistent across surfaces). Centered
 *  with explicit translate — never relies on UA dialog margin:auto,
 *  which the global margin reset breaks (top-left anchoring bug). */
export function confirmDialog(opts: {
  title: string; body?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "cm-confirm";
    dlg.setAttribute("aria-label", opts.title);
    dlg.style.cssText = [
      "position:fixed", "left:50%", "top:50%", "translate:-50% -50%", "margin:0",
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
    row.style.cssText = "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px;margin-top:20px";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = opts.cancelLabel ?? "Cancel";
    cancel.style.cssText = "min-height:44px;padding:10px 18px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit;font:inherit;font-weight:650;cursor:pointer";
    const ok = document.createElement("button");
    ok.type = "button";
    ok.textContent = opts.confirmLabel ?? "Confirm";
    ok.style.cssText = `min-height:44px;padding:10px 18px;border-radius:8px;border:0;font:inherit;font-weight:700;cursor:pointer;${opts.danger ? "background:#c0392b;color:#fff" : "background:var(--color-highlight,#e8c15a);color:#1c1a18"}`;
    row.appendChild(cancel); row.appendChild(ok);
    dlg.appendChild(row);
    document.body.appendChild(dlg);
    const done = (v: boolean) => { dlg.close(); dlg.remove(); resolve(v); };
    cancel.addEventListener("click", () => done(false));
    ok.addEventListener("click", () => done(true));
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); done(false); });
    dlg.addEventListener("click", (e) => { if (e.target === dlg) done(false); });
    dlg.showModal();
    cancel.focus();
  });
}
