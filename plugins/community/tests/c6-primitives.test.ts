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
    for (const z of ["--cm-z-sticky:30", "--cm-z-menu:40", "--cm-z-popover:50", "--cm-z-toast:60"]) {
      expect(layout).toContain(z);
    }
  });

  test(".empty opacity is global; only calendar keeps its margin", () => {
    expect(layout).toContain(":global(.cm .empty){opacity:.65}");
    for (const p of ["index.astro", "members.astro", "leaderboard.astro", "quests.astro",
      "classroom/index.astro", "classroom/[course].astro"]) {
      expect(page(p)).not.toContain(".empty { opacity");
    }
    expect(page("calendar.astro")).toContain(".empty { margin: 18px 2px 4px; }");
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
