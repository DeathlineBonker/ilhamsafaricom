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
const adminStyles = read("../src/admin/styles.ts");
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

  test("Payment table columns are fixed; Buyer cannot be squeezed", () => {
    // Pilot acceptance failed live: table-auto let nowrap Time/Actions
    // win width and crushed Buyer to a tall wrap (1 order/screen).
    expect(desk).toContain("sm:table-fixed");
    expect(desk).toContain("sm:min-w-[960px]");
    for (const w of ["24%", "20%", "11%", "15%", "19%"])
      expect(desk).toContain(`width: "${w}"`);
    expect(desk.match(/<col /g)).toHaveLength(6);
    expect(desk).toContain('className="truncate font-medium"');
    expect(desk).toContain('className="truncate text-xs text-muted-foreground"');
    expect(desk).not.toContain("seller: {o.source_plugin}");
    // One relevant time line; no three stacked nowrap time divs.
    expect(desk).not.toContain("<div>order {dateTime(o.created_at)}</div>");
    expect(desk).not.toContain("proof submitted {dateTime(o.claimed_at)}");
    expect(desk).toContain("shortTime(");
  });

  test("Payment rows stay dense; Actions never wrap on desktop", () => {
    // Acceptance after PR #277: 5/9 orders per screen because legacy
    // 14px cell padding beat the design system p-2 and the long
    // "Mark paid (recovery)" label wrapped Actions onto extra lines.
    expect(desk).toContain("flex flex-wrap items-center gap-1 sm:flex-nowrap sm:justify-end");
    expect(desk).toContain('aria-label={o.status === "expired" || o.method === "unselected"');
    expect(desk).toContain('"Mark paid (recovery)"');
    expect(desk).toContain("\n                              Mark paid\n");
    expect(desk).toContain("`proof ${shortTime(o.claimed_at)}`");
    expect(desk).not.toContain("`proof submitted ${shortTime(o.claimed_at)}`");
    for (const sel of [
      ".cm-root table:not([data-manage-ds] *)",
      ".cm-root th:not([data-manage-ds] *)",
      ".cm-root td:not([data-manage-ds] *)",
    ]) expect(adminStyles).toContain(sel);
  });

  test("pilot dependencies are the approved set", () => {
    for (const dep of ["tailwindcss", "@tailwindcss/vite", "radix-ui",
      "class-variance-authority", "clsx", "tailwind-merge", "lucide-react"])
      expect(pkg.dependencies[dep]).toBeTruthy();
  });
});
