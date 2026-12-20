// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { MANAGE_TABS, manageRoleLabel, visibleManageGroups } from "../src/manage-nav";

describe("manage sidebar groups", () => {
  test("every tab appears in exactly one group, hash ids unchanged", () => {
    const grouped = visibleManageGroups(() => true).flatMap((g) => g.items.map((i) => i.id));
    expect([...grouped].sort()).toEqual(MANAGE_TABS.map(([id]) => id).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  test("category moderator: Overview + Members only, in order, no empty groups", () => {
    const groups = visibleManageGroups((id) => id === "overview" || id === "members");
    expect(groups.flatMap((g) => g.items.map((i) => i.id))).toEqual(["overview", "members"]);
    expect(groups.every((g) => g.items.length > 0)).toBe(true);
  });

  test("moderator-only editor: Overview alone", () => {
    const groups = visibleManageGroups((id) => id === "overview");
    expect(groups.flatMap((g) => g.items.map((i) => i.id))).toEqual(["overview"]);
  });

  test("tab order is stable for a full-access role; one-item groups unlabelled", () => {
    const groups = visibleManageGroups(() => true);
    expect(groups.flatMap((g) => g.items.map((i) => i.id)))
      .toEqual(MANAGE_TABS.map(([id]) => id));
    for (const g of groups) if (g.items.length === 1) expect(g.label).toBe("");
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
