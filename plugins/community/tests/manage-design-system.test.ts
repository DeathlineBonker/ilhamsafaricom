// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Contract Manage design system publik (pilot Payment): shadcn/ui
// copy-in + Radix + Tailwind v4, Manage only. These guards keep the
// pilot from leaking into member surfaces or growing a second
// palette, and record the bundle budget the pilot was approved with
// (Manage JS gzip <= 60KB, CSS gzip <= 25KB, member zero addition —
// measured on build output at acceptance, not in this unit guard).
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const manageCss = read("../../../src/styles/manage.css");
const desk = read("../../payment/src/PaymentDesk.tsx");
const managePage = read("../../../src/pages/community/[slug]/manage.astro");
const astroConfig = read("../../../astro.config.mjs");
const pkg = JSON.parse(read("../../../package.json"));

describe("Manage design system pilot", () => {
  test("no global preflight; theme + utilities only, scoped sources", () => {
    expect(manageCss).not.toContain("tailwindcss/preflight");
    expect(manageCss).not.toContain('@import "tailwindcss"');
    expect(manageCss).toContain('@import "tailwindcss/theme.css"');
    expect(manageCss).toContain('@import "tailwindcss/utilities.css"');
    expect(manageCss).toContain('@source "../components/ui"');
    expect(manageCss).toContain("PaymentDesk.tsx");
    expect(manageCss).toContain(".manage-root");
  });

  test("tokens stay the single color owner; shadcn vars are aliases", () => {
    for (const alias of [
      "--color-background: var(--color-bg)",
      "--color-foreground: var(--color-text)",
      "--color-primary: var(--color-brand)",
      "--color-primary-foreground: var(--color-on-brand)",
      "--color-destructive: var(--color-danger-solid)",
      "--color-ring: var(--color-brand)",
    ]) expect(manageCss).toContain(alias);
    // No second palette: no hex colors in the Manage stylesheet.
    expect(manageCss.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });

  test("manage.css loads only on the Manage page", () => {
    expect(managePage).toContain('import "../../../styles/manage.css"');
    expect(managePage).toContain('class="manage-root"');
    expect(astroConfig).toContain("@tailwindcss/vite");
  });

  test("PaymentDesk uses the public components, zero cm- classes", () => {
    expect(desk).not.toContain("cm-");
    expect(desk).toContain("data-manage-ds");
    for (const ui of ["button", "badge", "input", "select", "table",
      "dropdown-menu", "dialog", "separator"])
      expect(desk).toContain(`src/components/ui/${ui}`);
  });

  test("pilot dependencies are the approved set", () => {
    for (const dep of ["tailwindcss", "@tailwindcss/vite", "radix-ui",
      "class-variance-authority", "clsx", "tailwind-merge", "lucide-react"])
      expect(pkg.dependencies[dep]).toBeTruthy();
  });
});
