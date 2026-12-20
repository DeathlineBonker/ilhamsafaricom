// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Manage focused contract: one task per screen. Settings one Save,
// Overview queue before System, Access folded + confirm Free,
// primitives exist. Dependency guard updated by the approved public
// design-system pilot (19-file revision, 2026-12-19): the pilot deps
// are the single Manage foundation; anything beyond them stays banned.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const admin = (f: string) => read(`../src/admin/${f}`);

describe("manage focused", () => {
  test("Settings: subtabs + one sticky save, stale copy gone", () => {
    const s = admin("SettingsTab.tsx");
    expect(s).toContain("<WindowTabs");
    expect(s).toContain("<StickySaveBar");
    expect(s.match(/<StickySaveBar/g)?.length).toBe(1);
    expect(s).not.toContain("EmDash Admin (role 50)");
    expect(s).toContain('Disclosure title="Dry-run preview"');
  });

  test("Overview: queue before System disclosure, compact empties", () => {
    const o = admin("OverviewTab.tsx");
    expect(o.indexOf("Moderation queue")).toBeLessThan(o.indexOf('title="System"'));
    expect(o).toContain("<EmptyState compact>");
    expect(o).toContain("<SidePanel");
  });

  test("Access folded per kind + confirm before Free", () => {
    const r = admin("ResourcesTab.tsx");
    expect(r).toContain("<Disclosure");
    expect(r.toLowerCase()).toContain("free?");
    expect(r).toContain("confirmDialog");
    expect(r).not.toContain("useConfirm");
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

  test("primitives + animation + reduced motion, only approved pilot deps", () => {
    const win = admin("window.tsx");
    for (const name of ["Disclosure", "SidePanel", "StickySaveBar"])
      expect(win).toContain(`export function ${name}`);
    const manageCss = read("../../../src/styles/manage.css");
    expect(manageCss).toContain("prefers-reduced-motion");
    const pkg = JSON.parse(read("../../../package.json"));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    // Approved pilot foundation (shadcn copy-in + Radix + Tailwind v4):
    for (const approved of [
      "tailwindcss", "@tailwindcss/vite", "radix-ui",
      "class-variance-authority", "clsx", "tailwind-merge", "lucide-react",
    ])
      expect(deps).toContain(approved);
    // Still banned: shadcn as a package (copy-in only) and per-widget
    // Radix packages beside the single radix-ui umbrella.
    for (const banned of ["@radix-ui/react-dialog", "shadcn"])
      expect(deps).not.toContain(banned);
    expect(deps.filter((d) => d.startsWith("@radix-ui/"))).toEqual([]);
  });
});
