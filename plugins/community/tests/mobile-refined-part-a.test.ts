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
  const owner = layout.slice(layout.indexOf("Mobile modal two classes"));

  test("sheet class is the default: hug, radius 16 top, kb-aware", () => {
    expect(owner).toContain(
      "@media (max-width:640px), (orientation:landscape) and (max-height:500px)",
    );
    expect(owner).toContain("width:100dvw !important;max-width:100dvw !important;height:fit-content !important");
    expect(owner).toContain("border-radius:16px 16px 0 0 !important");
    expect(owner).toContain("bottom:var(--kb-inset,0px) !important");
    expect(owner).toContain(
      "max-height:calc(var(--vvh,100dvh) - max(12px,var(--safe-top,0px))) !important",
    );
  });

  test("work class fullscreen 100dvw x var(--vvh), radius 0, no gap", () => {
    for (const cls of [
      "dialog.cm__post-modal", "dialog.composer-dialog",
      "dialog.cm__settings", "dialog.event-modal",
      "dialog.event-editor", "dialog.cm-window", "dialog.cm__lightbox",
    ]) {
      expect(owner).toContain(cls);
    }
    expect(owner).toContain(
      "height:var(--vvh,100dvh) !important;max-height:var(--vvh,100dvh) !important",
    );
    expect(owner).toContain("border:0 !important;border-radius:0 !important");
    // Old all-sheet contract is gone.
    expect(layout).not.toContain("EVERY dialog is a bottom sheet");
  });

  test("report picker sheet caps ~85% with sticky Cancel", () => {
    expect(owner).toContain('dialog[aria-label="Report content"]');
    expect(owner).toContain("max-height:calc(var(--vvh,100dvh)*.85) !important");
    expect(owner).toContain(
      'dialog[aria-label="Report content"] > button:last-child',
    );
    expect(owner).toContain("position:sticky;bottom:0;width:100%;min-height:52px !important");
  });

  test("gate sheet cover is a short banner, CTA stays reachable", () => {
    expect(owner).toContain(".gate-modal__cover){height:150px;overflow:hidden}");
    expect(owner).toContain(
      ".gate-modal__cover img){height:100% !important;object-fit:cover !important}",
    );
  });

  test("delete sheet buttons stack, danger on top", () => {
    expect(owner).toContain(".delete-dialog__row){flex-direction:column !important}");
    expect(owner).toContain(".delete-dialog__danger){order:-1}");
  });

  test("backdrop click survives inner clicks (no {once:true})", () => {
    for (const p of ["index.astro", "calendar.astro", "members.astro"]) {
      expect(page(p)).not.toContain(
        "if (e.target === dlg) dlg.close(); }, { once: true }",
      );
      expect(page(p)).toContain(
        'dlg?.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });',
      );
    }
  });
});

describe("§3 confirm sheet (confirm-dialog.ts)", () => {
  test("stacked full-width 52px, confirm/alt above Cancel, no X", () => {
    expect(confirm).toContain("dialog.cm-confirm{left:0 !important");
    expect(confirm).toContain("width:100dvw !important");
    expect(confirm).toContain("border-radius:16px 16px 0 0 !important");
    expect(confirm).toContain(".cm-confirm__row{flex-direction:column !important");
    expect(confirm).toContain(".cm-confirm__row button{width:100%;min-height:52px !important}");
    expect(confirm).toContain(".cm-confirm__ok{order:1}");
    expect(confirm).toContain(".cm-confirm__alt{order:2}");
    expect(confirm).toContain(".cm-confirm__cancel{order:3}");
    // Escape/backdrop remain cancel, never the alt action.
    expect(confirm).toContain('dlg.addEventListener("click", (e) => { if (e.target === dlg) done("cancel"); });');
  });
});

describe("§3 Manage two classes (admin/styles.ts)", () => {
  test("window fullscreen, short dialog sheet without side margin", () => {
    expect(styles).toContain(
      ".cm-root dialog.cm-window{left:0;right:0;bottom:var(--kb-inset,0px);top:auto;translate:none;margin:0;width:100dvw;max-width:100dvw;height:var(--vvh,100dvh);max-height:var(--vvh,100dvh);border:0;border-radius:0}",
    );
    expect(styles).toContain(
      ".cm-root dialog.cm-dialog{left:0;right:0;bottom:var(--kb-inset,0px);top:auto;translate:none;margin:0;width:100dvw;max-width:100dvw;height:fit-content;",
    );
    expect(styles).toContain(
      ".cm-dialog .cm-actions{flex-direction:column;align-items:stretch;flex-wrap:nowrap}",
    );
    expect(styles).toContain(
      ".cm-dialog .cm-actions button{width:100%;min-height:52px;margin:0;flex:none}",
    );
  });
});
