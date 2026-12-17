// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const styles = read("../src/admin/styles.ts");
const page = (p: string) => read(`../../../src/pages/community/[slug]/${p}`);

describe("C6 safe core primitives", () => {
  test("canonical primitives + z tokens live once in CommunityLayout", () => {
    for (const cls of ["cm-btn", "cm-card", "cm-input", "cm-pill", "cm-empty"]) {
      expect(layout).toContain(`.cm .${cls}:not(.cm-root *)`);
    }
    for (const z of ["--cm-z-sticky:var(--z-sticky,30)", "--cm-z-menu:var(--z-menu,40)", "--cm-z-popover:var(--z-popover,50)", "--cm-z-toast:var(--z-toast,60)"]) {
      expect(layout).toContain(z);
    }
  });

  test(".cm-empty adopted everywhere; only calendar keeps its margin (D4)", () => {
    expect(layout).toContain(":global(.cm .cm-empty:not(.cm-root *)){opacity:.65}");
    expect(layout).not.toContain(":global(.cm .empty)");
    for (const p of ["index.astro", "members.astro", "leaderboard.astro", "quests.astro",
      "calendar.astro", "classroom/index.astro", "classroom/[course].astro"]) {
      expect(page(p)).not.toContain('class="empty"');
      expect(page(p)).toContain("cm-empty");
    }
    expect(page("calendar.astro")).toContain(".cm-empty { margin: 18px 2px 4px; }");
  });

  test("profile dialog base is not duplicated in index/members", () => {
    expect(layout).toContain(":global(dialog.profile){");
    for (const p of ["index.astro", "members.astro"]) {
      expect(page(p)).not.toContain(".profile { box-sizing");
      expect(page(p)).not.toContain(".profile::backdrop");
    }
  });

  test("admin --cm-* alias theme tokens where values are identical", () => {
    expect(styles).toContain("--cm-paper:var(--color-bg,");
    expect(styles).toContain("--cm-sage:var(--color-brand,");
    expect(styles).toContain("--cm-danger:#c0392b"); // differs from --color-danger, kept
  });
});
