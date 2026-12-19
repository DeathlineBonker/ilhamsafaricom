// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Kontrak F slice 1 guard: behavior of the one dialog/menu wiring
// (fake DOM, no string-presence), plus the ownership rule that
// showModal lives only in dialog.ts.

type Handler = (e: any) => void;

class FakeEl {
  listeners = new Map<string, Set<Handler>>();
  style: Record<string, string> = {};
  isConnected = true;
  focused = false;
  addEventListener(type: string, fn: Handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Handler) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, e: any = {}) {
    e.target ??= this;
    e.preventDefault ??= () => { e.defaultPrevented = true; };
    e.stopPropagation ??= () => {};
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e);
    return e;
  }
  focus() { this.focused = true; }
  contains(node: any) { return node === this; }
}

class FakeDialog extends FakeEl {
  open = false;
  returnValue = "";
  showModal() { this.open = true; }
  close(v?: string) {
    if (!this.open) return;
    this.open = false;
    if (v !== undefined) this.returnValue = v;
    this.dispatch("close");
  }
}

const body = new FakeEl();
const doc = new FakeEl() as any;
doc.body = body;
doc.activeElement = null;
const win = new FakeEl() as any;
(globalThis as any).document = doc;
(globalThis as any).window = win;

const { openDialog, closeDialog } = await import("../src/dialog");
// Overlay menus/tooltip/edit register on this stack through
// overlay.ts registerOverlayLayer; importing overlay here would
// pull Floating UI into this fake-DOM file (menu/tooltip behaviour
// itself is proven in menu-position.test.ts).
const { pushEscape } = await import("../src/escape-stack");

const escape = () => doc.dispatch("keydown", { key: "Escape" });

describe("dialog.ts one wiring", () => {
  test("open locks scroll, Escape closes topmost only, focus returns", () => {
    const trigger = new FakeEl();
    doc.activeElement = trigger;
    const a = new FakeDialog() as any;
    const b = new FakeDialog() as any;
    expect(openDialog(a)).toBe(true);
    expect(openDialog(a)).toBe(false); // already open: no double wire
    expect(body.style.overflow).toBe("hidden");
    openDialog(b, { returnFocus: false });
    escape();
    expect(b.open).toBe(false);
    expect(a.open).toBe(true); // one layer per press
    expect(body.style.overflow).toBe("hidden"); // still locked by a
    escape();
    expect(a.open).toBe(false);
    expect(body.style.overflow).toBe("");
    expect(trigger.focused).toBe(true);
    doc.activeElement = null;
  });

  test("backdrop click closes; inner click and backdropClose:false do not", () => {
    const dlg = new FakeDialog() as any;
    openDialog(dlg, { returnFocus: false });
    dlg.dispatch("click", { target: new FakeEl() });
    expect(dlg.open).toBe(true);
    dlg.dispatch("click", { target: dlg });
    expect(dlg.open).toBe(false);

    const editor = new FakeDialog() as any;
    openDialog(editor, { returnFocus: false, backdropClose: false });
    editor.dispatch("click", { target: editor });
    expect(editor.open).toBe(true);
    closeDialog(editor);
    expect(editor.open).toBe(false);
    expect(body.style.overflow).toBe("");
  });

  test("onRequestClose veto keeps dialog open until owner closes", () => {
    const dlg = new FakeDialog() as any;
    const reasons: string[] = [];
    openDialog(dlg, {
      returnFocus: false,
      onRequestClose: (r: string) => { reasons.push(r); return false; },
    });
    escape();
    dlg.dispatch("click", { target: dlg });
    expect(reasons).toEqual(["escape", "backdrop"]);
    expect(dlg.open).toBe(true);
    closeDialog(dlg);
    expect(dlg.open).toBe(false);
  });

  test("close bypassing closeDialog (form method=dialog) releases lock", () => {
    const dlg = new FakeDialog() as any;
    openDialog(dlg, { returnFocus: false });
    expect(body.style.overflow).toBe("hidden");
    dlg.close(); // native path
    expect(body.style.overflow).toBe("");
  });
});

describe("escape layer one order (overlay registers here)", () => {
  test("Escape claims exactly the top layer; closed layer declines", () => {
    // Menu/tooltip/edit layers register through overlay.ts onto the
    // one escape-stack (menu open/close/outside-dismiss behaviour is
    // proven in menu-position.test.ts). Here: one press closes only
    // the registered layer and returns focus; once closed/unregistered
    // it declines so a dialog below can claim the next press.
    const trigger = new FakeEl() as any;
    let open = true;
    const unregister = pushEscape(() => {
      if (!open) return false;
      open = false;
      trigger.focus();
    });
    escape();
    expect(open).toBe(false);
    expect(trigger.focused).toBe(true);
    const e = escape();
    expect(e.defaultPrevented).toBeUndefined();
    unregister();
  });
});

describe("ownership", () => {
  test("showModal call lives only in dialog.ts", () => {
    const roots = ["../src", "../../../src"];
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(new URL(dir, import.meta.url))) {
        const path = join(dir, name);
        const url = new URL(path, import.meta.url);
        if (statSync(url).isDirectory()) walk(path);
        else if (/\.(ts|tsx|astro)$/.test(name)) {
          const src = readFileSync(url, "utf8");
          if (/\.showModal\(/.test(src)) hits.push(path);
        }
      }
    };
    for (const r of roots) walk(r);
    expect(hits).toEqual(["../src/dialog.ts"]);
  });
});

describe("slice 2 responsive ownership", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  test("every <dialog> carries cm-sheet or cm-work (one geometry)", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(new URL(dir, import.meta.url))) {
        const path = join(dir, name);
        const url = new URL(path, import.meta.url);
        if (statSync(url).isDirectory()) walk(path);
        else if (/\.(ts|tsx|astro)$/.test(name)) {
          const src = readFileSync(url, "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
          for (const m of src.matchAll(/<dialog[\s\S]{0,200}?>/g)) {
            if (!/cm-(sheet|work)/.test(m[0])) offenders.push(`${path}: ${m[0].slice(0, 60)}`);
          }
          // Only elements created as dialogs: a menu button with
          // className + aria-label is not a dialog (O1 comment menu).
          for (const m of src.matchAll(/createElement\("dialog"\)[\s\S]{0,300}?className = "([^"]*)"/g)) {
            if (!/cm-(sheet|work)/.test(m[1])) offenders.push(`${path}: JS dialog ${m[1]}`);
          }
        }
      }
    };
    walk("../src"); walk("../../../src");
    expect(offenders).toEqual([]);
  });
  test("M-01..M-05 + shell !important budget", () => {
    const layout = read("../../../src/layouts/CommunityLayout.astro");
    const styles = read("../src/admin/styles.ts");
    const calendar = read("../../../src/pages/community/[slug]/calendar.astro");
    const course = read("../../../src/pages/community/[slug]/classroom/[course].astro");
    const auth = read("../../../src/components/community/AuthCard.astro");
    const pay = read("../../payment/src/PayPage.astro");
    expect(layout).not.toContain("!important"); // 24 -> 0, target <=12
    // M-01 Manage height string is locked once in all-modals.test.ts
    // (same admin/styles.ts); calendar dialog height stays here.
    expect(calendar).toContain("max-height: calc(var(--vvh,100dvh) - 40px)");
    expect(calendar).not.toContain("100dvh - 40px");
    // M-02/M-03 safe-area.
    expect(course).toContain("top: max(8px, env(safe-area-inset-top, 0px))");
    expect(course).toContain("padding-bottom: max(16px, env(safe-area-inset-bottom))");
    expect(auth).toContain("padding:max(8px,env(safe-area-inset-top,0px)) 20px 0");
    // Rebuild LT-09: old pay shell safe-area string dead; new chk
    // shell pads top by safe-area inset (parsed: a calc adding px
    // to env(safe-area-inset-top) inside the .chk rule) and bottom
    // by safe-area-inset-bottom.
    expect(pay).not.toContain("calc(12px + env(safe-area-inset-top,0px))");
    const chkRule = pay.match(/\.chk\{([^}]*)\}/)?.[1] ?? "";
    expect(/calc\(\d+px \+ env\(safe-area-inset-top/.test(chkRule)).toBe(true);
    expect(/env\(safe-area-inset-bottom/.test(chkRule)).toBe(true);
    // M-04 Manage landscape nav below sticky tab bar.
    expect(styles).toContain(".cm-manage-nav{top:calc(56px + env(safe-area-inset-top,0px))");
    // M-05 card mode reaches tablet for Members. (The old payAdmin
    // line re-read this same styles.ts and asserted a weaker prefix
    // of the string below — exact duplicate, removed Kontrak I.)
    expect(styles).toContain("@media(max-width:1024px){\n.cm-root .cm-table-wrap:has(.cm-members-table)");
  });
});

describe("side panel geometry (Manage focused)", () => {
  test("desktop right panel in dialog CSS, reduced motion, one owner", () => {
    const dlg = readFileSync(new URL("../src/dialog.ts", import.meta.url), "utf8");
    expect(dlg).toContain("dialog.cm-window.cm-side-panel");
    expect(dlg).toContain("width:min(560px,100dvw)");
    expect(dlg).toContain("prefers-reduced-motion");
    const ui = readFileSync(new URL("../src/admin/ui.tsx", import.meta.url), "utf8");
    expect(ui).toContain("cm-window cm-work cm-side-panel");
    expect(ui).not.toContain("showModal");
  });
});
