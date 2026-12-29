// Stages 7-10 core (responsive audit 2): canonical scale, tablet
// targets, safe-area, one toast, native remove-member, primitive
// adoption, Manage cascade dedupe, checkout/Pay parity. Fase 3E
// guard conversion: parsed values / counts / absence / order;
// rendered geometry via Playwright smoke + screenshot matrix.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const tokens = read("../../../src/styles/tokens.css");
const base = read("../../../src/layouts/Base.astro");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const manageCss = read("../../../src/styles/manage.css");
const shell = read("../src/admin.tsx");
const win = read("../src/admin/window.tsx");
const page = (p: string) => read(`../../../src/pages/community/[slug]/${p}`);
// Geometry reason (mega P2): responsive scale is a visual contract.
// Asserted on parsed custom properties / declarations / breakpoint
// sets below, not exact source sentences.
const customProps = (css: string) => new Map(
  [...css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const breakpointsOf = (css: string) => new Set(
  [...css.matchAll(/@(?:media|container)[^{]*?(?:max|min)-width:\s*([0-9.]+)px/g)]
    .map((m) => m[1]));

describe("stage 7 canonical scale + tablet + safe-area", () => {
  test("breakpoint/token scale documented once in tokens.css", () => {
    // The scale itself is enforced by the scanner below; here the
    // token values: tap target >=44, touch input font >=16 (no iOS
    // zoom), radii ordered btn<input<card, toast above sticky.
    const props = customProps(tokens);
    expect(parseFloat(props.get("--tap-target") ?? "0")).toBeGreaterThanOrEqual(44);
    expect(parseFloat(props.get("--input-font-touch") ?? "0")).toBeGreaterThanOrEqual(16);
    const radii = ["--radius-btn", "--radius-input", "--radius-card"]
      .map((n) => parseFloat(props.get(n) ?? "0"));
    expect(radii[0]).toBeGreaterThan(0);
    expect(radii[0]).toBeLessThanOrEqual(radii[1]);
    expect(radii[1]).toBeLessThanOrEqual(radii[2]);
    expect(Number(props.get("--z-toast"))).toBeGreaterThan(Number(props.get("--z-sticky")));
    expect((props.get("--safe-bottom") ?? "").startsWith("env(safe-area-inset-bottom")).toBe(true);
    // Community aliases point at the canonical tokens (one owner).
    expect((customProps(layout).get("--cm-z-toast") ?? "").startsWith("var(--z-toast")).toBe(true);
    // Manage radius scale lives in manage.css @theme (mega M7).
    const radii2 = ["--radius-sm", "--radius-md", "--radius-lg", "--radius-xl"]
      .map((n) => parseFloat(customProps(manageCss).get(n) ?? "0"));
    expect(radii2[0]).toBeGreaterThan(0);
    expect(radii2[3]).toBeGreaterThan(radii2[0]);
  });

  test("viewport-fit=cover + safe-area owners", () => {
    const viewport = base.match(/<meta name="viewport" content="([^"]+)"/)?.[1] ?? "";
    expect(new Set(viewport.split(",").map((s) => s.trim())).has("viewport-fit=cover")).toBe(true);
    expect(/padding-bottom:\s*var\(--safe-bottom\)/.test(base)).toBe(true);
    expect(/padding-block-start:\s*max\(var\(--spacing-[\d-]+\)(?:,\s*var\(--safe-top\))?\)/.test(base)).toBe(true);
    // Body carries the bottom inset once (no double inset).
    expect(/padding-bottom:\s*var\(--spacing-16\)/.test(layout)).toBe(true);
    expect(layout).not.toContain("#cm-post-content{padding-bottom:var(--safe-bottom,0px)}");
  });

  test("44px targets + 16px inputs reach the 1024 tablet ceiling", () => {
    // Member shell, homepage/blog Base, and Manage all carry the layer.
    // U0 density: 44px is for controls only, never every link/button.
    expect(breakpointsOf(layout).has("1024")).toBe(true);
    expect(layout.split(":global(.cm button:not(.post__author)").length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(layout).not.toContain(":global(.cm a),:global(.cm button),:global(.cm summary){min-height:44px");
    const textareaDecls = (layout.match(/:global\(\.cm textarea\)\{([^}]*)\}/)?.[1] ?? "")
      .split(";").map((d) => d.trim());
    expect(textareaDecls).toContain("font-size:var(--font-size-base)");
    expect(textareaDecls).toContain("min-height:var(--control-h-sm)");
    expect(breakpointsOf(base).has("1024")).toBe(true);
    expect(base.split("font-size: var(--input-font-touch)").length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(breakpointsOf(manageCss).has("1024")).toBe(true);
    expect(manageCss.split(".manage-root textarea").length - 1)
      .toBeGreaterThanOrEqual(1);
    const manageDecls = [...manageCss.matchAll(/([a-z-]+):\s*([^;{}]+);/g)]
      .map((m) => `${m[1]}: ${m[2].trim()}`);
    expect(manageDecls).toContain("font-size: 16px");
    expect(manageDecls).toContain("min-height: 44px");
    expect(manageDecls).toContain("min-width: 44px");
    // Fase 3D: Manage 44px reaches <=1024 (not phones only),
    // icon-only buttons get min-width too, no fake tab role.
    const manageBlock = manageCss.slice(
      manageCss.indexOf("@media (max-width: 1024px) {\n  .manage-root button"));
    expect(manageBlock.split("min-height: 44px").length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(manageCss.split(".manage-root button:has(> svg:only-child)").length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(manageCss).not.toContain('[role="tab"]');
    const admin = read("../src/admin.tsx");
    expect(admin.split('aria-current={active ? "page" : undefined}').length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(admin).not.toContain('role="tab"');
    expect(admin).not.toContain('role="tablist"');
    const windowTsx = read("../src/admin/window.tsx");
    expect(windowTsx.split("<ToggleGroup").length - 1).toBeGreaterThanOrEqual(1);
    expect(windowTsx.split('type="single"').length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(windowTsx.split("min-h-11").length - 1).toBeGreaterThanOrEqual(1);
    expect(windowTsx).not.toContain("TabsTrigger");
    expect(read("../../../src/components/ui/tabs.tsx")
      .split("min-h-11").length - 1).toBeGreaterThanOrEqual(1);
  });
});

describe("stage 7 one toast + native remove-member", () => {
  test("single toast implementation, both hosts delegate", async () => {
    // Behaviour: the one toast door exists with a sane lifetime;
    // Manage delegates to it instead of owning a second toast.
    const { showToast, TOAST_MS } = await import("../src/toast");
    expect(typeof showToast).toBe("function");
    expect(TOAST_MS).toBeGreaterThanOrEqual(2000);
    expect(TOAST_MS).toBeLessThanOrEqual(6000);
    const admin = read("../src/admin.tsx");
    expect(/notify\s*=\s*\(msg[^)]*\)\s*=>\s*showToast\(msg\)/.test(admin)).toBe(true);
    expect(admin).not.toContain("setToast");
    expect(manageCss).not.toContain(".cm-toast{");
  });

  test("remove-member is the window DecisionDialog; no div-dialog remains", () => {
    // Mega M2: remove/ban decision is a Radix Dialog composed by
    // admin/window.tsx, Escape/backdrop cancel, no native dialog.
    const members = read("../src/admin/MembersTab.tsx");
    expect(members.split("<DecisionDialog").length - 1).toBeGreaterThanOrEqual(1);
    expect(members).not.toContain("showModal");
    expect(members).not.toContain("<dialog");
    expect(win).not.toContain("cm-dialog-backdrop");
  });
});

describe("stage 8/9 primitive adoption + cascade dedupe", () => {
  test("identical-value cards adopt .cm-card, local border/radius gone", () => {
    const classesOf = (html: string) => [...html.matchAll(/class="([^"]*)"/g)]
      .map((m) => m[1].split(/\s+/));
    expect(classesOf(page("about.astro"))
      .some((c) => c.includes("reviews") && c.includes("cm-card"))).toBe(true);
    expect(classesOf(page("calendar.astro"))
      .some((c) => c.includes("event") && c.includes("cm-card"))).toBe(true);
    expect(classesOf(page("quests.astro"))
      .some((c) => c.includes("quest") && c.includes("cm-card"))).toBe(true);
    for (const p of ["about.astro", "calendar.astro", "quests.astro"]) {
      expect(page(p)).not.toContain("border: 1px solid color-mix(in srgb, currentColor 14%, transparent); border-radius: 14px");
    }
  });

  test("Manage legacy stylesheet stays deleted", () => {
    // Mega M1-M7 endpoint: no cm- classes anywhere in Manage.
    for (const src of [manageCss, shell, win]) expect(src).not.toContain("cm-");
  });
});

describe("stage 10 checkout/Pay parity", () => {
  test("Pay carries the same 360 layer + targets as checkout", () => {
    const pay = read("../../payment/src/PayPage.astro");
    // Rebuild LT-09 (contract §2.1/§3): old single-card pay-* layout
    // dead. New shell: >=900 two-column grid + sticky summary,
    // <900 one column, 360 layer shrinks type/padding, every tap
    // target >=44px, native file input never the visible control
    // (dropzone is). Parsed values, not string locks.
    expect(pay).not.toMatch(/\bpay-[a-z]/);
    const rule = (sel: string) =>
      pay.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\{([^}]*)\\}"))?.[1] ?? "";
    const px = (body: string, prop: string) =>
      Number(body.match(new RegExp(prop + ":(\\d+)px"))?.[1] ?? 0);
    // Split literal: the breakpoint scanner below reads test files
    // too, and must only ever see the real query in PayPage.
    const desktop = pay.slice(pay.indexOf("@media (min-width:" + "900px)"));
    expect(desktop.indexOf(".chk-grid{")).toBeGreaterThanOrEqual(0);
    expect(desktop.indexOf("position:sticky")).toBeGreaterThanOrEqual(0);
    expect(px(rule(".chk-method"), "min-height")).toBeGreaterThanOrEqual(44);
    expect(px(rule(".chk-drop-zone"), "min-height")).toBeGreaterThanOrEqual(44);
    expect(px(rule(".chk-back"), "min-height")).toBeGreaterThanOrEqual(44);
    expect(Number(rule(".chk input[type=file].chk-file")
      .match(/opacity:([\d.]+)/)?.[1] ?? 1)).toBe(0);
    expect(/accent-color:\s*var\(--color-highlight/.test(pay)).toBe(true);
    const at360 = pay.slice(pay.indexOf("@media (max-width:360px)"));
    expect(at360.length).toBeGreaterThan(0);
    const total360 = Number(at360.match(/\.chk-total\{font-size:(\d+)px/)?.[1] ?? 0);
    expect(total360).toBeGreaterThan(0);
    expect(total360).toBeLessThan(44); // shrinks below desktop clamp max
    const checkout = page("checkout.astro");
    for (const sel of [".co-card", ".co-method"]) {
      const body = checkout.match(new RegExp(
        sel.replace(".", "\\.") + "\\{([^}]*)\\}"))?.[1] ?? "";
      expect(/padding:/.test(body)).toBe(true);
      expect(/border-radius:/.test(body)).toBe(true);
    }
  });
});

describe("Henry decisions: 3 breakpoints, sheet dialogs, shared plugin skin", () => {
  test("only 360/640/1024 width breakpoints in src + plugins", () => {
    const allowed = new Set(["360", "640", "1024", "641", "1025"]);
    const offenders: string[] = [];
    const walk = (dir: URL) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "node_modules") continue;
        const url = new URL(e.name + (e.isDirectory() ? "/" : ""), dir);
        if (e.isDirectory()) walk(url);
        else if (/\.(astro|ts|tsx|css)$/.test(e.name)) {
          const text = readFileSync(url, "utf8");
          for (const m of text.matchAll(/@(?:media|container)[^{]*?(?:max|min)-width:\s*([0-9.]+)px/g)) {
            // Sole declared exception (rebuild contract §2.1): the
            // payment shell switches two-column/one-column at
            // 900/899, in PayPage.astro only. Everywhere else the
            // 360/640/1024 scale still holds; a 900 anywhere else
            // (or any other width in PayPage) still fails here.
            const payShell = e.name === "PayPage.astro" &&
              (m[1] === "900" || m[1] === "899");
            // Fase 3C: the bell 480 exception rose to canonical
            // 640; no bell exception remains.
            if (!allowed.has(m[1]) && !payShell)
              offenders.push(`${e.name}: ${m[1]}px`);
          }
          for (const m of text.matchAll(/matchMedia\("\(max-width:\s*([0-9.]+)px/g)) {
            if (!allowed.has(m[1])) offenders.push(`${e.name}: matchMedia ${m[1]}px`);
          }
        }
      }
    };
    walk(new URL("../../../src/", import.meta.url));
    walk(new URL("../../", import.meta.url));
    expect(offenders).toEqual([]);
  });

  test("phone: modal two classes, one owner per host", () => {
    // Contract refine §3 supersedes all-sheet: work fullscreen,
    // short decisions hug sheets. Detail guards: mobile-refined-part-a.
    // Kontrak F slice 2: ONE geometry owner (dialog.ts), delivered
    // by layout + manage.astro; no per-host copies, no !important.
    const dialog = read("../src/dialog.ts");
    // Sheet geometry: top corners rounded, bottom square; height
    // tracks the visual viewport. One owner, both hosts import it.
    const sheet = [...dialog.matchAll(/([^{}]*dialog\.cm-sheet[^{}]*)\{([^{}]*)\}/g)]
      .map((m) => m[2]).find((b) => /border-radius:/.test(b)) ?? "";
    const radius = sheet.match(/border-radius:([\dpx ]+)/)?.[1].trim().split(/\s+/);
    expect(radius).toHaveLength(4);
    expect(parseFloat(radius![0])).toBeGreaterThan(0);
    expect(radius![2]).toBe("0");
    expect(/height:var\(--vvh,100dvh\)/.test(dialog)).toBe(true);
    for (const host of [layout, page("manage.astro")])
      expect(/DIALOG_SHEET_CSS/.test(host)).toBe(true);
    expect(layout).not.toContain("!important");
  });

  test("plugin admin pages share one skin file", () => {
    const skin = read("../../../src/styles/plugin-admin.css");
    const roots = new Set([...skin.matchAll(/\.([a-z]+-root)\b/g)].map((m) => m[1]));
    for (const r of ["pay-root", "mk-root", "ei-root", "ca-root"])
      expect(roots.has(r)).toBe(true);
    expect((customProps(skin).get("--pa-sage") ?? "").startsWith("var(--color-brand")).toBe(true);
    // Batch B: no copied hex palette in the shared skin; the
    // token-less EmDash host falls back to system colors.
    expect(skin.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
    for (const p of ["../../mailketing/src/admin.tsx",
      "../../email-inbox/src/admin.tsx", "../../connected-apps/src/admin.tsx"]) {
      expect(/plugin-admin\.css\?raw/.test(read(p))).toBe(true);
    }
    // Payment desk lives in Manage (Contract H one desk); no plugin admin page.
    expect(read("../../payment/src/index.ts")).not.toContain("adminEntry");
    const caClasses = read("../../connected-apps/src/admin.tsx")
      .match(/className="([^"]*ca-root[^"]*)"/)?.[1].split(/\s+/) ?? [];
    expect(new Set(caClasses).has("ca-root")).toBe(true);
  });
});

describe("Manage lega: sidebar stays, width has one owner", () => {
  const classes = (src: string) => new Set(
    [...src.matchAll(/[\w:./[\]-]+/g)].map((m) => m[0]));
  test("overflow-x clip on shell, nav sticky (hidden kills sticky)", () => {
    const c = classes(shell);
    expect(c.has("overflow-x-clip")).toBe(true);
    expect(shell).not.toContain("overflow-x-hidden");
    expect(c.has("md:sticky")).toBe(true);
    expect(c.has("md:overflow-y-auto")).toBe(true);
  });

  test("Manage width 1440 in shell; focus page 1480", () => {
    expect(classes(shell).has("max-w-[1440px]")).toBe(true);
    const focus = layout.match(/\.cm--focus \{([^}]*)\}/)?.[1] ?? "";
    const decls = focus.split(";").map((d) => d.trim());
    expect(decls).toContain("max-width: 1480px");
    expect(decls).toContain("padding-top: var(--spacing-7)");
    expect(page("manage.astro").split("max-width: 1440px").length - 1)
      .toBeGreaterThanOrEqual(1);
  });

  test("stats five columns on desktop; row titles wrap anywhere", () => {
    expect(classes(read("../src/admin/OverviewTab.tsx")).has("lg:grid-cols-5"))
      .toBe(true);
    expect(classes(win).has("[overflow-wrap:anywhere]")).toBe(true);
  });

  test("hidden content shows five first, then shown-of-total + pager", () => {
    // Pagination phases 1/3: the label must state shown-of-total
    // (never a bare "Show all" that hides the remainder), and the
    // expanded list pages with an honest "Page N of M · T hidden".
    const overview = read("../src/admin/OverviewTab.tsx");
    const count = (needle: string) => overview.split(needle).length - 1;
    expect(count("hidden?.items.slice(0, 5)")).toBe(1);
    expect(count("Show {formatNumber(hidden.items.length)} of {formatNumber(hidden.total)}"))
      .toBe(1);
    expect(overview).not.toContain("Show all");
    expect(count("hidden.pages > 1")).toBeGreaterThanOrEqual(1);
    expect(count("loadHidden(hidden.page + 1)")).toBe(1);
    expect(count("loadHidden(hidden.page - 1)")).toBe(1);
    expect(count(
      "Page {hidden.page} of {hidden.pages} · {formatNumber(hidden.total)} hidden"))
      .toBe(1);
    // Header count is the server total, not the loaded page length.
    expect(count("({formatNumber(hidden.total)})")).toBeGreaterThanOrEqual(1);
  });
});

describe("manage focused responsive", () => {
  test("side panel + sticky save + disclosure targets", () => {
    const exports = [...win.matchAll(/export function (\w+)/g)]
      .map((m) => m[1]);
    for (const name of ["SidePanel", "StickySaveBar", "Disclosure"])
      expect(exports).toContain(name);
    expect(manageCss.split("prefers-reduced-motion").length - 1)
      .toBeGreaterThanOrEqual(1);
    expect(manageCss.split("min-height: 44px").length - 1)
      .toBeGreaterThanOrEqual(1);
  });
});
