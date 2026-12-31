// Manage window composition owner (mega M1-M7): every tab's editor
// window, side panel, row, fold, overflow menu, sticky save bar and
// in-window tabs compose here over the public shadcn/Radix foundation
// (src/components/ui). One badge variant map, one number format.
// Confirm stays the ONE confirm-dialog.ts; tabs call it directly.
//
// Dialog/Sheet are NON-modal on purpose (behaviour, not skin): the
// confirm above a window is a native top-layer <dialog> and the
// editor slash/bubble panels are top-layer popovers in <body>.
// Radix modal focus-trapping restores focus on any focusin outside
// the content, which would yank focus out of the confirm buttons
// and the editor link/video form inputs. So this owner supplies the
// overlay, scroll lock, Escape/outside layer guards and the dirty
// veto itself; Radix supplies portal, aria, focus return and the
// layered-dismiss stack (nested remove dialog, dropdown menus).
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, GripVertical, MoreHorizontal,
  Plus, X,
} from "lucide-react";
import { Alert } from "../../../../src/components/ui/alert";
import { Badge as FoundationBadge } from "../../../../src/components/ui/badge";
import { Button } from "../../../../src/components/ui/button";
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger,
} from "../../../../src/components/ui/collapsible";
import {
  Dialog, DialogContent, DialogDescription, DialogTitle,
} from "../../../../src/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuTrigger,
} from "../../../../src/components/ui/dropdown-menu";
import { Input } from "../../../../src/components/ui/input";
import { Label } from "../../../../src/components/ui/label";
import { Card } from "../../../../src/components/ui/card";
import { call } from "./api";
import { confirmDialog } from "../confirm-dialog";
import { lockScroll, unlockScroll } from "../dialog";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import { BLOOM_LEVELS, TIER_LABELS, bloomBand, type BloomLevel, type Category, type CategoryKind, type TopicRef } from "../rules";
import { Skeleton as FoundationSkeleton } from "../../../../src/components/ui/skeleton";
import {
  Sheet, SheetContent, SheetDescription, SheetTitle,
} from "../../../../src/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "../../../../src/components/ui/toggle-group";
import { cn } from "../../../../src/lib/utils";
import { formatNumber } from "../../../../src/lib/format";

// One number format for Manage counts lives in lib/format.ts (the
// shell imports it there so it stays light); re-exported here so
// tabs keep importing the window owner's surface unchanged.
export { formatNumber };

export type BadgeVariant = "neutral" | "sage" | "gold" | "danger" | "muted";

const BADGE_CLASS: Record<BadgeVariant, string> = {
  neutral: "border-transparent bg-secondary text-secondary-foreground",
  sage: "border-transparent bg-primary text-primary-foreground",
  gold: "border-transparent bg-[var(--color-highlight)] text-[var(--color-on-highlight)]",
  danger: "border-destructive/50 text-destructive",
  muted: "border-transparent bg-muted text-muted-foreground",
};

export function Badge({ variant = "neutral", children }: {
  variant?: BadgeVariant;
  children: ReactNode;
}) {
  return (
    <FoundationBadge variant="outline" className={cn("font-medium", BADGE_CLASS[variant])}>
      {children}
    </FoundationBadge>
  );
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

// Shared layout classes (one owner; tabs compose, never re-skin).
// Batch 4 spacing scale, one owner: section 32 (ui/card mt-8) >
// card padding 24 (p-6) > form grid 20 (gap-5) > label 8 (gap-2).
export const mutedClass = "text-sm leading-relaxed text-muted-foreground";
export const formGridClass = "mt-5 grid gap-5 first:mt-0 sm:grid-cols-2";
export const fieldClass = "flex min-w-0 flex-col gap-2";
export const fieldWideClass = "flex min-w-0 flex-col gap-2 sm:col-span-2";
export const actionsClass = "flex flex-wrap items-center gap-2";
export const filtersClass = "mt-4 flex flex-wrap items-center gap-2";
export const bulkBarClass =
  "mt-4 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-sm";
export const pagerClass = "mt-3 flex items-center gap-2 text-sm text-muted-foreground";
export const checkLabelClass =
  "flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium";
export const checkInputClass =
  "size-4 shrink-0 accent-[var(--color-brand)] disabled:cursor-not-allowed disabled:opacity-50";
export const footNoteClass = "mr-auto text-sm text-muted-foreground";
export const listToolsClass = "mt-4 flex flex-wrap items-center gap-2";
export const dangerZoneClass = "mt-6 rounded-xl border border-destructive/40 p-4";
export const inlineEditClass = "flex flex-wrap items-center gap-2";
export const pickRowClass = (selected: boolean, off = false) =>
  cn(
    "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm",
    selected ? "border-primary bg-muted/60" : "hover:bg-muted/40",
    off && "cursor-not-allowed opacity-60",
  );

/** Label + control pair; htmlFor is the caller's control id. */
export function Field({ label, htmlFor, wide = false, children }: {
  label: ReactNode;
  htmlFor?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={wide ? fieldWideClass : fieldClass}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

/** Error state: role=alert (Alert), never confused with empty. */
/** Phase C taxonomy controls, one owner for Classroom + Quests:
 * topics are rows of the ONE categories table (kind course/quest);
 * Bloom is the framework enum from rules.ts, never a gate. */
export function TopicPicker({ label, topics, selected, onChange, emptyHint }: {
  label: string;
  topics: TopicRef[];
  selected: string[];
  onChange: (ids: string[]) => void;
  emptyHint: string;
}) {
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className={fieldWideClass} role="group" aria-label={label}>
      <Label>{label}</Label>
      {topics.length === 0
        ? <p className={mutedClass}>{emptyHint}</p>
        : (
          <div className="flex flex-wrap gap-2">
            {topics.map((t) => (
              <label key={t.id} className={pickRowClass(selected.includes(t.id))}>
                <input type="checkbox" className={checkInputClass}
                  checked={selected.includes(t.id)} onChange={() => toggle(t.id)} />
                {t.label}
              </label>
            ))}
          </div>
        )}
    </div>
  );
}

export function BloomSelect({ id, label, value, onChange, emptyLabel = "Not set" }: {
  id: string;
  label: string;
  value: BloomLevel | null;
  onChange: (next: BloomLevel | null) => void;
  emptyLabel?: string;
}) {
  return (
    <Field label={label} htmlFor={id}>
      <NativeSelect id={id} value={value ?? ""}
        onChange={(e) => onChange((e.target.value || null) as BloomLevel | null)}>
        <option value="">{emptyLabel}</option>
        {BLOOM_LEVELS.map((level) => (
          <option key={level} value={level}>
            {level[0].toUpperCase() + level.slice(1)} — {bloomBand(level)}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

export function ErrorAlert({ children, className }: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <Alert variant="destructive" className={cn("my-3 flex flex-wrap items-center gap-2", className)}>
      {children}
    </Alert>
  );
}

export function Skeleton({ label = "Loading…" }: { label?: string }) {
  return (
    <div role="status" aria-label={label} className="w-full space-y-3 py-7">
      <FoundationSkeleton className="h-5 w-2/5" />
      <FoundationSkeleton className="h-3.5 w-full" />
      <FoundationSkeleton className="h-3.5 w-3/5" />
      <FoundationSkeleton className="h-[120px] w-full rounded-xl border" />
    </div>
  );
}

export function SectionHeader({ title, action }: {
  title: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">{title}</h2>
      {action}
    </div>
  );
}

/** The one drag handle (lucide grip, touch target for pointer drag). */
export function DragHandle({ onPointerDown }: {
  onPointerDown?: (e: React.PointerEvent) => void;
}) {
  return (
    <span
      className="flex min-h-11 min-w-8 shrink-0 cursor-grab touch-none select-none items-center justify-center text-muted-foreground"
      title="Drag to reorder" aria-hidden="true"
      onPointerDown={onPointerDown}
    >
      <GripVertical aria-hidden="true" className="size-4" />
    </span>
  );
}

/**
 * The one list-row pattern: bold title (+ badges), quiet meta line
 * below, actions right-aligned. Drag/keyboard reorder props pass
 * through unchanged (Classroom arrange mode).
 */
export function Row({
  title, badges, meta, actions, children, selected, onClick,
  draggable, onDragStart, onDragOver, onDrop, onDragEnd,
  dragging, dropTarget, arrangeKey, onHandlePointerDown,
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
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b px-2 py-3 last:border-b-0",
        selected && "rounded-lg bg-muted/60",
        onClick && "cursor-pointer rounded-lg hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        dragging && "opacity-50",
        dropTarget && "rounded-lg outline outline-2 outline-primary",
      )}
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
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 font-medium">
          {draggable && <DragHandle onPointerDown={onHandlePointerDown} />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
          {badges}
        </div>
        {meta && <div className="mt-0.5 text-sm text-muted-foreground">{meta}</div>}
        {children}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">{actions}</div>
      )}
    </div>
  );
}

export function EmptyState({ children, compact = false }: {
  children: ReactNode;
  compact?: boolean;
}) {
  return (
    <p className={cn("text-sm text-muted-foreground", compact ? "py-2" : "py-7")}>{children}</p>
  );
}

/**
 * The one fold: a quiet section that stays closed until asked.
 * Content mounts only while open (Radix Collapsible without
 * forceMount), so a closed fold runs no queries and holds no forms.
 */
export function Disclosure({ title, hint, defaultOpen = false, bodyClassName, children }: {
  title: ReactNode;
  hint?: ReactNode;
  defaultOpen?: boolean;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-xl border bg-card">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex min-h-11 w-full items-center gap-3 px-4 py-3 text-left text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>{title}</span>
          {hint && <span className="font-normal text-muted-foreground">{hint}</span>}
          <ChevronDown
            aria-hidden="true"
            className={cn("ml-auto size-4 shrink-0 transition-transform", open && "rotate-180")}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={cn("border-t px-4 py-4", bodyClassName)}>{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The one outline-tree group (shadcn sidebar-11 file-tree pattern,
 * Circle/Teachable curriculum): a Collapsible folder row — chevron,
 * optional drag handle, title + meta + badges, row actions right —
 * with children indented behind one guide line. No card-in-card:
 * hierarchy reads from indent + guide, not nested borders. Content
 * mounts only while open, same as Disclosure. Drag/drop props split
 * in two on purpose: header* reorders the group itself, the root
 * onDragOver/onDrop receives items dropped into the group.
 */
export function TreeGroup({
  open, onOpenChange, toggleLabel, title, meta, badges, actions,
  children, arrangeKey, draggable, dragging, dropTarget,
  onDragStart, onDragOver, onDrop, onDragEnd, onHandlePointerDown,
  onGroupDragOver, onGroupDrop,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  toggleLabel: string;
  title: ReactNode;
  meta?: ReactNode;
  badges?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  arrangeKey?: string;
  draggable?: boolean;
  dragging?: boolean;
  dropTarget?: boolean;
  onDragStart?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDrop?: () => void;
  onDragEnd?: () => void;
  onHandlePointerDown?: (e: React.PointerEvent) => void;
  onGroupDragOver?: (e: React.DragEvent) => void;
  onGroupDrop?: (e: React.DragEvent) => void;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}
      onDragOver={onGroupDragOver} onDrop={onGroupDrop}>
      <div
        className={cn(
          "flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-1 py-1 hover:bg-muted/40",
          dragging && "opacity-50",
          dropTarget && "outline outline-2 outline-primary",
        )}
        data-arrange={arrangeKey}
        draggable={draggable}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onDragEnd={onDragEnd}
      >
        <CollapsibleTrigger asChild>
          <Button
            type="button" variant="ghost" size="icon"
            aria-expanded={open} aria-label={toggleLabel}
          >
            <ChevronRight
              aria-hidden="true"
              className={cn("size-4 transition-transform", open && "rotate-90")}
            />
          </Button>
        </CollapsibleTrigger>
        {draggable && <DragHandle onPointerDown={onHandlePointerDown} />}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{title}</span>
          {meta && <span className="text-sm text-muted-foreground">{meta}</span>}
          {badges}
        </div>
        {actions && (
          <div className="flex shrink-0 items-center gap-1">{actions}</div>
        )}
      </div>
      <CollapsibleContent>
        <div className="ml-5 border-l border-border pl-3">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The one "+ Add …" action row (Circle curriculum): a quiet full-width
 * row that reveals its input only when clicked — never an always-open
 * toolbar/input. Caller owns open state and the revealed form.
 */
export function TreeAddRow({ label, open, onOpenChange, children }: {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children?: ReactNode;
}) {
  if (!open) {
    return (
      <button
        type="button" onClick={() => onOpenChange(true)}
        className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm font-medium text-muted-foreground hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Plus aria-hidden="true" className="size-4 shrink-0" />
        {label}
      </button>
    );
  }
  return <div className="flex flex-wrap items-center gap-2 py-1">{children}</div>;
}

/** Overflow menu (⋯) for low-frequency / destructive row actions.
 *  Children are DropdownMenuItem elements from the foundation.
 *  Fase 2 satu overlay: the menu content portals to body, so it
 *  closes when its tab parks (below) instead of floating over the
 *  next tab. */
export function OverflowMenu({ children }: { children: ReactNode }) {
  const parked = useParkedOverlay();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (parked) setOpen(false); }, [parked]);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button" variant="ghost" size="icon"
          aria-label="More actions"
          onClick={(e) => e.stopPropagation()}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Layers that sit ABOVE a Manage window and own Escape/outside
// first: the native confirm dialog, editor slash menu + insert
// panel, and the resource picker. While one is open the window
// must not also close on the same press/click.
const LAYER_ABOVE = "dialog[open], .wys__panel, .wys__menu, [data-resource-picker]";
const layerAboveOpen = () =>
  typeof document !== "undefined" && !!document.querySelector(LAYER_ABOVE);

// Fase 2 satu overlay: tabs are keep-alive (hidden, not unmounted)
// but window content portals to body, so a panel used to float over
// whatever tab Back/sidebar landed on. One park mechanism for every
// overlay this owner renders (EditorWindow, SidePanel,
// DecisionDialog, OverflowMenu): the overlay remembers the tab it
// opened in; admin.tsx announces every accepted tab change on
// MANAGE_TAB_EVENT (sidebar pushState fires no hashchange, and the
// dirty guard must pass first, so the shell — not a raw hash
// listener — is the one announcer). Parked = display:none + scroll
// lock released + Escape/outside inert; children stay mounted, so
// draft state survives and returning to the tab unparks the panel.
// The native confirm dialog is the one top-layer exception: it is
// modal, answers first, and never parks.
export const MANAGE_TAB_EVENT = "manage:tab-change";
function hashTab(): string {
  if (typeof window === "undefined") return "overview";
  return window.location.hash.replace("#", "").split(/[/?]/)[0] || "overview";
}
function useParkedOverlay(): boolean {
  const [ownerTab] = useState(hashTab);
  const [parked, setParked] = useState(false);
  useEffect(() => {
    const onTab = (e: Event) =>
      setParked((e as CustomEvent<string>).detail !== ownerTab);
    window.addEventListener(MANAGE_TAB_EVENT, onTab);
    return () => window.removeEventListener(MANAGE_TAB_EVENT, onTab);
  }, [ownerTab]);
  return parked;
}

// Scroll lock is dialog.ts's one refcount (nested windows, a
// confirm above a window, a viewer above a modal all share it);
// focus return is manual with preventScroll so closing a window
// never moves the page scroll (Radix's own return would). A parked
// window holds no lock — the visible tab scrolls normally.
function useScrollLock(parked: boolean) {
  const [returnFocus] = useState<HTMLElement | null>(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      && document.activeElement !== document.body
      ? document.activeElement : null);
  useEffect(() => {
    if (parked) return;
    lockScroll();
    return () => unlockScroll();
  }, [parked]);
  useEffect(() => () => {
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  }, [returnFocus]);
}
const preventCloseAutoFocus = (e: Event) => e.preventDefault();

function WindowOverlay({ onClick, parked }: { onClick: () => void; parked: boolean }) {
  // Portal to body: a fixed overlay inside the keep-alive tab tree
  // would hide with the tab; the window content portals too. Parked
  // hides both halves together (one overlay, never a lone scrim).
  return createPortal(
    <div
      aria-hidden="true"
      data-parked={parked || undefined}
      className="manage-root fixed inset-0 z-40 bg-[var(--scrim)]"
      style={parked ? { display: "none" } : undefined}
      onClick={onClick}
    />,
    document.body,
  );
}

// Initial focus: the field the tab marked autoFocus wins, else the
// first editable field, else the content itself. Radix would
// otherwise focus the first header button over the title input.
function focusInitial(e: Event) {
  e.preventDefault();
  const content = e.currentTarget as HTMLElement;
  const target = content.querySelector<HTMLElement>(
    "[autofocus], input:not([type=hidden]):not([type=file]), textarea, [contenteditable=true]",
  );
  (target ?? content).focus({ preventScroll: true });
}

// Parked windows are inert: Escape/outside clicks on the visible
// tab must never close (or dirty-veto) a panel parked in a hidden
// tab — it wakes only when its own tab returns.
const guardEscape = (parked: boolean) => (e: KeyboardEvent) => {
  if (parked || layerAboveOpen()) e.preventDefault();
};
const guardOutside = (parked: boolean) => (e: Event) => {
  const target = (e as CustomEvent<{ originalEvent: Event }>).detail?.originalEvent
    ?.target as HTMLElement | null;
  if (parked || layerAboveOpen()
    || target?.closest?.("[data-radix-popper-content-wrapper], [popover]"))
    e.preventDefault();
};

/**
 * EditorWindow: one full-width list; editing opens a popup window
 * per entry — ~920px by default, Expand toggles fullscreen, own
 * scroll, close X / Escape / backdrop click. Nested levels REPLACE
 * window content: pass onBack for a Back header action
 * (Escape/backdrop also go back first), footer for sticky actions,
 * initialExpanded for writing surfaces. onClose/onBack own the
 * dirty veto: the window stays open until the tab unmounts it.
 */
export function EditorWindow({ title, onClose, onBack, backLabel = "Back", footer, initialExpanded = false, children }: {
  title: ReactNode;
  onClose: () => void;
  onBack?: () => void;
  backLabel?: string;
  footer?: ReactNode;
  initialExpanded?: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(initialExpanded);
  const leave = onBack ?? onClose;
  const parked = useParkedOverlay();
  useScrollLock(parked);
  return (
    <Dialog open modal={false} onOpenChange={(open) => { if (!open) leave(); }}>
      <WindowOverlay onClick={leave} parked={parked} />
      <DialogContent
        aria-label={typeof title === "string" ? title : "Editor"}
        data-parked={parked || undefined}
        style={parked ? { display: "none" } : undefined}
        onEscapeKeyDown={guardEscape(parked)}
        onPointerDownOutside={guardOutside(parked)}
        onFocusOutside={(e) => e.preventDefault()}
        onOpenAutoFocus={focusInitial}
        onCloseAutoFocus={preventCloseAutoFocus}
        className={cn(
          "z-50 flex flex-col gap-0 overflow-hidden p-0 [&>button]:hidden",
          expanded
            ? "h-dvh max-h-dvh w-full max-w-none rounded-none"
            : "h-[min(92dvh,960px)] w-[min(920px,calc(100vw-32px))] max-w-none max-sm:h-dvh max-sm:w-full max-sm:rounded-none",
        )}
      >
        <div className="flex items-center justify-between gap-3 border-b px-5 py-3">
          <div className="flex min-w-0 items-center gap-2">
            {onBack && (
              <Button type="button" variant="ghost" size="sm" onClick={onBack}>
                <ChevronLeft aria-hidden="true" className="size-4" />
                {backLabel}
              </Button>
            )}
            <DialogTitle className="truncate text-base">{title}</DialogTitle>
            <DialogDescription className="sr-only">
              {typeof title === "string" ? title : "Editor"}
            </DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button" variant="ghost" size="sm" aria-pressed={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "Shrink" : "Expand"}
            </Button>
            <Button
              type="button" variant="ghost" size="icon"
              aria-label="Close editor" onClick={onClose}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {children}
        </div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
            {footer}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * SidePanel: the EditorWindow variant for a quick edit that should
 * not cover the list — a right-hand sheet on desktop, fullscreen
 * on phone. Same leave/veto wiring as EditorWindow.
 */
export function SidePanel({ title, onClose, footer, children }: {
  title: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const parked = useParkedOverlay();
  useScrollLock(parked);
  return (
    <Sheet open modal={false} onOpenChange={(open) => { if (!open) onClose(); }}>
      <WindowOverlay onClick={onClose} parked={parked} />
      <SheetContent
        side="right"
        aria-label={typeof title === "string" ? title : "Panel"}
        data-parked={parked || undefined}
        style={parked ? { display: "none" } : undefined}
        onEscapeKeyDown={guardEscape(parked)}
        onPointerDownOutside={guardOutside(parked)}
        onFocusOutside={(e) => e.preventDefault()}
        onOpenAutoFocus={focusInitial}
        onCloseAutoFocus={preventCloseAutoFocus}
        className="z-50 flex w-[min(560px,100vw)] flex-col gap-0 p-0 sm:max-w-none [&>button]:hidden"
      >
        <div className="flex items-center justify-between gap-3 border-b px-5 py-3">
          <SheetTitle className="truncate text-base">{title}</SheetTitle>
          <SheetDescription className="sr-only">
            {typeof title === "string" ? title : "Panel"}
          </SheetDescription>
          <Button
            type="button" variant="ghost" size="icon"
            aria-label="Close panel" onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {children}
        </div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
            {footer}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/**
 * Small decision dialog inside a window (Members remove/ban): the
 * same non-modal Dialog composition, short content, dirty-free —
 * Escape/backdrop cancel via onClose.
 */
export function DecisionDialog({ title, onClose, children }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const parked = useParkedOverlay();
  useScrollLock(parked);
  return (
    <Dialog open modal={false} onOpenChange={(open) => { if (!open) onClose(); }}>
      <WindowOverlay onClick={onClose} parked={parked} />
      <DialogContent
        aria-label={title}
        data-parked={parked || undefined}
        style={parked ? { display: "none" } : undefined}
        onEscapeKeyDown={guardEscape(parked)}
        onPointerDownOutside={guardOutside(parked)}
        onFocusOutside={(e) => e.preventDefault()}
        onOpenAutoFocus={focusInitial}
        onCloseAutoFocus={preventCloseAutoFocus}
        className="z-50 flex max-h-[calc(100dvh-32px)] w-[min(480px,calc(100vw-32px))] max-w-none flex-col gap-3 overflow-y-auto p-5 max-sm:bottom-0 max-sm:top-auto max-sm:translate-y-0 max-sm:rounded-b-none [&>button]:hidden"
      >
        <DialogTitle className="text-base">{title}</DialogTitle>
        <DialogDescription className="sr-only">{title}</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/**
 * StickySaveBar: appears only while there is something unsaved,
 * pinned to the bottom of the scroll area so Save is never hunted
 * for. Renders nothing at zero changes.
 */
export function StickySaveBar({ changes, saving = false, onSave, onDiscard }: {
  changes: number;
  saving?: boolean;
  onSave: () => void;
  onDiscard?: () => void;
}) {
  if (changes <= 0) return null;
  return (
    <div
      role="region" aria-label="Unsaved changes"
      className="sticky bottom-4 z-30 mt-6 flex flex-wrap items-center gap-2 rounded-xl border bg-background px-4 py-3 shadow-lg"
    >
      <span className="mr-auto text-sm font-semibold" aria-live="polite">
        {formatNumber(changes)} unsaved change{changes === 1 ? "" : "s"}
      </span>
      {onDiscard && (
        <Button type="button" variant="ghost" disabled={saving} onClick={onDiscard}>
          Discard
        </Button>
      )}
      <Button type="button" disabled={saving} onClick={onSave}>
        {saving ? "Saving…" : "Save changes"}
      </Button>
    </div>
  );
}


/** Visual group heading inside a card (Settings General groups). */
export function GroupHeader({ children }: { children: ReactNode }) {
  return <h3 className="mb-4 mt-8 text-sm font-semibold uppercase tracking-wide text-muted-foreground first:mt-0">{children}</h3>;
}

const CATEGORY_COPY: Record<CategoryKind, { title: string; noun: string; unit: string }> = {
  feed: { title: "Feed categories", noun: "category", unit: "posts" },
  course: { title: "Course topics", noun: "topic", unit: "courses" },
  quest: { title: "Quest topics", noun: "topic", unit: "quests" },
};

/**
 * The ONE category manager (batch 4): one table, one route, one
 * component. Three doors call it with a kind — feed in Overview,
 * course in Classroom, quest in Quests. Settings has no copy.
 * Post-wait (slowmode) and gate badge are feed-only, as before.
 * Batch D: the label is human — "Wait between posts" — the
 * word slowmode stays in the API/action name only.
 */
export function CategoryManager({ kind, notify }: {
  kind: CategoryKind;
  notify: (msg: string) => void;
}) {
  const copy = CATEGORY_COPY[kind];
  // Batch N: null = not loaded yet; empty is a loaded answer,
  // never the pre-load or error state.
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [search, setSearch] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [renaming, setRenaming] = useState("");
  const [renameLabel, setRenameLabel] = useState("");
  const [deleting, setDeleting] = useState("");
  const [error, setError] = useState("");
  const loadCategories = useCallback(() => {
    setError("");
    void call<Category[]>("categories", { action: "list", kind }).then(setCategories)
      .catch(() => setError("Could not load categories."));
  }, [kind]);
  useEffect(() => { loadCategories(); }, [loadCategories]);
  const create = () => {
    if (!newLabel.trim()) return;
    void call<Category[]>("categories", { action: "create", label: newLabel, kind })
      .then((rows) => { setCategories(rows); setNewLabel(""); notify(kind === "feed" ? "Category added." : "Topic added."); })
      .catch(() => setError("Could not add category."));
  };
  return (
    <Card>
      <SectionHeader title={<>{copy.title}{categories && <span className={mutedClass}> ({formatNumber(categories.length)})</span>}</>} />
      {error && <ErrorAlert>{error}{" "}
        <Button type="button" variant="outline" size="sm" onClick={loadCategories}>Retry</Button>
      </ErrorAlert>}
      <p className={mutedClass}>{kind === "feed"
        ? "Audience/level/read-only: Access tab."
        : "Labels only — topics never gate access."}</p>
      <div className={filtersClass}>
        <Label htmlFor={`cat-${kind}-search`}>Search</Label>
        <Input id={`cat-${kind}-search`} placeholder="Search" value={search} className="min-w-48 flex-1"
          onChange={(e) => setSearch(e.target.value)} />
        <Label htmlFor={`cat-${kind}-new`}>New {copy.noun}</Label>
        <Input id={`cat-${kind}-new`} placeholder={`New ${copy.noun}`} value={newLabel} maxLength={60} className="min-w-48 flex-1"
          onChange={(e) => setNewLabel(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") create(); }} />
        <Button type="button" variant="outline" size="sm" disabled={!categories || !newLabel.trim()} onClick={create}>
          Add {copy.noun}</Button>
      </div>
      {categories === null && !error && <Skeleton label={`Loading ${copy.title.toLowerCase()}…`} />}
      {categories !== null && categories.length === 0 && !error && <EmptyState>No {copy.noun === "category" ? "categories" : "topics"} yet.</EmptyState>}
      {(categories ?? [])
        .filter((c) => c.label.toLowerCase().includes(search.trim().toLowerCase()))
        .map((c) => {
          const idx = (categories ?? []).findIndex((x) => x.id === c.id);
          const move = (direction: "up" | "down") =>
            void call<Category[]>("categories", { action: "reorder", id: c.id, direction })
              .then(setCategories).catch(() => setError("Could not reorder."));
          return (
            <Row key={c.id}
              title={renaming === c.id ? (
                <span className={inlineEditClass}>
                  <Input aria-label="Category name" value={renameLabel} maxLength={60} autoFocus className="min-w-40 flex-1"
                    onChange={(e) => setRenameLabel(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Escape") setRenaming(""); }} />
                  <Button type="button" variant="outline" size="sm" disabled={!renameLabel.trim()} onClick={() => {
                    void call<Category[]>("categories", { action: "rename", id: c.id, label: renameLabel.trim() })
                      .then((rows) => { setCategories(rows); setRenaming(""); notify("Category renamed."); })
                      .catch((e) => setError(e instanceof Error ? e.message : "Rename failed."));
                  }}>Save</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setRenaming("")}>Cancel</Button>
                </span>
              ) : c.label}
              badges={<>
                <Badge variant="muted">{formatNumber(c.post_count ?? 0)} {copy.unit}</Badge>
                {kind === "feed" && (
                  <Badge variant="neutral">{({ free: "Free", member: "Members", premium: TIER_LABELS.premium, vip: TIER_LABELS.vip } as Record<string, string>)[c.gate_tier ?? "free"] ?? "Free"}{(c.gate_level ?? 0) > 0 ? ` · Level ${c.gate_level}` : ""}{c.gate_read_only ? " · Read-only" : ""}</Badge>
                )}
              </>}
              meta={<>/{c.slug}</>}
              actions={<>
                <Button type="button" variant="ghost" size="sm" aria-label={`Move ${c.label} up`} disabled={idx <= 0}
                  onClick={() => move("up")}><ArrowUp aria-hidden="true" className="size-4" /></Button>
                <Button type="button" variant="ghost" size="sm" aria-label={`Move ${c.label} down`} disabled={idx >= (categories?.length ?? 0) - 1}
                  onClick={() => move("down")}><ArrowDown aria-hidden="true" className="size-4" /></Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => { setRenaming(c.id); setRenameLabel(c.label); }}>Rename</Button>
                {kind === "feed" && (
                  <NativeSelect aria-label={`Wait between posts in ${c.label}`} value={String(c.slowmode_seconds ?? 0)}
                    onChange={(e) => void call<Category[]>("categories", { action: "slowmode", id: c.id, slowmode_seconds: Number(e.target.value) })
                      .then((rows) => { setCategories(rows); notify("Post wait saved."); })
                      .catch(() => setError("Could not save the post wait."))}>
                    <option value="0">No wait between posts</option>
                    <option value="60">Wait 1 minute between posts</option>
                    <option value="300">Wait 5 minutes between posts</option>
                    <option value="900">Wait 15 minutes between posts</option>
                    <option value="3600">Wait 1 hour between posts</option>
                  </NativeSelect>
                )}
                <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={deleting === c.id} onClick={async () => {
                  const n = c.post_count ?? 0;
                  if (!(await confirmDialog({ title: `Delete ${copy.noun} "${c.label}"?`, body: n > 0 ? (kind === "feed" ? `${n} post${n === 1 ? "" : "s"} in it become uncategorized.` : `${n} ${kind}${n === 1 ? "" : "s"} lose this topic.`) + " This cannot be undone." : "This cannot be undone.", confirmLabel: `Delete ${copy.noun}`, danger: true }))) return;
                  setDeleting(c.id);
                  try {
                    setCategories(await call<Category[]>("categories", { action: "delete", id: c.id }));
                    notify("Category deleted.");
                  } catch { setError("Could not delete category."); } finally { setDeleting(""); }
                }}>Delete</Button>
              </>}
            />
          );
        })}
    </Card>
  );
}

/** Section switch inside a window or Settings (Fase 3D): a toggle
 *  group, not APG tabs — the content below stays caller-owned and
 *  is not a tabpanel, so aria-pressed is the honest state. One
 *  section is always on: deselecting the active item is ignored. */
export function WindowTabs({ tabs, active, onChange, className }: {
  tabs: [string, string][];
  active: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  return (
    <ToggleGroup
      type="single"
      value={active}
      onValueChange={(id) => { if (id) onChange(id); }}
      aria-label="Sections"
      className={cn(
        "mb-4 h-auto max-w-full flex-wrap justify-start gap-1 rounded-lg bg-muted p-1 text-muted-foreground",
        className,
      )}
    >
      {tabs.map(([id, label]) => (
        <ToggleGroupItem
          key={id}
          value={id}
          className="min-h-11 whitespace-nowrap px-3 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow"
        >
          {label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
