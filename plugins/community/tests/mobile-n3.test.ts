// Mobile N3 contract: keyboard --vvh owner, compact in-flow comment
// bar, PostModal phone padding, visitor sticky join bar <=640, pay
// copy buttons. Fase 3E guard conversion: parsed CSS values, counts
// and absence locks; rendered geometry via Playwright smoke +
// Henry's device screenshots (iOS + Android).
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cssPx as px, cssRule as rule, cssRules as rules } from "./helpers/css-rule";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const base = read("../../../src/layouts/Base.astro");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const feed = read("../../../src/pages/community/[slug]/index.astro");
const postModal = read("../../../src/components/community/PostModal.astro")
  + read("../../../src/styles/post-modal.css");
const comments = read("../../../src/components/community/CommentThread.astro")
  + read("../../../src/styles/post-modal.css");
const pay = read("../../payment/src/PayPage.astro");
const dialog = read("../src/dialog.ts");

describe("N3 keyboard: one visualViewport owner", () => {
  test("viewport meta resizes content for Android keyboard", () => {
    const meta = base.match(/<meta name="viewport" content="([^"]*)"/)?.[1] ?? "";
    expect(meta.split(",").map((s) => s.trim()))
      .toContain("interactive-widget=resizes-content");
  });

  test("dialog.ts owns the only visualViewport listener (M-01)", () => {
    expect(dialog.match(/installViewportSync/g)?.length)
      .toBeGreaterThanOrEqual(1);
    const props = [...dialog.matchAll(/setProperty\("(--[a-z-]+)"/g)]
      .map((m) => m[1]);
    expect(props).toContain("--vvh");
    expect(props).toContain("--kb-inset");
    expect(dialog.match(/addEventListener\("resize"/g)?.length)
      .toBeGreaterThanOrEqual(1);
    expect(layout.match(/installViewportSync\(\)/g)?.length).toBe(1);
    // One owner: surfaces consume the vars, never listen themselves.
    for (const src of [feed, postModal, comments])
      expect(src).not.toContain("visualViewport");
  });

  test("sheets cap to --vvh and sit above the keyboard", () => {
    const heights = [...layout.matchAll(/height:var\(--vvh,100dvh\)/g)];
    expect(heights.length).toBeGreaterThanOrEqual(1);
  });

  test("composer never autofocuses on a coarse pointer", () => {
    const open = feed.slice(feed.indexOf("openBtn?.addEventListener"));
    const coarse = open.indexOf("(pointer: coarse)");
    expect(coarse).toBeGreaterThanOrEqual(0);
    expect(coarse).toBeLessThan(open.indexOf("titleInput?.focus()"));
  });
});

describe("N3 comment bar compact + PostModal phone padding", () => {
  test("comment form in flow at thread end, one compact row", () => {
    // Henry 2026-12-17: below the latest comment, never floating.
    const forms = rules(comments, "#comment-form");
    expect(forms.map((f) => f.position)).toContain("static");
    const compact = forms.find((f) => f["grid-template-columns"]);
    const cols = (compact?.["grid-template-columns"] ?? "")
      .split(/\s+/).filter(Boolean);
    expect(cols).toEqual(["32px", "minmax(0,", "1fr)", "44px"]);
    expect(compact?.["grid-template-areas"]).toBeTruthy();
    expect(comments.match(/aria-label="Send comment"/g)?.length).toBe(1);
    expect(rule(comments, "#comment-form .wys__bar").display).toBe("none");
    expect(forms.map((f) => px(f["max-height"]))).toContain(260);
  });

  test("PostModal phone padding replaces desktop 28/36/40", () => {
    const contents = rules(postModal, ".cm-postmodal-content");
    expect(contents.map((c) => c["--postmodal-bottom-pad"] ?? "")
      .some((v) => v.includes("env(safe-area-inset-bottom"))).toBe(true);
    expect(contents.map((c) => c.padding ?? "")
      .some((v) => v.includes("var(--postmodal-bottom-pad)"))).toBe(true);
    expect(px(rule(postModal, ".meta--author")["padding-right"]))
      .toBeNaN(); // token spacing, not a px literal
    expect(rule(postModal, ".meta--author")["padding-right"])
      .toBe("var(--spacing-13)");
  });
});

describe("N3 visitor sticky join bar", () => {
  test("visitor-only, hidden on plans/checkout/auth/focus", () => {
    const decl = layout.match(/const showJoinBar = ([^;]+);/)?.[1] ?? "";
    for (const term of ["!isMember", "!isBanned", "!focus",
      'activeTab !== "plans"'])
      expect(decl.split("&&").map((s) => s.trim())).toContain(term);
    expect(layout.split("plans|checkout|join|sign-in").length - 1).toBe(1);
    expect(layout.match(/cm__join-bar/g)?.length)
      .toBeGreaterThanOrEqual(1);
  });

  test("phone-only fixed bar with safe-area + content room", () => {
    // Base rule hides it; the <=640 layer fixes it to the bottom.
    const first = layout.indexOf(".cm__join-bar{display:none}");
    expect(first).toBeGreaterThanOrEqual(0);
    const phone = layout.slice(first);
    expect(phone.match(/@media \(max-width:640px\)/g)?.length)
      .toBeGreaterThanOrEqual(1);
    const bar = rule(phone, ".cm__join-bar");
    expect(bar.position).toBe("fixed");
    expect(bar.bottom).toBe("0");
    expect(bar.padding).toContain("var(--safe-bottom)");
    expect(px(rule(phone, ".cm--join-bar")["padding-bottom"])).toBe(144);
    const heights = [...phone.matchAll(/min-height:(\d+)px/g)]
      .map((m) => Number(m[1]));
    expect(Math.max(...heights)).toBeGreaterThanOrEqual(48);
  });
});

describe("N3 pay copy buttons", () => {
  test("account number and exact total copy raw values, 44px", () => {
    const copies = [...pay.matchAll(/data-copy=\{([^}]*)\}/g)]
      .map((m) => m[1]);
    expect(copies).toContain("bank.accountNumber");
    expect(copies).toContain("String(view.total)");
    // Total copy only where the exact unique-code total is payable:
    // the total Copy button sits inside the bankMethod conditional.
    expect(/\{bankMethod && \(\s*<button[^>]*data-copy=\{String\(view\.total\)\}/
      .test(pay)).toBe(true);
    expect(pay.match(/navigator\.clipboard\.writeText/g)?.length).toBe(1);
    expect(pay.match(/execCommand\("copy"\)/g)?.length).toBe(1);
    expect(pay).not.toContain(".pay-copy");
    expect(px(rule(pay, ".chk-copy")["min-height"]))
      .toBeGreaterThanOrEqual(44);
  });
});
