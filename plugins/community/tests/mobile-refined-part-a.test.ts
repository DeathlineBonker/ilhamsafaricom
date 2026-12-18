// Mobile refined PART A (contract refine §3+§4): session 14 days,
// modal two classes on phone -- work dialogs fullscreen, short
// decisions / report picker / gate as hug sheets. Grep contracts
// only; geometry still needs the device screenshot matrix.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const config = read("../../../astro.config.mjs");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const confirm = read("../src/confirm-dialog.ts");
const dialog = read("../src/dialog.ts");
const styles = read("../src/admin/styles.ts");
const page = (p: string) => read(`../../../src/pages/community/[slug]/${p}`);

describe("§4 session sliding hard cap", () => {
  test("idle 14d sliding in driver, ttl/cookie = 90d hard cap, once each", () => {
    expect(config).toContain("session: {");
    expect(config).toContain("idleTtl: 1209600, hardCapTtl: 7776000");
    expect(config.match(/ttl: 7776000/g)).toHaveLength(1);
    expect(config.match(/cookie: \{ maxAge: 7776000 \}/g)).toHaveLength(1);
    // Session block sits after the adapter, before integrations.
    expect(config.indexOf("adapter: cloudflare()")).toBeLessThan(
      config.indexOf("session: {"),
    );
    expect(config.indexOf("session: {")).toBeLessThan(
      config.indexOf("integrations:"),
    );
  });
});

describe("§3 modal two classes (community host)", () => {
  const owner = dialog.slice(dialog.indexOf("DIALOG_SHEET_CSS"));

  test("sheet class is the default: hug, radius 16 top, kb-aware", () => {
    expect(owner).toContain(
      "@media(max-width:640px),(orientation:landscape) and (max-height:500px)",
    );
    expect(owner).toContain("width:100dvw;max-width:100dvw;height:fit-content");
    expect(owner).toContain("border-radius:16px 16px 0 0");
    expect(owner).toContain("bottom:var(--kb-inset,0px)");
    expect(owner).toContain(
      "max-height:calc(var(--vvh,100dvh) - max(12px,var(--safe-top,env(safe-area-inset-top,0px))))",
    );
  });

  test("work class fullscreen 100dvw x var(--vvh), radius 0, no gap", () => {
    // Work surfaces carry cm-work (class contract, dialog.ts header).
    expect(owner).toContain(":is(.cm dialog.cm-work,.cm-root dialog.cm-work)");
    expect(layout).toContain('class="cm__post-modal cm-work"');
    expect(layout).toContain('class="cm__settings cm-work"');
    expect(owner).toContain(
      "height:var(--vvh,100dvh);max-height:var(--vvh,100dvh)",
    );
    expect(owner).toContain("border:0;border-radius:0");
    // Old all-sheet contract is gone.
    expect(layout).not.toContain("EVERY dialog is a bottom sheet");
  });

  test("report picker sheet caps ~85% with sticky Cancel", () => {
    expect(owner).toContain(".cm dialog.cm-report{max-height:calc(var(--vvh,100dvh)*.85)}");
    expect(owner).toContain(".cm dialog.cm-report>button:last-child");
    expect(owner).toContain("position:sticky;bottom:0;width:100%;min-height:52px");
  });

  test("gate sheet cover is a short banner, CTA stays reachable", () => {
    expect(owner).toContain(".gate-modal__cover{height:150px;overflow:hidden}");
    expect(owner).toContain(
      ".gate-modal__cover img{height:100%;object-fit:cover}",
    );
  });

  test("dead delete-dialog CSS is gone (slice 1 confirm replaced it)", () => {
    expect(owner).not.toContain("delete-dialog");
    expect(layout).not.toContain("delete-dialog");
    expect(read("../../../src/styles/post-modal.css")).not.toContain("delete-dialog");
  });

  test("backdrop click survives inner clicks (no {once:true})", () => {
    for (const p of ["index.astro", "calendar.astro", "members.astro"]) {
      expect(page(p)).not.toContain(
        "if (e.target === dlg) dlg.close(); }, { once: true }",
      );
      // Kontrak F slice 1: backdrop-close is dialog.ts wiring,
      // registered once per open (behavior: dialog-primitives-f).
      expect(page(p)).toContain("openDialog(dlg");
      expect(page(p)).not.toContain('addEventListener("click", (e) => { if (e.target === dlg)');
    }
  });
});

describe("§3 confirm sheet (confirm-dialog.ts)", () => {
  test("stacked full-width 52px, confirm/alt above Cancel, no X", () => {
    expect(dialog).toContain(":is(.cm dialog.cm-sheet,.cm-root dialog.cm-sheet,dialog.cm-confirm){left:0");
    expect(dialog).toContain("width:100dvw;max-width:100dvw;height:fit-content");
    expect(dialog).toContain("border-radius:16px 16px 0 0");
    expect(dialog).toContain(":is(.cm-confirm__row,.cm-root .cm-dialog .cm-actions){flex-direction:column");
    expect(dialog).toContain("button{width:100%;min-height:52px;margin:0;flex:none}");
    expect(dialog).toContain(".cm-confirm__ok{order:1}");
    expect(dialog).toContain(".cm-confirm__alt{order:2}");
    expect(dialog).toContain(".cm-confirm__cancel{order:3}");
    // Escape/backdrop remain cancel, never the alt action.
    expect(confirm).toContain('onRequestClose: () => { done("cancel"); return false; }');
  });
});

describe("§3 Manage two classes (admin/styles.ts)", () => {
  test("window fullscreen, short dialog sheet without side margin", () => {
    // Geometry is dialog.ts DIALOG_SHEET_CSS; admin/styles delivers it.
    expect(styles).toContain("DIALOG_SHEET_CSS");
    expect(dialog).toContain(".cm-root dialog.cm-work{left:0;right:0;top:auto;bottom:var(--kb-inset,0px)");
    expect(dialog).toContain(":is(.cm dialog.cm-sheet,.cm-root dialog.cm-sheet,dialog.cm-confirm)");
    expect(dialog).toContain(
      ":is(.cm-confirm__row,.cm-root .cm-dialog .cm-actions){flex-direction:column;flex-wrap:nowrap;align-items:stretch}",
    );
  });
});
