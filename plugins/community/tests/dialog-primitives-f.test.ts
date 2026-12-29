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
  focusOpts: any = null;
  focus(opts?: any) { this.focused = true; this.focusOpts = opts ?? null; }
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
    // Acceptance 2026-12-24: a real browser QUEUES the close
    // event as a task; it never fires synchronously inside
    // close(). The old synchronous fake hid the two-close-orders
    // bug (X/backdrop/Escape closed first, traversed later).
    queueMicrotask(() => this.dispatch("close"));
  }
}

const body = new FakeEl();
const doc = new FakeEl() as any;
doc.body = body;
doc.activeElement = null;
const win = new FakeEl() as any;
(globalThis as any).document = doc;
(globalThis as any).window = win;

const { openDialog, closeDialog, lockScroll, unlockScroll } = await import("../src/dialog");
// Overlay menus/tooltip/edit register on this stack through
// overlay.ts registerOverlayLayer; importing overlay here would
// pull Floating UI into this fake-DOM file (menu/tooltip behaviour
// itself is proven in menu-position.test.ts).
const { pushEscape, closeTopEscapeLayerExcept } = await import("../src/escape-stack");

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

  test("picker cancel/change guard swallows first leaked Escape/click only", () => {
    const dlg = new FakeDialog() as any;
    openDialog(dlg, { returnFocus: false });
    const input = new FakeEl() as any;
    input.type = "file";
    dlg.dispatch("cancel", { target: input }); // picker cancel bubbles
    expect(dlg.open).toBe(true);
    escape(); // leaked first Escape: consumed, dialog stays
    expect(dlg.open).toBe(true);
    escape(); // second Escape is the user's: closes
    expect(dlg.open).toBe(false);

    const dlg2 = new FakeDialog() as any;
    openDialog(dlg2, { returnFocus: false });
    dlg2.dispatch("change", { target: input });
    dlg2.dispatch("click", { target: dlg2 }); // leaked backdrop click
    expect(dlg2.open).toBe(true);
    dlg2.dispatch("click", { target: dlg2 });
    expect(dlg2.open).toBe(false);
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

  test("close bypassing closeDialog (form method=dialog) releases lock", async () => {
    const dlg = new FakeDialog() as any;
    openDialog(dlg, { returnFocus: false });
    expect(body.style.overflow).toBe("hidden");
    dlg.close(); // native path; close event is queued, not sync
    expect(body.style.overflow).toBe("hidden");
    await Promise.resolve();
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

describe("acceptance 2026-12-24 one close order, one stack", () => {
  test("veto request: dialog + lock stay until owner traverses, then closes", async () => {
    const dlg = new FakeDialog() as any;
    const order: string[] = [];
    dlg.addEventListener("close", () => order.push("close-event"));
    openDialog(dlg, {
      returnFocus: false,
      onRequestClose: () => {
        // Traversal-first door: at request time nothing has
        // closed or unlocked yet (the Back order that passed).
        order.push(`request open=${dlg.open} lock=${body.style.overflow}`);
        return false;
      },
    });
    escape();
    expect(dlg.open).toBe(true);
    expect(body.style.overflow).toBe("hidden");
    order.push("traversal-landed");
    closeDialog(dlg); // popstate handler closes now
    expect(dlg.open).toBe(false);
    expect(body.style.overflow).toBe("");
    expect(order).toEqual([
      "request open=true lock=hidden", "traversal-landed",
    ]); // close event still queued, like a real browser
    await Promise.resolve();
    expect(order[2]).toBe("close-event");
  });

  test("closeTopEscapeLayerExcept closes one layer above, never the owner", () => {
    const modal = new FakeDialog() as any;
    openDialog(modal, { returnFocus: false });
    let menuOpen = true;
    const unregister = pushEscape(() => { menuOpen = false; unregister(); });
    expect(closeTopEscapeLayerExcept(modal)).toBe(true); // menu first
    expect(menuOpen).toBe(false);
    expect(modal.open).toBe(true);
    expect(closeTopEscapeLayerExcept(modal)).toBe(false); // top is modal itself
    expect(modal.open).toBe(true);
    escape();
    expect(modal.open).toBe(false);
  });

  test("stack + lock are window singletons across bundle instances", async () => {
    // A second import specifier stands in for a second script
    // bundle carrying its own module instance.
    const stack2 = await import("../src/escape-stack?bundle2" as any);
    const dialog2 = await import("../src/dialog?bundle2" as any);
    let closed = false;
    const unregister = pushEscape(() => { closed = true; unregister(); });
    expect(stack2.closeTopEscapeLayerExcept(null)).toBe(true);
    expect(closed).toBe(true);
    lockScroll();
    dialog2.lockScroll();
    unlockScroll();
    expect(body.style.overflow).toBe("hidden"); // second bundle still holds
    dialog2.unlockScroll();
    expect(body.style.overflow).toBe("");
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
    const shell = read("../src/admin.tsx");
    const manageCss = read("../../../src/styles/manage.css");
    const calendar = read("../../../src/pages/community/[slug]/calendar.astro");
    const course = read("../../../src/pages/community/[slug]/classroom/[course].astro");
    const auth = read("../../../src/components/community/AuthCard.astro");
    const pay = read("../../payment/src/PayPage.astro");
    expect(layout).not.toContain("!important"); // 24 -> 0, target <=12
    // M-01 Manage height string is locked once in all-modals.test.ts
    // (admin/window.tsx); calendar dialog height stays here.
    expect(calendar).toContain("max-height: calc(var(--vvh,100dvh) - 40px)");
    expect(calendar).not.toContain("100dvh - 40px");
    // M-02/M-03 safe-area.
    expect(course).toContain("top: max(var(--spacing-2), env(safe-area-inset-top, 0))");
    expect(course).toContain("padding-bottom: max(var(--spacing-4), env(safe-area-inset-bottom))");
    expect(auth).toContain("padding:max(8px,env(safe-area-inset-top,0px)) 20px 0");
    // Rebuild LT-09: old pay shell safe-area string dead; new chk
    // shell pads top by safe-area inset (parsed: a calc adding px
    // to env(safe-area-inset-top) inside the .chk rule) and bottom
    // by safe-area-inset-bottom.
    expect(pay).not.toContain("calc(12px + env(safe-area-inset-top,0px))");
    const chkRule = pay.match(/\.chk\{([^}]*)\}/)?.[1] ?? "";
    expect(/calc\(\d+px \+ env\(safe-area-inset-top/.test(chkRule)).toBe(true);
    expect(/env\(safe-area-inset-bottom/.test(chkRule)).toBe(true);
    // M-04 Manage nav sticks below the safe-area inset (mega M7).
    expect(shell).toContain("md:top-[calc(env(safe-area-inset-top)+16px)]");
    // M-05 card mode reaches tablet for Members (manage.css).
    expect(manageCss).toContain("@media (max-width: 1024px)");
    expect(manageCss).toContain("table[data-members-table]");
  });
});

describe("side panel geometry (Manage focused)", () => {
  test("desktop right panel is Radix Sheet, reduced motion, one owner", () => {
    // Mega M1-M7: SidePanel is a non-modal Radix Sheet composed by
    // admin/window.tsx; member dialog geometry stays in dialog.ts.
    const dlg = readFileSync(new URL("../src/dialog.ts", import.meta.url), "utf8");
    expect(dlg).toContain("prefers-reduced-motion");
    const win = readFileSync(new URL("../src/admin/window.tsx", import.meta.url), "utf8");
    expect(win).toContain('side="right"');
    expect(win).toContain("w-[min(560px,100vw)]");
    expect(win).not.toContain("showModal");
  });
});

describe("O2 attach synchronous + theme one owner + edit escape", () => {
  const readSrc = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

  test("attach handlers open the picker with no await before it", () => {
    // User activation expires across an await: the picker call must
    // be reachable synchronously in the click handler, in both the
    // comment thread and the composer. Ordering, not wording.
    const thread = readSrc("../../../src/components/community/CommentThread.astro");
    const tStart = thread.indexOf('closest?.("[data-comment-attach]")');
    const tSlice = thread.slice(tStart, thread.indexOf('addEventListener("change"', tStart));
    expect(tStart).toBeGreaterThanOrEqual(0);
    expect(tSlice.indexOf("await")).toBe(-1);
    expect(tSlice.indexOf('.command("media")')).toBeGreaterThanOrEqual(0);
    expect(tSlice.indexOf("[data-comment-file]")).toBeGreaterThanOrEqual(0);
    expect(thread).not.toContain('(await ensureEditor(form))?.command("media")');

    // Composer: Attach/Video footer door deleted, "/" is the one
    // insert door. Cancel colour wins specificity in both themes
    // (muted token, not on-brand text on no background).
    const feed = readSrc("../../../src/pages/community/[slug]/index.astro");
    expect(/composer-(attach|video|file)/.test(feed)).toBe(false);
    expect(/\.composer__row \.composer__cancel\{[^}]*color:var\(--color-muted\)/.test(feed)).toBe(true);
  });

  test("theme survives a ClientRouter swap; toggle uses the same owner", () => {
    // Evaluate the shipped inline script itself in a fake DOM:
    // cookie -> class before paint, swap drops the class,
    // astro:after-swap restores it, delegated toggle flips both.
    const base = readSrc("../../../src/layouts/Base.astro");
    const script = [...base.matchAll(/<script is:inline>([\s\S]*?)<\/script>/g)]
      .map((m) => m[1]).find((s) => s.includes("__sdqTheme")) ?? "";
    expect(script.length).toBeGreaterThan(0);
    // One owner: the old second toggle script is gone.
    expect(base).not.toContain("THEME_REGEX");

    const classes = new Set<string>();
    const listeners = new Map<string, Handler[]>();
    const toggle = new FakeEl() as any;
    toggle.attrs = {} as Record<string, string>;
    toggle.setAttribute = (k: string, v: string) => { toggle.attrs[k] = v; };
    const cycleBtn = new FakeEl() as any;
    cycleBtn.attrs = {} as Record<string, string>;
    cycleBtn.setAttribute = (k: string, v: string) => { cycleBtn.attrs[k] = v; };
    let cookie = "theme=dark";
    const fakeDoc: any = {
      get cookie() { return cookie; },
      set cookie(v: string) { cookie = v.split(";")[0]; },
      documentElement: {
        classList: {
          add: (c: string) => classes.add(c),
          remove: (...cs: string[]) => cs.forEach((c) => classes.delete(c)),
          contains: (c: string) => classes.has(c),
        },
      },
      querySelectorAll: (sel: string) =>
        sel === ".theme-toggle" ? [toggle]
        : sel === "[data-theme-cycle]" ? [cycleBtn] : [],
      addEventListener: (type: string, fn: Handler) =>
        listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    };
    const fakeWin: any = { matchMedia: () => ({ matches: false }) };
    new Function("window", "document", "location", script)(
      fakeWin, fakeDoc, { protocol: "https:" });
    const fire = (type: string, e: any = {}) =>
      (listeners.get(type) ?? []).forEach((fn) => fn(e));

    expect(classes.has("dark")).toBe(true); // before paint
    classes.delete("dark"); // ClientRouter swaps <html>, class lost
    fire("astro:after-swap");
    expect(classes.has("dark")).toBe(true); // restored from cookie
    fire("click", { target: { closest: (sel: string) =>
      sel === ".theme-toggle" ? toggle : null } });
    expect(classes.has("light")).toBe(true);
    expect(classes.has("dark")).toBe(false);
    expect(cookie).toBe("theme=light");
    expect(toggle.attrs["aria-label"]).toBe("Switch to dark mode");
    classes.delete("light");
    fire("astro:page-load");
    expect(classes.has("light")).toBe(true);
    // Account-menu one icon: same owner cycles
    // Light -> Dark -> System -> Light. System deletes the
    // cookie (no third stored value); icon state + aria-label
    // name the active mode and the next click's destination.
    const cycleClick = () => fire("click", { target: { closest: (sel: string) =>
      sel === "[data-theme-cycle]" ? cycleBtn : null } });
    expect(cycleBtn.attrs["data-theme-current"]).toBe("light");
    expect(cycleBtn.attrs["aria-label"]).toBe("Theme: Light. Switch to dark theme");
    cycleClick();
    expect(cookie).toBe("theme=dark");
    expect(classes.has("dark")).toBe(true);
    expect(cycleBtn.attrs["data-theme-current"]).toBe("dark");
    expect(cycleBtn.attrs["aria-label"]).toBe("Theme: Dark. Switch to system theme");
    cycleClick();
    expect(cookie).toBe("theme=");
    expect(classes.has("light")).toBe(false);
    expect(classes.has("dark")).toBe(false);
    expect(cycleBtn.attrs["data-theme-current"]).toBe("system");
    expect(cycleBtn.attrs["aria-label"]).toBe("Theme: System. Switch to light theme");
    cycleClick();
    expect(cookie).toBe("theme=light");
    expect(classes.has("light")).toBe(true);
    expect(cycleBtn.attrs["data-theme-current"]).toBe("light");
  });

  test("Escape cancels the edit layer only; dialog + scroll stay", () => {
    const dlg = new FakeDialog() as any;
    const scroll = { top: 420 };
    let editing = true;
    const editBtn = new FakeEl() as any;
    openDialog(dlg, { returnFocus: false });
    const unregister = pushEscape(() => {
      if (!editing) return false;
      editing = false;
      editBtn.focus();
      unregister(); // a closed layer leaves the stack (PostModal edit)
    });
    escape(); // first press: edit layer only
    expect(editing).toBe(false);
    expect(dlg.open).toBe(true);
    expect(scroll.top).toBe(420);
    expect(editBtn.focused).toBe(true);
    escape(); // second press: the dialog itself
    expect(dlg.open).toBe(false);
    unregister();
  });

  test("comment edit registers Escape; fragment cache key carries viewer", () => {
    const thread = readSrc("../../../src/components/community/CommentThread.astro");
    const editStart = thread.indexOf('action === "edit"');
    const editSlice = thread.slice(editStart, thread.indexOf('action === "delete"', editStart));
    expect(editSlice.includes("pushEscape")).toBe(true);
    expect(editSlice.includes("editEscape?.()")).toBe(true); // released on restore

    const layout = readSrc("../../../src/layouts/CommunityLayout.astro");
    // Key = viewer + slug + extra; account change clears the cache.
    expect(/postCacheKey = \(slug: string, extra = ""\) =>\s*`\$\{postCacheViewer\}/.test(layout)).toBe(true);
    expect(layout.includes("postCache.clear()")).toBe(true);
    // One theme icon in the account-menu footer: no mode buttons,
    // no visible theme text, no tooltip on the cycle button.
    expect(layout.includes("data-theme-cycle")).toBe(true);
    expect(layout.includes("data-theme-mode")).toBe(false);
    expect(layout.includes("cm__theme-row")).toBe(false);
    const cycleSlice = layout.slice(layout.indexOf("data-theme-cycle") - 200,
      layout.indexOf("data-theme-cycle") + 200);
    expect(cycleSlice.includes("data-tooltip")).toBe(false);
    expect(/>\s*(Theme|Light|Dark|System)\s*</.test(layout)).toBe(false);
  });

  test("upload preview is a decoration; bubble hides on media selection", () => {
    const wys = readSrc("../src/wysiwyg.ts");
    expect(wys.includes("Decoration.widget")).toBe(true);
    expect(wys.includes("URL.revokeObjectURL")).toBe(true);
    expect(/mediaSelected/.test(wys)).toBe(true);
    expect(wys.includes("showTopLayer(bubble)")).toBe(true);
  });
});

describe("batch D Settings Escape", () => {
  test("auto-focus on a tooltip trigger moves to the dialog, Escape closes", () => {
    // Settings: showModal auto-focuses the Close button, which
    // carries data-tooltip; the tooltip layer then stole the
    // first Escape. openDialog must move focus to the dialog
    // itself so no tooltip layer registers above it.
    const dlg = new FakeDialog() as any;
    dlg.tabIndex = 0;
    const closeBtn = new FakeEl() as any;
    closeBtn.dataset = { tooltip: "Close" };
    const origShow = dlg.showModal.bind(dlg);
    dlg.showModal = () => { origShow(); doc.activeElement = closeBtn; };
    expect(openDialog(dlg, { returnFocus: false })).toBe(true);
    expect(dlg.focused).toBe(true); // focus moved off the tooltip trigger
    expect(dlg.tabIndex).toBe(0); // existing tabindex respected
    escape();
    expect(dlg.open).toBe(false);
    doc.activeElement = null;
  });

  test("auto-focus on a plain field is left alone", () => {
    const dlg = new FakeDialog() as any;
    const field = new FakeEl() as any;
    field.dataset = {};
    const origShow = dlg.showModal.bind(dlg);
    dlg.showModal = () => { origShow(); doc.activeElement = field; };
    openDialog(dlg, { returnFocus: false });
    expect(dlg.focused).toBe(false);
    escape();
    expect(dlg.open).toBe(false);
    doc.activeElement = null;
  });
});

describe("scroll restoration ownership (2026-12-23 contract)", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const walkSrc = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(new URL(dir, import.meta.url))) {
      const path = join(dir, name);
      const url = new URL(path, import.meta.url);
      if (statSync(url).isDirectory()) walkSrc(path, out);
      else if (/\.(ts|tsx|astro)$/.test(name)) out.push(path);
    }
    return out;
  };
  const allSrc = () => [
    ...walkSrc("../src"), ...walkSrc("../../../src"), ...walkSrc("../../payment/src"),
  ];
  const hits = (re: RegExp) => allSrc().filter((path) => re.test(read(path)));

  test("one scroll-lock refcount shared by dialog + non-dialog layers", () => {
    const trigger = new FakeEl() as any;
    doc.activeElement = trigger;
    const dlg = new FakeDialog() as any;
    openDialog(dlg);
    lockScroll(); // viewer/drawer/window layer above the dialog
    closeDialog(dlg);
    expect(body.style.overflow).toBe("hidden"); // layer still holds it
    // Focus return never moves page scroll.
    expect(trigger.focusOpts).toEqual({ preventScroll: true });
    unlockScroll();
    expect(body.style.overflow).toBe("");
    doc.activeElement = null;
  });

  test("guard registers inline before ClientRouter; consumption lives only there", () => {
    const base = read("../../../src/layouts/Base.astro");
    const guardAt = base.indexOf("__cmPopstateGuard");
    expect(guardAt).toBeGreaterThanOrEqual(0);
    expect(guardAt).toBeLessThan(base.indexOf("<ClientRouter"));
    // The guard script is classic inline (runs at parse, before the
    // deferred router module) — ordering is the foundation.
    const guardScript = base.lastIndexOf("<script is:inline>", guardAt);
    expect(guardScript).toBeGreaterThanOrEqual(0);
    expect(base.slice(guardScript, guardAt).includes("</script>")).toBe(false);
    expect(hits(/stopImmediatePropagation/)).toEqual(["../../../src/layouts/Base.astro"]);
  });

  test("history writes have one door each; dead patterns stay dead", () => {
    expect(hits(/replaceState\(\s*null/)).toEqual([]);
    // pushState: post layer entry + the deliberate Manage hash only.
    expect(hits(/\.pushState\(/).sort()).toEqual([
      "../../../src/layouts/CommunityLayout.astro", "../src/admin.tsx",
    ]);
    // Scroll-lock overflow writes: dialog.ts alone.
    expect(hits(/\.style\.overflow\s*=/)).toEqual(["../src/dialog.ts"]);
    // Tab strip moves horizontally only, never the window.
    const layout = read("../../../src/layouts/CommunityLayout.astro");
    expect(layout.includes("tabs.scrollLeft")).toBe(true);
    expect(/\.cm__tab--active"\)\?\.scrollIntoView/.test(layout)).toBe(false);
  });
});
