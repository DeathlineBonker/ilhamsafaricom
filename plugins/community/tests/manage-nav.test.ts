// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { MANAGE_TABS, manageRoleLabel, visibleManageGroups } from "../src/manage-nav";

describe("manage sidebar groups", () => {
  test("every tab appears in exactly one group, hash ids unchanged", () => {
    const grouped = visibleManageGroups(() => true).flatMap((g) => g.items.map((i) => i.id));
    expect([...grouped].sort()).toEqual(MANAGE_TABS.map(([id]) => id).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  test("category moderator: Today + People only, no empty groups", () => {
    const groups = visibleManageGroups((id) => id === "overview" || id === "members");
    expect(groups.map((g) => g.label)).toEqual(["Today", "People"]);
  });

  test("moderator-only editor: Overview alone", () => {
    const groups = visibleManageGroups((id) => id === "overview");
    expect(groups).toEqual([{ label: "Today", items: [{ id: "overview", label: "Overview" }] }]);
  });
});

describe("manage role label", () => {
  test("owner > admin > staff > moderator", () => {
    expect(manageRoleLabel({ isOwner: true, role: 50, moderatorCategories: [] })).toBe("Owner");
    expect(manageRoleLabel({ isOwner: false, role: 50, moderatorCategories: [] })).toBe("Admin");
    expect(manageRoleLabel({ isOwner: false, role: 40, moderatorCategories: [] })).toBe("Editor");
    expect(manageRoleLabel({ isOwner: false, role: 30, moderatorCategories: [] })).toBe("Staff");
    expect(manageRoleLabel({ isOwner: false, role: 20, moderatorCategories: [] })).toBe("Staff");
  });

  test("category moderator shows scope", () => {
    expect(manageRoleLabel({
      isOwner: false, role: 10, moderatorCategories: ["c1"],
      categoryLabels: ["General discussion"],
    })).toBe("Moderator — General discussion");
    expect(manageRoleLabel({ isOwner: false, role: 10, moderatorCategories: [""] }))
      .toBe("Moderator — all categories");
    expect(manageRoleLabel({ isOwner: false, role: 10, moderatorCategories: ["a", "b"] }))
      .toBe("Moderator — 2 categories");
  });
});
