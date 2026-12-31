// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { formatNumber } from "../../../src/lib/format";

// Contract Manage design system publik (pilot Payment): shadcn/ui
// copy-in + Radix + Tailwind v4, Manage only. These guards keep the
// pilot from leaking into member surfaces or growing a second
// palette, and record the bundle budget the pilot was approved with
// (Manage JS gzip <= 60KB, CSS gzip <= 25KB, member zero addition —
// measured on build output at acceptance, not in this unit guard).
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const manageCss = read("../../../src/styles/manage.css");
const desk = read("../../payment/src/PaymentDesk.tsx");
const windowTsx = read("../src/admin/window.tsx");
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
    // M7: every Manage surface scans the one foundation.
    const sources = [...manageCss.matchAll(/@source "([^"]+)"/g)].map((m) => m[1]);
    expect(sources).toEqual([
      "../components/ui",
      "../../plugins/payment/src/PaymentDesk.tsx",
      "../../plugins/community/src/admin",
      "../../plugins/community/src/admin.tsx",
      "../../plugins/community/src/LessonEditor.tsx",
    ]);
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
      "dropdown-menu", "separator"])
      expect(desk).toContain(`src/components/ui/${ui}`);
    // Fase 4 satu pintu: no local Dialog; host confirm decides.
    expect(desk).not.toContain("src/components/ui/dialog");
  });

  test("Payment table columns are fixed; Buyer cannot be squeezed", () => {
    // Pilot acceptance failed live: table-auto let nowrap Time/Actions
    // win width and crushed Buyer to a tall wrap (1 order/screen).
    // Table mode starts at xl only: below that the Manage content
    // column is narrower than the table needs and Actions clipped.
    // No forced min-width: the table is exactly column width.
    // Source pins stay because the repo has no DOM/browser harness
    // for layout unit tests; this guard is the automatic check.
    expect(desk).toContain("xl:table-fixed");
    expect(desk).not.toContain("min-w-[960px]");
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
    // Form grids carry top spacing unless first: a label below a
    // textarea (Mention limit under Blocked domains) must not touch it.
    expect(windowTsx).toContain(
      'formGridClass = "mt-5 grid gap-5 first:mt-0 sm:grid-cols-2"');
  });

  test("Payment rows stay dense; Actions never wrap on desktop", () => {
    // Acceptance after PR #277: 5/9 orders per screen because legacy
    // 14px cell padding beat the design system p-2 and the long
    // "Mark paid (recovery)" label wrapped Actions onto extra lines.
    expect(desk).toContain("flex flex-wrap items-center gap-1 xl:flex-nowrap xl:justify-end");
    expect(desk).toContain('aria-label={o.status === "expired" || o.method === "unselected"');
    expect(desk).toContain('"Mark paid (recovery)"');
    expect(desk).toContain("\n                              Mark paid\n");
    expect(desk).toContain("`proof ${shortTime(o.claimed_at)}`");
    expect(desk).not.toContain("`proof submitted ${shortTime(o.claimed_at)}`");
    // The legacy table CSS that beat p-2 died with admin/styles.ts;
    // density now comes from the foundation alone.
    expect(existsSync(new URL("../src/admin/styles.ts", import.meta.url))).toBe(false);
  });

  test("legacy Manage system is gone: cm- = 0 on every finished tab", () => {
    // Mega contract endpoint (M1-M7): no hand-made cm- classes in
    // the admin directory, the shell, or the lesson editor, and the
    // old ui/styles owners are deleted, not bypassed.
    const adminDir = new URL("../src/admin/", import.meta.url);
    for (const f of readdirSync(adminDir))
      if (/\.tsx?$/.test(f)) expect(read(`../src/admin/${f}`)).not.toContain("cm-");
    expect(read("../src/admin.tsx")).not.toContain("cm-");
    expect(read("../src/LessonEditor.tsx")).not.toContain("cm-");
    expect(existsSync(new URL("../src/admin/ui.tsx", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../src/admin/styles.ts", import.meta.url))).toBe(false);
    // One window composition owner over the foundation.
    const win = read("../src/admin/window.tsx");
    const exports = new Set([...win.matchAll(/export function (\w+)/g)].map((m) => m[1]));
    for (const name of ["EditorWindow", "SidePanel", "DecisionDialog"])
      expect(exports.has(name)).toBe(true);
    // C15 bundle: formatNumber lives in lib/format (one helper
    // owner); window re-exports it for tabs, and the shell must
    // never import the window owner (Radix into first load).
    expect(formatNumber(1234567)).toBe("1,234,567");
    expect(read("../src/admin.tsx")).not.toContain("./admin/window");
    // Copy-in set completed by the mega contract.
    for (const ui of ["card", "skeleton", "collapsible", "sheet", "alert",
      "label", "native-select", "textarea", "tabs", "toggle-group"])
      expect(existsSync(new URL(`../../../src/components/ui/${ui}.tsx`, import.meta.url))).toBe(true);
  });

  test("taxonomy controls have one owner; no second access system", () => {
    // Phase C: TopicPicker/BloomSelect compose in window.tsx over the
    // foundation; tabs consume them. The cancelled duplicate
    // mechanisms (preview_mode, about_video_url, topics table UI)
    // must not reappear in Manage.
    const win = read("../src/admin/window.tsx");
    const exports = new Set([...win.matchAll(/export function (\w+)/g)].map((m) => m[1]));
    for (const name of ["TopicPicker", "BloomSelect"])
      expect(exports.has(name)).toBe(true);
    for (const tab of ["ClassroomTab.tsx", "QuestsTab.tsx", "SettingsTab.tsx"]) {
      const src = read(`../src/admin/${tab}`);
      expect(src).not.toContain("preview_mode");
      expect(src).not.toContain("about_video_url");
      expect(src).not.toContain("community_topics");
    }
  });

  test("pilot dependencies are the approved set", () => {
    for (const dep of ["tailwindcss", "@tailwindcss/vite", "radix-ui",
      "class-variance-authority", "clsx", "tailwind-merge", "lucide-react"])
      expect(pkg.dependencies[dep]).toBeTruthy();
  });
});
