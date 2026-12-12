// Shared dashboard UI primitives (UI/UX refactor): one row pattern, one
// badge pattern, destructive actions behind an overflow menu. Markup only;
// all state and handlers stay in the tabs.
import { useEffect, useRef, useState } from "react";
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
}: {
  title: ReactNode;
  badges?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="cm-row">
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
