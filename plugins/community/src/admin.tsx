// Community dashboard shell (Admin Depth C): tabs only; each tab is its own
// component that loads its own data when opened. English only.
import { useEffect, useState } from "react";
import { call } from "./admin/api";
import { css } from "./admin/styles";
import { OverviewTab } from "./admin/OverviewTab";
import { MembersTab } from "./admin/MembersTab";
import { ClassroomTab } from "./admin/ClassroomTab";
import { PlansTab } from "./admin/PlansTab";
import { SettingsTab } from "./admin/SettingsTab";
import type { CommunitySummary } from "./rules";

const TABS = [
  ["overview", "Overview"],
  ["members", "Members"],
  ["classroom", "Classroom"],
  ["plans", "Plans & Invites"],
  ["settings", "Settings"],
] as const;

function CommunityAdmin() {
  const [tab, setTab] = useState<string>("overview");
  const [summary, setSummary] = useState<CommunitySummary | null>(null);
  const [toast, setToast] = useState("");
  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(""), 3200);
  };

  useEffect(() => {
    void call<CommunitySummary>("summary", {}).then(setSummary).catch(() => undefined);
  }, []);

  return (
    <div className="cm-root">
      <style>{css}</style>
      <h1>Community</h1>
      <p className="cm-muted">
        {summary
          ? `${summary.member_count} member${summary.member_count === 1 ? "" : "s"} · /community/${summary.community.slug} (slug locked at setup)`
          : "Loading…"}
      </p>
      {toast && <p className="cm-toast">{toast}</p>}
      <div className="cm-tabs">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={tab === id ? "cm-tab--on" : ""}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "overview" && <OverviewTab notify={notify} />}
      {tab === "members" && <MembersTab notify={notify} />}
      {tab === "classroom" && <ClassroomTab notify={notify} />}
      {tab === "plans" && <PlansTab notify={notify} />}
      {tab === "settings" && <SettingsTab notify={notify} />}
    </div>
  );
}

export const pages = { "/community": CommunityAdmin };
