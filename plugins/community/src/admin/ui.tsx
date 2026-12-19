// Shared dashboard UI primitives (UI/UX refactor): one row pattern, one
// badge pattern, destructive actions behind an overflow menu. Markup only;
// all state and handlers stay in the tabs.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { placeMenu, clearMenuPosition, wireMenuLayer } from "../menu-position";
import { closeDialog, openDialog } from "../dialog";
import { confirmDialog } from "../confirm-dialog";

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
          <span className="cm-row-title-text">{title}</span>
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
 * The one fold (Manage focused): a quiet section that stays closed
 * until asked. Content renders only while open, so a closed fold
 * mounts nothing (no hidden forms, no queries). State is internal;
 * defaultOpen only seeds it.
 */
export function Disclosure({ title, hint, defaultOpen = false, children }: {
  title: ReactNode; hint?: ReactNode; defaultOpen?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  return (
    <div className={`cm-disclosure${open ? " cm-disclosure--open" : ""}`}>
      <button
        type="button"
        className="cm-disclosure-head"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="cm-disclosure-title">{title}</span>
        {hint && <span className="cm-disclosure-hint">{hint}</span>}
        <span className="cm-disclosure-chevron" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="cm-disclosure-body" id={bodyId}>{children}</div>
      )}
    </div>
  );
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
  // post/share menus) so the menu cannot clip at a screen or window
  // edge; wireMenuLayer owns outside click / Escape / scroll-resize.
  useEffect(() => {
    if (!open || !triggerRef.current || !menuRef.current) return;
    const menu = menuRef.current;
    placeMenu(triggerRef.current, menu, "end");
    const unwire = wireMenuLayer({
      root: ref.current, onClose: () => setOpen(false),
      closeOnScrollResize: true, focusOnEscape: triggerRef.current,
    });
    return () => { unwire(); clearMenuPosition(menu); };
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
    if (!dlg) return;
    // One dialog wiring (dialog.ts): Escape/backdrop request leave
    // (back first; a menu/confirm above claims Escape first) and
    // veto the default close — leave may refuse via the dirty
    // guard, and unmount cleanup is what actually closes.
    openDialog(dlg, { onRequestClose: () => { leaveRef.current(); return false; } });
    return () => closeDialog(dlg);
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className={`cm-window cm-work${expanded ? " cm-window--full" : ""}`}
      aria-label={typeof title === "string" ? title : "Editor"}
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

/**
 * SidePanel (Manage focused): the EditorWindow variant for a quick
 * edit that should not cover the list — a right-hand panel on
 * desktop (geometry in dialog.ts), the same cm-work fullscreen
 * sheet as EditorWindow on phone/tablet. Same openDialog wiring:
 * Escape/backdrop request onClose and veto the default close, so
 * onClose owns the dirty guard and unmount is what closes.
 */
export function SidePanel({ title, onClose, footer, children }: {
  title: ReactNode; onClose: () => void; footer?: ReactNode; children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    openDialog(dlg, { onRequestClose: () => { closeRef.current(); return false; } });
    return () => closeDialog(dlg);
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className="cm-window cm-work cm-side-panel"
      aria-label={typeof title === "string" ? title : "Panel"}
    >
      <div className="cm-window-head cm-side-panel-head">
        <div className="cm-window-heading">
          <h3 className="cm-window-title">{title}</h3>
        </div>
        <div className="cm-window-tools">
          <button type="button" className="cm-icon-btn" aria-label="Close panel" onClick={onClose}>✕</button>
        </div>
      </div>
      <div className="cm-window-body cm-side-panel-body">{children}</div>
      {footer && <div className="cm-window-foot cm-side-panel-foot">{footer}</div>}
    </dialog>
  );
}

/**
 * StickySaveBar (Manage focused): appears only while there is
 * something unsaved, pinned to the bottom of the scroll area so
 * Save is never hunted for. Renders nothing at zero changes.
 */
export function StickySaveBar({ changes, saving = false, onSave, onDiscard }: {
  changes: number; saving?: boolean; onSave: () => void; onDiscard?: () => void;
}) {
  if (changes <= 0) return null;
  return (
    <div className="cm-sticky-save" role="region" aria-label="Unsaved changes">
      <span className="cm-sticky-save-text" aria-live="polite">
        {changes} unsaved change{changes === 1 ? "" : "s"}
      </span>
      {onDiscard && (
        <button type="button" className="cm-ghost" disabled={saving} onClick={onDiscard}>
          Discard
        </button>
      )}
      <button type="button" className="cm-sticky-save-btn" disabled={saving} onClick={onSave}>
        {saving ? "Saving…" : "Save changes"}
      </button>
    </div>
  );
}

/** Tabs inside an EditorWindow: one level of content at a time.
 *  Roving tabIndex + arrow/Home/End keys per the tablist pattern;
 *  selection follows focus. */
export function WindowTabs({ tabs, active, onChange, className }: {
  tabs: [string, string][]; active: string; onChange: (id: string) => void; className?: string;
}) {
  const activeIndex = Math.max(0, tabs.findIndex(([id]) => id === active));
  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next === null || tabs.length === 0) return;
    e.preventDefault();
    onChange(tabs[next][0]);
    const sibling = e.currentTarget.parentElement?.children[next] as HTMLElement | undefined;
    sibling?.focus();
  };
  return (
    <div className={`cm-window-tabs${className ? ` ${className}` : ""}`} role="tablist">
      {tabs.map(([id, label], index) => (
        <button key={id} type="button" role="tab" aria-selected={active === id}
          tabIndex={index === activeIndex ? 0 : -1}
          className={active === id ? "cm-tab--on" : ""} onClick={() => onChange(id)}
          onKeyDown={(e) => onKeyDown(e, index)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export interface ConfirmRequest { title: string; body?: string; confirmLabel: string; danger?: boolean }

/** Manage face of the ONE confirm (confirm-dialog.ts): same look and
 *  behavior as member surfaces. Usage unchanged:
 *  const [dialog, ask] = useConfirm(); if (await ask({...})) ...;
 *  render {dialog} (always null — the confirm mounts itself). */
export function useConfirm(): [ReactNode, (req: ConfirmRequest) => Promise<boolean>] {
  const ask = useCallback((r: ConfirmRequest) => confirmDialog(r), []);
  return [null, ask];
}
