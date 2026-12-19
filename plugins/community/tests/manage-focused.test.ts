// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Manage focused contract: one task per screen. Settings one Save,
// Overview queue before System, Access folded + confirm Free,
// primitives exist, no new dependency.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const admin = (f: string) => read(`../src/admin/${f}`);

describe("manage focused", () => {
  test("Settings: subtabs + one sticky save, stale copy gone", () => {
    const s = admin("SettingsTab.tsx");
    expect(s).toContain('className="cm-settings-subtabs"');
    expect(s).toContain("<StickySaveBar");
    expect(s.match(/<StickySaveBar/g)?.length).toBe(1);
    expect(s).not.toContain("EmDash Admin (role 50)");
    expect(s).toContain('Disclosure title="Dry-run preview"');
  });

  test("Overview: queue before System disclosure, compact empties", () => {
    const o = admin("OverviewTab.tsx");
    expect(o.indexOf("Moderation queue")).toBeLessThan(o.indexOf('title="System"'));
    expect(o).toContain("cm-empty--compact");
    expect(o).toContain("<SidePanel");
  });

  test("Access folded per kind + confirm before Free", () => {
    const r = admin("ResourcesTab.tsx");
    expect(r).toContain("<Disclosure");
    expect(r.toLowerCase()).toContain("free?");
    expect(r).toContain("useConfirm");
  });

  test("Members/Quests detail in SidePanel, confirm role raise", () => {
    expect(admin("MembersTab.tsx")).toContain("<SidePanel");
    expect(admin("MembersTab.tsx")).toContain('title="Filters"');
    expect(admin("QuestsTab.tsx")).toContain("<SidePanel");
  });

  test("Plans one save model, Events more options, Classroom gate badge", () => {
    expect(admin("PlansTab.tsx")).not.toContain("Save offer");
    expect(admin("EventsTab.tsx")).toContain('title="More options"');
    expect(admin("ClassroomTab.tsx")).toContain("Change access");
  });

  test("primitives + animation + reduced motion, no new dependency", () => {
    const ui = admin("ui.tsx");
    for (const name of ["Disclosure", "SidePanel", "StickySaveBar"])
      expect(ui).toContain(`export function ${name}`);
    const styles = admin("styles.ts");
    expect(styles).toContain("--cm-anim:200ms");
    expect(styles).toContain("prefers-reduced-motion");
    const pkg = JSON.parse(read("../../../package.json"));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    for (const banned of ["tailwindcss", "@radix-ui/react-dialog", "shadcn"])
      expect(deps).not.toContain(banned);
  });
});
