// Shared dashboard UI primitives (UI/UX refactor): one row pattern, one
// badge pattern, destructive actions behind an overflow menu. Markup only;
// all state and handlers stay in the tabs.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { placeMenu, clearMenuPosition } from "../menu-position";
import { pushEscape } from "../escape-stack";

export function Skeleton({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="cm-skeleton" role="status" aria-label={label}>
      <span className="cm-skeleton__bar cm-skeleton__bar--title" />
      <span className="cm-skeleton__bar" />
      <span className="cm-skeleton__bar cm-skeleton__bar--short" />
      <span className="cm-skeleton__card" />
    </div>
  );
}

export type BadgeVariant = "neutral" | "sage" | "gold" | "danger" | "muted";

export function Badge({
  variant = "neutral",
  children,
}: {
  variant?: BadgeVariant;
  children: ReactNode;
}) {
  return <span className={`cm-badge cm-badge--${variant}`}>{children}</span>;
}

/** Tier slot -> badge variant. One accent (sage) for paid tiers. */
export function tierVariant(slot: string): BadgeVariant {
  if (slot === "vip") return "gold";
  if (slot === "premium") return "sage";
  return "neutral";
}

/** Status word -> badge variant. */
export function statusVariant(status: string): BadgeVariant {
  if (status === "published" || status === "active") return "sage";
  if (status === "banned" || status === "removed" || status === "revoked" || status === "expired")
    return "danger";
  return "muted";
}

export function SectionHeader({
  title,
  action,
}: {
  title: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="cm-section-head">
      <h2>{title}</h2>
      {action}
    </div>
  );
}

/**
 * The one list-row pattern: bold title (+ badges), quiet meta line below,
 * actions right-aligned. Replaces dot-separated text lines.
 */
export function Row({
  title,
  badges,
  meta,
  actions,
  children,
  selected,
  onClick,
  draggable,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  dragging,
  dropTarget,
  arrangeKey,
  onHandlePointerDown,
}: {
  title: ReactNode;
  badges?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  selected?: boolean;
  onClick?: () => void;
  draggable?: boolean;
  onDragStart?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDrop?: () => void;
  onDragEnd?: () => void;
  dragging?: boolean;
  dropTarget?: boolean;
  arrangeKey?: string;
  onHandlePointerDown?: (e: React.PointerEvent) => void;
}) {
  return (
    <div
      className={`cm-row${selected ? " cm-row--selected" : ""}${onClick ? " cm-row--clickable" : ""}${dragging ? " cm-row--dragging" : ""}${dropTarget ? " cm-row--drop" : ""}`}
      onClick={onClick}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
          e.preventDefault(); onClick();
        }
      } : undefined}
      data-arrange={arrangeKey}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <div className="cm-row-main">
        <div className="cm-row-title">
          {draggable && <span className="cm-drag-handle" title="Drag to reorder" aria-hidden="true" onPointerDown={onHandlePointerDown}>⠿</span>}
          <span>{title}</span>
          {badges}
        </div>
        {meta && <div className="cm-row-meta">{meta}</div>}
        {children}
      </div>
      {actions && <div className="cm-row-actions">{actions}</div>}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="cm-empty">{children}</p>;
}

/**
 * Overflow menu (⋯) holding low-frequency / destructive actions so rows
 * stay scannable. Closes on outside click and Escape.
 */
export function OverflowMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Fixed + viewport-clamped placement (menu-position.ts, same as the
  // post/share menus) so the menu cannot clip at a screen or window edge.
  useEffect(() => {
    if (!open || !triggerRef.current || !menuRef.current) return;
    const menu = menuRef.current;
    placeMenu(triggerRef.current, menu, "end");
    const close = () => setOpen(false);
    // Scrolling inside the menu itself must not close it.
    const onScroll = (e: Event) => {
      if (!menu.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
      clearMenuPosition(menu);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    // D3: topmost layer only — menu closes before the window below it.
    const popEscape = pushEscape(() => setOpen(false));
    return () => {
      document.removeEventListener("mousedown", onDown);
      popEscape();
    };
  }, [open]);

  return (
    <div className="cm-menu-wrap" ref={ref}>
      <button
        type="button"
        ref={triggerRef}
        className="cm-icon-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More actions"
        onClick={() => setOpen((v) => !v)}
      >
        ⋯
      </button>
      {open && (
        <div className="cm-menu" role="menu" ref={menuRef} onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

/**
 * EditorWindow (owner direction, 12 Dec 2026): one full-width list;
 * editing opens a popup window per entry — ~920px by default, Expand
 * toggles fullscreen, own scroll, close X / Escape / backdrop click.
 * Stage 6: nested levels REPLACE window content — pass onBack for a
 * "← Back" header action (Escape/backdrop also go back first), footer
 * for sticky actions, initialExpanded for writing surfaces.
 * onClose/onBack are responsible for the dirty guard.
 */
export function EditorWindow({ title, onClose, onBack, backLabel = "Back", footer, initialExpanded = false, children }: {
  title: ReactNode; onClose: () => void; onBack?: () => void; backLabel?: string;
  footer?: ReactNode; initialExpanded?: boolean; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(initialExpanded);
  const leave = onBack ?? onClose;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => {
    const dlg = dialogRef.current;
    // D3: native <dialog> (top layer, focus trap, ::backdrop) replaces
    // the div backdrop. Visuals unchanged: styles.ts keeps the same
    // size/radius/shadow/backdrop color on dialog.cm-window.
    if (dlg && !dlg.open) dlg.showModal();
    // Escape via the one stack: a menu/confirm registered above this
    // window claims the press first; otherwise leave (back first).
    const popEscape = pushEscape(() => {
      // Legacy div dialog (MembersTab remove) above this window owns
      // Escape; claim the press so the window does not also leave.
      if (document.querySelector(".cm-dialog-backdrop")) return;
      leaveRef.current();
    });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      popEscape();
      document.body.style.overflow = prevOverflow;
      if (dlg?.open) dlg.close();
    };
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className={`cm-window${expanded ? " cm-window--full" : ""}`}
      aria-label={typeof title === "string" ? title : "Editor"}
      onCancel={(e) => { e.preventDefault(); leave(); }}
      onClick={(e) => { if (e.target === e.currentTarget) leave(); }}
    >
        <div className="cm-window-head">
          <div className="cm-window-heading">
            {onBack && (
              <button type="button" className="cm-ghost cm-window-back" onClick={onBack}>
                ‹ {backLabel}
              </button>
            )}
            <h3 className="cm-window-title">{title}</h3>
          </div>
          <div className="cm-window-tools">
            <button type="button" className="cm-ghost" aria-pressed={expanded}
              onClick={() => setExpanded((v) => !v)}>
              {expanded ? "Shrink" : "Expand"}
            </button>
            <button type="button" className="cm-icon-btn" aria-label="Close editor" onClick={onClose}>✕</button>
          </div>
        </div>
        <div className="cm-window-body">{children}</div>
        {footer && <div className="cm-window-foot">{footer}</div>}
    </dialog>
  );
}

/** Tabs inside an EditorWindow: one level of content at a time. */
export function WindowTabs({ tabs, active, onChange }: {
  tabs: [string, string][]; active: string; onChange: (id: string) => void;
}) {
  return (
    <div className="cm-window-tabs" role="tablist">
      {tabs.map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={active === id}
          className={active === id ? "cm-tab--on" : ""} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export interface ConfirmRequest { title: string; body?: string; confirmLabel: string; danger?: boolean }

/** Custom confirm dialog replacing window.confirm/prompt (audit M2).
 *  Usage: const [dialog, ask] = useConfirm(); if (await ask({...})) ...; render {dialog}. */
export function useConfirm(): [ReactNode, (req: ConfirmRequest) => Promise<boolean>] {
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  const resolveRef = useRef<((v: boolean) => void) | null>(null);
  const ask = useCallback((r: ConfirmRequest) => new Promise<boolean>((resolve) => {
    resolveRef.current = resolve; setReq(r);
  }), []);
  const done = useCallback((v: boolean) => {
    setReq(null); resolveRef.current?.(v); resolveRef.current = null;
  }, []);
  useEffect(() => {
    if (!req) return;
    // D3: Escape via the one stack — confirm is topmost while open,
    // so the EditorWindow below it does not also leave.
    return pushEscape(() => done(false));
  }, [req, done]);
  const dialog = req ? (
    <ConfirmDialog req={req} done={done} />
  ) : null;
  return [dialog, ask];
}

function ConfirmDialog({ req, done }: { req: ConfirmRequest; done: (v: boolean) => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dlg = dialogRef.current;
    if (dlg && !dlg.open) dlg.showModal();
    return () => { if (dlg?.open) dlg.close(); };
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className="cm-dialog"
      aria-label={req.title}
      onCancel={(e) => { e.preventDefault(); done(false); }}
      onClick={(e) => { if (e.target === e.currentTarget) done(false); }}
    >
        <h3>{req.title}</h3>
        {req.body && <p>{req.body}</p>}
        <div className="cm-actions">
          <button type="button" className={req.danger ? "cm-danger-solid" : ""} onClick={() => done(true)}>{req.confirmLabel}</button>
          <button type="button" className="cm-ghost" autoFocus onClick={() => done(false)}>Cancel</button>
        </div>
    </dialog>
  );
}
