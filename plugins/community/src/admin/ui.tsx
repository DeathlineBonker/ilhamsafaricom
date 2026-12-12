// Shared dashboard UI primitives (UI/UX refactor): one row pattern, one
// badge pattern, destructive actions behind an overflow menu. Markup only;
// all state and handlers stay in the tabs.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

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
}: {
  title: ReactNode;
  badges?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  selected?: boolean;
}) {
  return (
    <div className={`cm-row${selected ? " cm-row--selected" : ""}`}>
      <div className="cm-row-main">
        <div className="cm-row-title">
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

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="cm-menu-wrap" ref={ref}>
      <button
        type="button"
        className="cm-icon-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More actions"
        onClick={() => setOpen((v) => !v)}
      >
        ⋯
      </button>
      {open && (
        <div className="cm-menu" role="menu" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

/** Master-detail shell: list pane scrolls on its own, detail pane sticky.
 *  Mobile: detail replaces list (Back button returns). */
export function MasterDetail({ list, detail, hasDetail, onBack, detailTitle }: {
  list: ReactNode; detail: ReactNode; hasDetail: boolean;
  onBack: () => void; detailTitle?: ReactNode;
}) {
  return (
    <div className={`cm-md${hasDetail ? " cm-md--detail" : ""}`}>
      <div className="cm-md-list">{list}</div>
      <div className="cm-md-detail">
        {hasDetail ? (<>
          <button type="button" className="cm-ghost cm-md-back" onClick={onBack}>← Back to list</button>
          {detailTitle && <h3 className="cm-md-title">{detailTitle}</h3>}
          {detail}
        </>) : <EmptyState>Select an item to edit it here.</EmptyState>}
      </div>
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
  const done = (v: boolean) => { setReq(null); resolveRef.current?.(v); resolveRef.current = null; };
  const dialog = req ? (
    <div className="cm-dialog-backdrop" onClick={() => done(false)}>
      <div className="cm-dialog" role="alertdialog" aria-modal="true" aria-label={req.title}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape") done(false); }}>
        <h3>{req.title}</h3>
        {req.body && <p>{req.body}</p>}
        <div className="cm-actions">
          <button type="button" className={req.danger ? "cm-danger-solid" : ""} autoFocus onClick={() => done(true)}>{req.confirmLabel}</button>
          <button type="button" className="cm-ghost" onClick={() => done(false)}>Cancel</button>
        </div>
      </div>
    </div>
  ) : null;
  return [dialog, ask];
}
