// Community Manage shell (embedded in COMMUNITY_PATH/manage): a separate
// workspace mode — grouped sidebar (not a second tab row under the member
// tabs) + URL state (#tab or #tab/<selection>, pushState so Back works) +
// dirty guard on tab switch. English only.
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Button } from "../../../src/components/ui/button";
import { call } from "./admin/api";
// Bundle (C15): the shell imports Badge/Skeleton/formatNumber from
// their light owners, never admin/window.tsx — importing the window
// owner pulled every Radix primitive into the first-load shell
// chunk (+23KB gzip). Tabs still compose through window.tsx.
import { Badge } from "../../../src/components/ui/badge";
import { Separator } from "../../../src/components/ui/separator";
import { Skeleton } from "../../../src/components/ui/skeleton";
import {
  CalendarDays, CreditCard, GraduationCap, KeyRound, LayoutDashboard,
  Settings, Target, Ticket, Users, type LucideIcon,
} from "lucide-react";
import { formatNumber } from "../../../src/lib/format";
import { confirmDialog } from "./confirm-dialog";
// Lazy tabs: Overview no longer pays for Classroom+Tiptap bundle upfront;
// each tab chunk loads on first visit (keep-alive after that).
const OverviewTab = lazy(() => import("./admin/OverviewTab").then((m) => ({ default: m.OverviewTab })));
const MembersTab = lazy(() => import("./admin/MembersTab").then((m) => ({ default: m.MembersTab })));
const ClassroomTab = lazy(() => import("./admin/ClassroomTab").then((m) => ({ default: m.ClassroomTab })));
const EventsTab = lazy(() => import("./admin/EventsTab").then((m) => ({ default: m.EventsTab })));
const QuestsTab = lazy(() => import("./admin/QuestsTab").then((m) => ({ default: m.QuestsTab })));
const PlansTab = lazy(() => import("./admin/PlansTab").then((m) => ({ default: m.PlansTab })));
const PaymentTab = lazy(() => import("./admin/PaymentTab").then((m) => ({ default: m.PaymentTab })));
const ResourcesTab = lazy(() => import("./admin/ResourcesTab").then((m) => ({ default: m.ResourcesTab })));
const SettingsTab = lazy(() => import("./admin/SettingsTab").then((m) => ({ default: m.SettingsTab })));
import type { CommunitySummary } from "./rules";
import { COMMUNITY_PATH } from "./constants";
import { MANAGE_TABS as TABS, visibleManageGroups } from "./manage-nav";
import { showToast } from "./toast";
import { stopMediaIn } from "./media/viewer";

// Sidebar pattern (shadcn SidebarGroupLabel/SidebarMenuButton shape,
// composed from the existing foundation — no sidebar primitive in
// src/components/ui, and never admin/window.tsx per bundle note
// above): group label = small muted non-button heading, item =
// icon + label button with a tegas active state. Icon keys are
// pure data from manage-nav; this map is the one key->component door.
const MANAGE_ICONS: Record<string, LucideIcon> = {
  "layout-dashboard": LayoutDashboard,
  users: Users,
  "graduation-cap": GraduationCap,
  "calendar-days": CalendarDays,
  target: Target,
  ticket: Ticket,
  "credit-card": CreditCard,
  "key-round": KeyRound,
  settings: Settings,
};

function parseHash(): { tab: string; selection: string; params: string } {
  const [path, params = ""] = window.location.hash.replace("#", "").split("?");
  const [tab, ...rest] = path.split("/");
  return {
    tab: TABS.some(([id]) => id === tab) ? tab : "overview",
    selection: rest.join("/"),
    params,
  };
}

export function CommunityAdmin(props: {
  communityName?: string;
  roleLabel?: string;
  pendingModeration?: number;
  pendingQuests?: number;
} = {}) {
  const [route, setRoute] = useState(parseHash);
  const [summary, setSummary] = useState<CommunitySummary | null>(null);
  // Capability truth from server (summary.capabilities, admin-team.ts
  // capabilitiesFor): every show/hide decision below reads these
  // answers, never role flags or role math in the browser.
  // canSetGate/canPaymentRefund/canCashierSettings are owner-only rows.
  const isOwner = summary?.decisions?.is_owner === true;
  // Owner/admin set = canExportPii row (moderator assignment + export).
  const isAdmin = summary?.decisions?.is_admin === true;
  const canExport = summary?.decisions?.can_export === true;
  // Assigned moderator without staff capabilities (canViewGates is the
  // staff+ row): Overview queue + Members only.
  const assignedModerator = summary?.decisions?.assigned_moderator === true;
  // Role-aware tabs (audit M17): summary needs plugins:manage; an Editor
  // moderator only has comments:moderate, so probe and show Overview only.
  const [moderatorOnly, setModeratorOnly] = useState(false);
  // Batch N: role is unknown until summary (or the moderator probe)
  // answers. Before that no tab list and no tab mounts — a deep link
  // to a forbidden tab must not mount it while role is in flight.
  const [accessDenied, setAccessDenied] = useState(false);
  const roleKnown = summary !== null || moderatorOnly || accessDenied;
  // Keep-alive (Stage 8 perf): visited tabs stay mounted (hidden);
  // Batch N passes active so a returning tab refetches its data
  // instead of showing stale state. Per-tab selection/params are kept so a
  // hidden tab never receives another tab's selection.
  const [visited, setVisited] = useState<Set<string>>(() => new Set());
  const tabState = useRef<Record<string, { selection: string; params: string }>>({});
  tabState.current[route.tab] = { selection: route.selection, params: route.params };
  const dirtyRef = useRef(false);
  const routeRef = useRef(route);
  routeRef.current = route;
  const ask = confirmDialog;
  // One toast implementation (toast.ts, shared with member surfaces):
  // popover top layer so confirmations paint above an open dialog.
  const notify = (msg: string) => showToast(msg);
  const onDirtyChange = (dirty: boolean) => { dirtyRef.current = dirty; };

  // Keep-alive tabs hide instead of unmounting, so leaving a tab
  // must stop its media through the one lifecycle door — a preview
  // video in the hidden panel would otherwise keep sounding.
  const stopPanelMedia = (tab: string) => {
    const panel = document.querySelector<HTMLElement>(`[data-manage-panel="${tab}"]`);
    if (panel) stopMediaIn(panel);
  };
  const navigate = (tab: string, selection = "") => {
    if (tab !== route.tab) stopPanelMedia(route.tab);
    const params = tab === route.tab ? route.params : "";
    window.history.pushState(null, "", `#${tab}${selection ? `/${selection}` : ""}${params ? `?${params}` : ""}`);
    setRoute({ tab, selection, params });
  };
  const setTab = async (id: string) => {
    if (id === route.tab) return;
    if (dirtyRef.current && !(await ask({
      title: "Discard unsaved changes?",
      body: "Unsaved edits will be lost.",
      confirmLabel: "Discard changes", danger: true,
    }))) return;
    dirtyRef.current = false;
    navigate(id);
  };
  const onSelect = (selection: string) => navigate(route.tab, selection);

  // Fase 2 satu overlay: announce every ACCEPTED tab change (after
  // the dirty guard, sidebar and Back alike) so admin/window.tsx
  // parks panels/windows/menus opened in the tab being left —
  // portal content must never float over another tab. The event
  // name is window.tsx's MANAGE_TAB_EVENT; the shell cannot import
  // that owner (bundle note above), so the literal lives here once.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("manage:tab-change", { detail: route.tab }));
  }, [route.tab]);

  useEffect(() => {
    const onHash = async () => {
      const next = parseHash();
      if (dirtyRef.current && !(await ask({
        title: "Discard unsaved changes?",
        body: "Unsaved edits will be lost.",
        confirmLabel: "Discard changes", danger: true,
      }))) {
        // Stay: restore the hash we were on without adding history.
        window.history.pushState(null, "", `#${routeRef.current.tab}${routeRef.current.selection ? `/${routeRef.current.selection}` : ""}${routeRef.current.params ? `?${routeRef.current.params}` : ""}`);
        return;
      }
      dirtyRef.current = false;
      if (next.tab !== routeRef.current.tab) {
        const panel = document.querySelector<HTMLElement>(
          `[data-manage-panel="${routeRef.current.tab}"]`);
        if (panel) stopMediaIn(panel);
      }
      setRoute(next);
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void call<CommunitySummary>("summary", {}).then(setSummary).catch(async () => {
      try {
        await call("moderation", { page: 1 });
        setModeratorOnly(true);
      } catch { setAccessDenied(true); }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const slug = summary?.community.slug ?? "sdq";
  const tabProps = { notify, onDirtyChange };
  // Classroom manager = Editor (40)+: hide the tab when the server
  // capability says no (summary loaded); the route also 403s.
  const canClassroom = summary?.capabilities?.canManageClassroom;
  // Payment desk = team (staff+); hide when server capability says no.
  const canPaymentDesk = summary?.capabilities?.canPaymentDesk;
  // One allowed-tab answer from server capabilities/decisions,
  // shared by the sidebar, deep-link redirect and mount gate.
  const tabAllowed = (id: string) => !roleKnown || accessDenied ? false
    : moderatorOnly ? id === "overview"
    : assignedModerator ? (id === "overview" || id === "members")
    : (id === "classroom" || id === "events") ? canClassroom !== false
    : id === "payment" ? canPaymentDesk !== false
    : true;
  const routeAllowed = tabAllowed(route.tab);
  useEffect(() => {
    if (!roleKnown || accessDenied) return;
    if (!tabAllowed(routeRef.current.tab)) { navigate("overview"); return; }
    setVisited((prev) => (prev.has(routeRef.current.tab)
      ? prev : new Set(prev).add(routeRef.current.tab)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roleKnown, accessDenied, summary, moderatorOnly, route.tab]);
  const groups = roleKnown && !accessDenied
    ? visibleManageGroups(tabAllowed) : [];
  const badgeFor = (id: string) =>
    id === "overview" ? (props.pendingModeration ?? 0)
    : id === "quests" ? (props.pendingQuests ?? 0) : 0;
  return (
    <div className="mx-auto w-full max-w-[1440px] overflow-x-clip px-4 pb-16 pt-1 text-[15px] leading-normal sm:px-6">
      <header className="flex flex-col gap-2 pb-6">
        <Button asChild variant="ghost" size="sm" className="self-start">
          <a href={COMMUNITY_PATH}>← Community</a>
        </Button>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">
            {props.communityName ?? summary?.community.name ?? "Community"}
          </h1>
          {props.roleLabel && (
            <Badge variant="outline"
              className="border-transparent bg-primary font-medium text-primary-foreground">
              {props.roleLabel}
            </Badge>
          )}
        </div>
      </header>
      <div className="grid gap-8 md:grid-cols-[180px_minmax(0,1fr)] lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav
        aria-label="Manage"
        className="flex gap-4 overflow-x-auto pb-1 md:sticky md:top-[calc(env(safe-area-inset-top)+16px)] md:max-h-[calc(100dvh-env(safe-area-inset-top)-32px)] md:flex-col md:overflow-x-visible md:overflow-y-auto md:pb-0"
      >
        {!roleKnown && (
          <div role="status" aria-label="Loading your role…" className="w-full space-y-2 py-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-4/5" />
            <Skeleton className="h-9 w-3/5" />
          </div>
        )}
        {groups.map((group, groupIndex) => (
          <div className="flex shrink-0 flex-col gap-1" key={group.items[0].id}>
            {groupIndex > 0 && (
              <Separator aria-hidden="true" className="mx-3 my-2 hidden w-auto md:block" />
            )}
            {group.label && (
              <p aria-hidden="true" className="hidden select-none px-3 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground/70 md:block">
                {group.label}
              </p>
            )}
            <div className="flex gap-1 md:flex-col">
              {group.items.map(({ id, label, icon }) => {
                const Icon = MANAGE_ICONS[icon];
                const active = route.tab === id;
                return (
                <button
                  key={id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  data-active={active}
                  className={`relative flex min-h-11 shrink-0 items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:w-full ${
                    active
                      ? "bg-accent font-semibold text-accent-foreground"
                      : "font-medium text-muted-foreground"
                  }`}
                  onClick={() => void setTab(id)}
                >
                  {active && (
                    <span aria-hidden="true" className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-primary" />
                  )}
                  {Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}
                  <span className="flex-1">{label}</span>
                  {badgeFor(id) > 0 && (
                    <Badge variant="outline" aria-label={`${formatNumber(badgeFor(id))} waiting`}
                      className="border-transparent bg-[var(--color-highlight)] font-medium text-[var(--color-on-highlight)]">
                      {formatNumber(badgeFor(id))}
                    </Badge>
                  )}
                </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
      <div className="min-w-0">
      {!roleKnown && (
        <div role="status" aria-label="Loading Manage…" className="w-full space-y-3 py-7">
          <Skeleton className="h-5 w-2/5" />
          <Skeleton className="h-[120px] w-full rounded-xl border" />
        </div>
      )}
      {accessDenied && (
        <p role="alert" className="py-7 text-sm text-muted-foreground">
          Manage is for the team and moderators only.
        </p>
      )}
      {routeAllowed && <Suspense fallback={(
        <div role="status" aria-label="Loading tab…" className="w-full space-y-3 py-7">
          <Skeleton className="h-5 w-2/5" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-3/5" />
          <Skeleton className="h-[120px] w-full rounded-xl border" />
        </div>
      )}>
      {visited.has("overview") && tabAllowed("overview") && (
        <div hidden={route.tab !== "overview"} data-manage-panel="overview">
          <OverviewTab notify={notify} active={route.tab === "overview"} moderatorOnly={moderatorOnly || assignedModerator}
            onNavigate={(tab, selection = "") => { dirtyRef.current = false; navigate(tab, selection); }} />
        </div>
      )}
      {visited.has("members") && tabAllowed("members") && (
        <div hidden={route.tab !== "members"} data-manage-panel="members">
          <MembersTab {...tabProps} active={route.tab === "members"} isOwner={isOwner} isAdmin={isAdmin} canExport={canExport} canBanPermanent={summary?.capabilities?.canBanPermanent === true}
            selection={tabState.current.members?.selection ?? ""} onSelect={onSelect} />
        </div>
      )}
      {visited.has("classroom") && tabAllowed("classroom") && (
        <div hidden={route.tab !== "classroom"} data-manage-panel="classroom">
          <ClassroomTab {...tabProps} active={route.tab === "classroom"} isOwner={isOwner}
            selection={tabState.current.classroom?.selection ?? ""} onSelect={onSelect} />
        </div>
      )}
      {visited.has("events") && tabAllowed("events") && (
        <div hidden={route.tab !== "events"} data-manage-panel="events">
          <EventsTab {...tabProps} isOwner={isOwner}
            selection={tabState.current.events?.selection ?? ""} onSelect={onSelect} />
        </div>
      )}
      {visited.has("quests") && tabAllowed("quests") && (
        <div hidden={route.tab !== "quests"} data-manage-panel="quests">
          <QuestsTab {...tabProps} active={route.tab === "quests"} isOwner={isOwner} canManageQuests={summary?.capabilities?.canManageQuests !== false}
            selection={tabState.current.quests?.selection ?? ""} onSelect={onSelect} />
        </div>
      )}
      {visited.has("plans") && tabAllowed("plans") && (
        <div hidden={route.tab !== "plans"} data-manage-panel="plans">
          <PlansTab {...tabProps} isOwner={isOwner} params={tabState.current.plans?.params ?? ""} />
        </div>
      )}
      {visited.has("payment") && tabAllowed("payment") && (
        <div hidden={route.tab !== "payment"} data-manage-panel="payment">
          <PaymentTab {...tabProps} isOwner={isOwner} />
        </div>
      )}
      {visited.has("access") && tabAllowed("access") && (
        <div hidden={route.tab !== "access"} data-manage-panel="access">
          <ResourcesTab {...tabProps} isOwner={isOwner} />
        </div>
      )}
      {visited.has("settings") && tabAllowed("settings") && (
        <div hidden={route.tab !== "settings"} data-manage-panel="settings">
          <SettingsTab {...tabProps} active={route.tab === "settings"} summary={summary} />
        </div>
      )}
      </Suspense>}
      </div>
      </div>
    </div>
  );
}

// Slice 6: the CMS dashboard page is now only a signpost. Daily operations
// live in the community Manage tab; CommunityAdmin stays exported because
// COMMUNITY_PATH/manage embeds it as an island.
export function CommunityDashboardNotice() {
  return (
    <div style={{ maxWidth: 560, margin: "48px auto", padding: "0 20px", fontFamily: "inherit" }}>
      <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>Community</h1>
      <p style={{ lineHeight: 1.6, opacity: 0.8 }}>
        Members, classroom, calendar, quests, plans, moderation, settings —
        managed inside the community.
      </p>
      <p style={{ marginTop: 20 }}>
        <a href={`${COMMUNITY_PATH}/manage`}
          style={{ display: "inline-block", padding: "11px 22px", borderRadius: 999,
            background: "var(--color-highlight)", color: "#1c1a18", fontWeight: 700, textDecoration: "none" }}>
          Manage in community
        </a>
      </p>
      <p style={{ lineHeight: 1.6, opacity: 0.65, fontSize: 14 }}>
        Secrets stay here: Mailketing and Payment plugin pages.
      </p>
    </div>
  );
}

export const pages = { "/community": CommunityDashboardNotice };
