// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const index = read("../../../src/pages/community/[slug]/index.astro");
const post = read("../../../src/pages/community/[slug]/feed/[post].astro");
const checkout = read("../../../src/pages/community/[slug]/checkout.astro");
const styles = read("../src/admin/styles.ts");
const confirm = read("../src/confirm-dialog.ts");

describe("all-modals audit fixes", () => {
  test("every community dialog centers explicitly, post modal included", () => {
    expect(layout).toContain(":global(.cm dialog){position:fixed;left:50%;top:50%;translate:-50% -50%");
    expect(layout.match(/translate:-50% -50%/g)).toHaveLength(1); // single global centering, no per-surface double translate
    expect(layout).toContain("overflow-x:hidden");
  });
  test("post modal is native dialog, no iframe embed", () => {
    expect(layout).toContain('id="cm-post-content"');
    expect(layout).not.toContain("cm-post-frame");
  });
  test("composer escape closes, cancel confirms discard", () => {
    // Kontrak F slice 1: composer opens via openDialog with an
    // Escape veto while an editor menu/form layer is visible.
    expect(index).toContain("openDialog(dialog");
    expect(index).toContain("onRequestClose");
    expect(index).toContain("Discard this draft?");
  });
  test("confirm modal replaces native confirm on member surfaces", () => {
    // Centering is the one sheet owner (dialog.ts); confirm ensures
    // it is delivered in hosts without CommunityLayout.
    expect(confirm).toContain("DIALOG_SHEET_CSS");
    expect(read("../src/dialog.ts")).toContain("dialog.cm-confirm{position:fixed;left:50%;top:50%;translate:-50% -50%;margin:0;");
    for (const src of [layout, index]) expect(src).not.toContain("confirm(\"Leave");
  });
  test("checkout has back link and wraps overflow", () => {
    expect(checkout).toContain("Back to plans");
    expect(checkout).toContain("overflow-wrap:anywhere");
  });
  test("admin window has real height, scrolling body, contained tables", () => {
    expect(styles).toContain("height:min(calc(var(--vvh,100dvh)*.92),960px)"); // M-01 visible height
    expect(styles).toContain(".cm-window-body{flex:1 1 auto");
    expect(styles).toContain("overscroll-behavior-x:contain");
  });
});
