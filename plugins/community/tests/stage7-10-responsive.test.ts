// Stages 7-10 core (responsive audit 2): canonical scale, tablet
// targets, safe-area, one toast, native remove-member, primitive
// adoption, Manage cascade dedupe, checkout/Pay parity. Grep contracts
// only -- geometry still needs the screenshot matrix before closing.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const tokens = read("../../../src/styles/tokens.css");
const base = read("../../../src/layouts/Base.astro");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const styles = read("../src/admin/styles.ts");
const page = (p: string) => read(`../../../src/pages/community/[slug]/${p}`);

describe("stage 7 canonical scale + tablet + safe-area", () => {
  test("breakpoint/token scale documented once in tokens.css", () => {
    for (const bp of ["360", "640", "1024"]) {
      expect(tokens).toContain(bp);
    }
    expect(tokens).toContain("THREE width breakpoints only");
    for (const tok of ["--tap-target: 44px", "--input-font-touch: 16px",
      "--radius-btn: 8px", "--radius-input: 10px", "--radius-card: 14px",
      "--z-sticky: 30", "--z-toast: 60", "--safe-bottom: env(safe-area-inset-bottom"]) {
      expect(tokens).toContain(tok);
    }
    // Community aliases point at the canonical tokens, values identical.
    expect(layout).toContain("--cm-z-toast:var(--z-toast,60)");
    expect(styles).toContain("--cm-radius-card:var(--radius-card,14px)");
  });

  test("viewport-fit=cover + safe-area owners", () => {
    expect(base).toContain("viewport-fit=cover");
    expect(base).toContain("padding-bottom: var(--safe-bottom)");
    expect(base).toContain("padding-block-start: max(12px, var(--safe-top))");
    expect(layout).toContain("padding-bottom:64px"); // body carries safe-bottom once (no double inset)
    expect(layout).not.toContain("#cm-post-content{padding-bottom:var(--safe-bottom,0px)}");
  });

  test("44px targets + 16px inputs reach the 1024 tablet ceiling", () => {
    // Member shell, homepage/blog Base, and Manage all carry the layer.
    // U0 density: 44px is for controls only, never every link/button.
    expect(layout).toContain("@media (max-width:1024px){\n    :global(.cm button:not(.post__author)");
    expect(layout).not.toContain(":global(.cm a),:global(.cm button),:global(.cm summary){min-height:44px");
    expect(layout).toContain(":global(.cm textarea){font-size:16px;min-height:var(--control-h-sm,44px)");
    expect(base).toContain("@media (max-width: 1024px)");
    expect(base).toContain("font-size: var(--input-font-touch)");
    expect(styles).toContain("@media(max-width:1024px){");
    expect(styles).toContain(".cm-root textarea{font-size:16px;min-height:44px}");
  });
});

describe("stage 7 one toast + native remove-member", () => {
  test("single toast implementation, both hosts delegate", () => {
    const toast = read("../src/toast.ts");
    expect(toast).toContain("export function showToast");
    expect(toast).toContain("TOAST_MS = 3600");
    expect(toast).toContain("env(safe-area-inset-bottom,0px)");
    const admin = read("../src/admin.tsx");
    expect(admin).toContain("const notify = (msg: string) => showToast(msg)");
    expect(admin).not.toContain("setToast");
    expect(styles).not.toContain(".cm-toast{");
  });

  test("remove-member is a native dialog; no div-dialog remains", () => {
    const members = read("../src/admin/MembersTab.tsx");
    expect(members).toContain("<dialog ref={removeDialogRef}");
    // Kontrak F slice 1: opens through dialog.ts, not raw showModal.
    expect(members).toContain("openDialog(dlg");
    expect(members).not.toContain("showModal");
    expect(members).not.toContain("cm-dialog-backdrop");
    expect(styles).not.toContain("cm-dialog-backdrop");
    expect(read("../src/admin/ui.tsx")).not.toContain("cm-dialog-backdrop");
  });
});

describe("stage 8/9 primitive adoption + cascade dedupe", () => {
  test("identical-value cards adopt .cm-card, local border/radius gone", () => {
    expect(page("about.astro")).toContain('class="reviews cm-card"');
    expect(page("calendar.astro")).toContain('class="event cm-card"');
    expect(page("quests.astro")).toContain('class="quest cm-card"');
    for (const p of ["about.astro", "calendar.astro", "quests.astro"]) {
      expect(page(p)).not.toContain("border: 1px solid color-mix(in srgb, currentColor 14%, transparent); border-radius: 14px");
    }
  });

  test("Manage exact/dead duplicates stay deleted", () => {
    // mention-chip defined once (base), not per breakpoint/nesting.
    expect(styles.split("a.mention-chip{").length - 1).toBe(1);
    expect(styles).not.toContain(".cm-row-meta{padding-left:0}");
    expect(styles).not.toContain(".cm-menu{min-width:190px");
    expect(styles.split(".cm-table-wrap{margin:0;padding:0}").length - 1).toBe(1);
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
    expect(pay).toContain("accent-color:var(--color-highlight,#b7791f)");
    const at360 = pay.slice(pay.indexOf("@media (max-width:360px)"));
    expect(at360.length).toBeGreaterThan(0);
    const total360 = Number(at360.match(/\.chk-total\{font-size:(\d+)px/)?.[1] ?? 0);
    expect(total360).toBeGreaterThan(0);
    expect(total360).toBeLessThan(44); // shrinks below desktop clamp max
    const checkout = page("checkout.astro");
    expect(checkout).toContain(".co-card{padding:16px 12px;border-radius:12px}");
    expect(checkout).toContain(".co-method{padding:12px 10px;gap:10px;border-radius:10px}");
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
    // by layout + admin/styles; no per-host copies, no !important.
    const dialog = read("../src/dialog.ts");
    expect(dialog).toContain("DIALOG_SHEET_CSS");
    expect(dialog).toContain("border-radius:16px 16px 0 0");
    expect(dialog).toContain("height:var(--vvh,100dvh)");
    expect(layout).toContain("DIALOG_SHEET_CSS");
    expect(styles).toContain("DIALOG_SHEET_CSS");
    expect(layout).not.toContain("!important");
  });

  test("plugin admin pages share one skin file", () => {
    const skin = read("../../../src/styles/plugin-admin.css");
    expect(skin).toContain(".pay-root,.mk-root,.ei-root,.ca-root");
    expect(skin).toContain("--pa-sage:var(--color-brand,light-dark(#3F5244,#7C9282))");
    for (const p of ["../../mailketing/src/admin.tsx",
      "../../email-inbox/src/admin.tsx", "../../connected-apps/src/admin.tsx"]) {
      expect(read(p)).toContain("plugin-admin.css?raw");
    }
    // Payment desk lives in Manage (Contract H one desk); no plugin admin page.
    expect(read("../../payment/src/index.ts")).not.toContain("adminEntry");
    expect(read("../../connected-apps/src/admin.tsx")).toContain('className="ca-root space-y-6"');
  });
});

describe("Manage lega: sidebar stays, width has one owner", () => {
  test("overflow-x:hidden never returns to .cm-root (it kills sticky)", () => {
    expect(styles).not.toContain(".cm-root{max-width:100%;overflow-x:hidden}");
    expect(styles).toContain("overflow-x:clip");
    expect(styles).toContain(".cm-manage-nav{position:sticky;top:18px");
    expect(styles).toContain("max-height:calc(100dvh - 36px);overflow-y:auto");
  });

  test("Manage width 1440 only via marker class; focus page 1480", () => {
    expect(styles).toContain(".cm-root.cm-root--manage{max-width:1440px}");
    expect(read("../src/admin.tsx")).toContain('className="cm-root cm-root--manage"');
    expect(layout).toContain(".cm--focus { padding-top: 28px; max-width: 1480px; }");
    expect(page("manage.astro")).toContain("max-width: 1440px");
    expect(styles).toContain(".cm-root--manage .cm-form-grid{max-width:880px}");
  });

  test("stats five columns, labels wrap; row titles clamp to two lines", () => {
    expect(styles).toContain(".cm-stats{display:grid;grid-template-columns:repeat(5,minmax(0,1fr))");
    expect(styles).not.toContain("white-space:nowrap;overflow:hidden;text-overflow:ellipsis}");
    expect(styles).toContain("-webkit-line-clamp:2");
    expect(read("../src/admin/ui.tsx")).toContain('className="cm-row-title-text"');
  });

  test("hidden content shows five first, then show-all + pager", () => {
    const overview = read("../src/admin/OverviewTab.tsx");
    expect(overview).toContain("hidden?.items.slice(0, 5)");
    expect(overview).toContain("Show all ({hidden.total})");
    expect(overview).toContain("hidden.pages > 1");
    expect(overview).toContain("loadHidden(hidden.page + 1)");
  });
});

describe("manage focused responsive", () => {
  test("side panel + sticky save + disclosure targets", () => {
    expect(styles).toContain(".cm-sticky-save");
    expect(styles).toContain(".cm-disclosure-head");
    expect(styles).toContain("prefers-reduced-motion");
    expect(styles).toContain("--cm-anim:200ms");
  });
});
