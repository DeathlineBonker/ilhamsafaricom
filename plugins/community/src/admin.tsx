// Community Manage shell (embedded in /community/sdq/manage): tabs + URL state (#tab or #tab/<selection>,
// pushState so Back works) + dirty guard on tab switch. English only.
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { call } from "./admin/api";
import { css } from "./admin/styles";
import { useConfirm } from "./admin/ui";
// Lazy tabs: Overview no longer pays for Classroom+Tiptap bundle upfront;
// each tab chunk loads on first visit (keep-alive after that).
const OverviewTab = lazy(() => import("./admin/OverviewTab").then((m) => ({ default: m.OverviewTab })));
const MembersTab = lazy(() => import("./admin/MembersTab").then((m) => ({ default: m.MembersTab })));
const ClassroomTab = lazy(() => import("./admin/ClassroomTab").then((m) => ({ default: m.ClassroomTab })));
const EventsTab = lazy(() => import("./admin/EventsTab").then((m) => ({ default: m.EventsTab })));
const QuestsTab = lazy(() => import("./admin/QuestsTab").then((m) => ({ default: m.QuestsTab })));
const PlansTab = lazy(() => import("./admin/PlansTab").then((m) => ({ default: m.PlansTab })));
const SettingsTab = lazy(() => import("./admin/SettingsTab").then((m) => ({ default: m.SettingsTab })));
import type { CommunitySummary } from "./rules";
import { COMMUNITY_PATH } from "./constants";

const TABS = [
  ["overview", "Overview"],
  ["members", "Members"],
  ["classroom", "Classroom"],
  ["events", "Events"],
  ["quests", "Quests"],
  ["plans", "Plans & Invites"],
  ["settings", "Settings"],
] as const;

function parseHash(): { tab: string; selection: string; params: string } {
  const [path, params = ""] = window.location.hash.replace("#", "").split("?");
  const [tab, ...rest] = path.split("/");
  return {
    tab: TABS.some(([id]) => id === tab) ? tab : "overview",
    selection: rest.join("/"),
    params,
  };
}

export function CommunityAdmin() {
  const [route, setRoute] = useState(parseHash);
  const [summary, setSummary] = useState<CommunitySummary | null>(null);
  // Role-aware tabs (audit M17): summary needs plugins:manage; an Editor
  // moderator only has comments:moderate, so probe and show Overview only.
  const [moderatorOnly, setModeratorOnly] = useState(false);
  const [toast, setToast] = useState("");
  // Keep-alive (Stage 8 perf): visited tabs stay mounted (hidden) so
  // switching back never refetches. Per-tab selection/params are kept so a
  // hidden tab never receives another tab's selection.
  const [visited, setVisited] = useState<Set<string>>(() => new Set([route.tab]));
  const tabState = useRef<Record<string, { selection: string; params: string }>>({});
  tabState.current[route.tab] = { selection: route.selection, params: route.params };
  useEffect(() => {
    setVisited((prev) => (prev.has(route.tab) ? prev : new Set(prev).add(route.tab)));
  }, [route.tab]);
  const dirtyRef = useRef(false);
  const routeRef = useRef(route);
  routeRef.current = route;
  const [dialog, ask] = useConfirm();
  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(""), 3200);
  };
  const onDirtyChange = (dirty: boolean) => { dirtyRef.current = dirty; };

  const navigate = (tab: string, selection = "") => {
    const params = tab === route.tab ? route.params : "";
    window.history.pushState(null, "", `#${tab}${selection ? `/${selection}` : ""}${params ? `?${params}` : ""}`);
    setRoute({ tab, selection, params });
  };
  const setTab = async (id: string) => {
    if (id === route.tab) return;
    if (dirtyRef.current && !(await ask({
      title: "Discard unsaved changes?",
      body: "You have unsaved edits in this tab. Switching tabs will lose them.",
      confirmLabel: "Discard changes", danger: true,
    }))) return;
    dirtyRef.current = false;
    navigate(id);
  };
  const onSelect = (selection: string) => navigate(route.tab, selection);

  useEffect(() => {
    const onHash = async () => {
      const next = parseHash();
      if (dirtyRef.current && !(await ask({
        title: "Discard unsaved changes?",
        body: "You have unsaved edits in this window. Leaving will lose them.",
        confirmLabel: "Discard changes", danger: true,
      }))) {
        // Stay: restore the hash we were on without adding history.
        window.history.pushState(null, "", `#${routeRef.current.tab}${routeRef.current.selection ? `/${routeRef.current.selection}` : ""}${routeRef.current.params ? `?${routeRef.current.params}` : ""}`);
        return;
      }
      dirtyRef.current = false;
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
        if (routeRef.current.tab !== "overview") navigate("overview");
      } catch { /* no access at all; tabs will surface the error */ }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const slug = summary?.community.slug ?? "sdq";
  const tabProps = { notify, onDirtyChange };
  return (
    <div className="cm-root">
      <style>{css}</style>
      {dialog}
      <h1>Community</h1>
      <p className="cm-muted">
        {summary ? (
          <>
            {summary.member_count} member{summary.member_count === 1 ? "" : "s"} ·{" "}
            <a href={`/community/${slug}`} target="_blank" rel="noreferrer">
              /community/{slug} ↗
            </a>{" "}
            (slug locked at setup)
          </>
        ) : "Loading…"}
      </p>
      <p className="cm-quicklinks">
        <a href={`/community/${slug}`} target="_blank" rel="noreferrer">View community ↗</a>
        <a href={`/community/${slug}/classroom`} target="_blank" rel="noreferrer">Classroom ↗</a>
        <a href={`/community/${slug}/calendar`} target="_blank" rel="noreferrer">Calendar ↗</a>
        <a href={`/community/${slug}/members`} target="_blank" rel="noreferrer">Members ↗</a>
        <a href={`/community/${slug}/quests`} target="_blank" rel="noreferrer">Quests ↗</a>
        <a href={`/community/${slug}/leaderboard`} target="_blank" rel="noreferrer">Leaderboards ↗</a>
        <a href={`/community/${slug}/plans`} target="_blank" rel="noreferrer">Plans ↗</a>
        <a href={`/community/${slug}/about`} target="_blank" rel="noreferrer">About ↗</a>
      </p>
      {toast && <p className="cm-toast" role="status">{toast}</p>}
      <div className="cm-tabs" role="tablist">
        {TABS.filter(([id]) => !moderatorOnly || id === "overview").map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={route.tab === id}
            className={route.tab === id ? "cm-tab--on" : ""}
            onClick={() => void setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <Suspense fallback={<p className="cm-muted">Loading…</p>}>
      {visited.has("overview") && (
        <div hidden={route.tab !== "overview"}>
          <OverviewTab notify={notify} moderatorOnly={moderatorOnly}
            onNavigate={(tab, selection = "") => { dirtyRef.current = false; navigate(tab, selection); }} />
        </div>
      )}
      {visited.has("members") && (
        <div hidden={route.tab !== "members"}>
          <MembersTab {...tabProps}
            selection={tabState.current.members?.selection ?? ""} onSelect={onSelect} />
        </div>
      )}
      {visited.has("classroom") && (
        <div hidden={route.tab !== "classroom"}>
          <ClassroomTab {...tabProps}
            selection={tabState.current.classroom?.selection ?? ""} onSelect={onSelect} />
        </div>
      )}
      {visited.has("events") && (
        <div hidden={route.tab !== "events"}>
          <EventsTab {...tabProps}
            selection={tabState.current.events?.selection ?? ""} onSelect={onSelect} />
        </div>
      )}
      {visited.has("quests") && (
        <div hidden={route.tab !== "quests"}>
          <QuestsTab {...tabProps}
            selection={tabState.current.quests?.selection ?? ""} onSelect={onSelect} />
        </div>
      )}
      {visited.has("plans") && (
        <div hidden={route.tab !== "plans"}>
          <PlansTab {...tabProps} params={tabState.current.plans?.params ?? ""} />
        </div>
      )}
      {visited.has("settings") && (
        <div hidden={route.tab !== "settings"}>
          <SettingsTab {...tabProps} summary={summary} />
        </div>
      )}
      </Suspense>
    </div>
  );
}

// Slice 6: the CMS dashboard page is now only a signpost. Daily operations
// live in the community Manage tab; CommunityAdmin stays exported because
// /community/sdq/manage embeds it as an island.
export function CommunityDashboardNotice() {
  return (
    <div style={{ maxWidth: 560, margin: "48px auto", padding: "0 20px", fontFamily: "inherit" }}>
      <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>Community</h1>
      <p style={{ lineHeight: 1.6, opacity: 0.8 }}>
        The community is managed inside the community itself — members, classroom,
        calendar, quests, plans, moderation, and settings all live in one place.
      </p>
      <p style={{ marginTop: 20 }}>
        <a href={`${COMMUNITY_PATH}/manage`}
          style={{ display: "inline-block", padding: "11px 22px", borderRadius: 999,
            background: "#f5c518", color: "#1c1a18", fontWeight: 700, textDecoration: "none" }}>
          Manage in community
        </a>
      </p>
      <p style={{ lineHeight: 1.6, opacity: 0.65, fontSize: 14 }}>
        Secrets and technical settings stay in this dashboard: Mailketing and
        Payment have their own plugin pages.
      </p>
    </div>
  );
}

export const pages = { "/community": CommunityDashboardNotice };
