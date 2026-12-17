import { canRoleNumber } from "./capability";
// Manage mode navigation (Stage A+B refactor): grouped sidebar instead of
// a second tab row stacked under the member tabs. Pure data + helpers so
// grouping/visibility/role labelling are unit-tested without React.

export const MANAGE_TABS = [
  ["overview", "Overview"],
  ["members", "Members"],
  ["classroom", "Classroom"],
  ["events", "Events"],
  ["quests", "Quests"],
  ["plans", "Plans & Invites"],
  ["payment", "Payment"],
  ["access", "Access"],
  ["settings", "Settings"],
] as const;

export type ManageTabId = (typeof MANAGE_TABS)[number][0];

/** Sidebar groups: today's work, people, feed/value, money & access, system. */
export const MANAGE_GROUPS: { label: string; tabs: ManageTabId[] }[] = [
  { label: "Today", tabs: ["overview"] },
  { label: "People", tabs: ["members"] },
  { label: "Feed", tabs: ["classroom", "events", "quests"] },
  { label: "Money & access", tabs: ["plans", "payment", "access"] },
  { label: "System", tabs: ["settings"] },
];

const LABELS = new Map<string, string>(MANAGE_TABS.map(([id, label]) => [id, label]));

/** Groups with only the tabs this actor may see; empty groups dropped
 *  (a category moderator sees Today + People, no empty Feed/System). */
export function visibleManageGroups(visible: (id: ManageTabId) => boolean) {
  return MANAGE_GROUPS
    .map((group) => ({
      label: group.label,
      items: group.tabs
        .filter(visible)
        .map((id) => ({ id, label: LABELS.get(id) ?? id })),
    }))
    .filter((group) => group.items.length > 0);
}

/** Which hat the viewer is wearing in Manage, for the header identity. */
export function manageRoleLabel(opts: {
  isOwner: boolean;
  role: number;
  moderatorCategories: string[];
  categoryLabels?: string[];
}): string {
  if (opts.isOwner) return "Owner";
  // Hat label from the capability rows that define each tier:
  // exportPii = admin+, classroom.manage = editor+, gate.view = staff+.
  if (canRoleNumber(opts.role, "member.exportPii")) return "Admin";
  if (canRoleNumber(opts.role, "classroom.manage")) return "Editor";
  if (canRoleNumber(opts.role, "gate.view")) return "Staff";
  const labels = (opts.categoryLabels ?? []).filter(Boolean);
  if (labels.length > 0) return `Moderator — ${labels.join(", ")}`;
  if (opts.moderatorCategories.includes("")) return "Moderator — all categories";
  if (opts.moderatorCategories.length > 0)
    return `Moderator — ${opts.moderatorCategories.length} ${opts.moderatorCategories.length === 1 ? "category" : "categories"}`;
  return "Moderator";
}
