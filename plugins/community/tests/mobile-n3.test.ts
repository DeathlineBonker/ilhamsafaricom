// Mobile N3 contract (sdq-mobile-extra-locked-banner-audit-contract):
// keyboard --vvh owner, compact in-flow comment bar, PostModal phone
// padding, visitor sticky join bar <=640, pay copy buttons.
// Grep contracts only; keyboard/sheet geometry still needs Henry's
// device screenshots (iOS + Android) before the contract closes.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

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
    expect(base).toContain("interactive-widget=resizes-content");
  });

  test("dialog.ts owns the only visualViewport listener (M-01)", () => {
    expect(dialog).toContain("installViewportSync");
    expect(dialog).toContain('setProperty("--vvh"');
    expect(dialog).toContain('setProperty("--kb-inset"');
    expect(dialog).toContain('vv.addEventListener("resize", sync)');
    expect(layout).toContain("installViewportSync()");
    // One owner: surfaces consume the vars, never listen themselves.
    for (const src of [feed, postModal, comments]) {
      expect(src).not.toContain("visualViewport");
    }
  });

  test("sheets cap to --vvh and sit above the keyboard", () => {
    expect(layout).toContain("height:var(--vvh,100dvh)"); // post modal, full height (Henry 2026-12-17)
  });

  test("composer never autofocuses on a coarse pointer", () => {
    expect(feed).toContain('window.matchMedia("(pointer: coarse)")');
    const open = feed.slice(feed.indexOf("openBtn?.addEventListener"));
    expect(open.indexOf("(pointer: coarse)")).toBeLessThan(open.indexOf("titleInput?.focus()"));
  });
});

describe("N3 comment bar compact + PostModal phone padding", () => {
  test("comment form in flow at thread end, one compact row", () => {
    // Henry 2026-12-17 evening: below the latest comment, never a
    // floating/sticky bar; the form itself is static.
    expect(comments).toContain("#comment-form {\n    position: static;");
    // Batch F: avatar 32 (same as comment avatar, one left line) + editor + icon send 44.
    expect(comments).toContain("grid-template-columns: 32px minmax(0, 1fr) 44px");
    expect(comments).toContain("grid-template-areas:");
    expect(comments).toContain('aria-label="Send comment"');
    // Hint/bar out of the alignment row; editor height capped.
    expect(comments).toContain("#comment-form .wys__bar { display: none; }"); // :global unwrapped in post-modal.css
    expect(comments).toContain("max-height: min(calc(var(--vvh, 100dvh) * 0.3), 260px)");
    // Spans the modal padding at both widths. Batch J: bottom
    // margin reads the one bottom variable (auto top pins bar to
    // modal bottom, no space below); bleed width is explicit.
    expect(comments.includes("margin: auto -36px calc(-1 * var(--postmodal-bottom-pad))")).toBe(true);
    expect(comments.includes("width: calc(100% + 72px); max-width: none")).toBe(true);
    expect(comments.includes("margin-inline: calc(-1 * var(--spacing-4)); width: calc(100% + 32px)")).toBe(true);
  });

  test("PostModal phone padding replaces desktop 28/36/40", () => {
    // Batch J: phone overrides the bottom variable once; padding
    // and composer margin both read it, safe-area counted once.
    expect(postModal).toContain(
      ".cm-postmodal-content{--postmodal-bottom-pad:calc(var(--spacing-6) + env(safe-area-inset-bottom,0));padding:var(--spacing-5) var(--spacing-4) var(--postmodal-bottom-pad)}",
    );
    expect(postModal).toContain(".meta--author{padding-right:var(--spacing-13)}");
  });
});

describe("N3 visitor sticky join bar", () => {
  test("visitor-only, hidden on plans/checkout/auth/focus", () => {
    expect(layout).toContain("const showJoinBar = !isMember && !isBanned && !focus");
    expect(layout).toContain('activeTab !== "plans"');
    expect(layout).toContain("/\\/(plans|checkout|join|sign-in)\\/?$/");
    expect(layout).toContain('class="cm__join-bar"');
    // LT-05 anon join-bar label (Sign in, REJOIN kept): guarded in
    // one-sign-in-door-s2.test.ts on the same layout source;
    // duplicate removed (guard I).
  });

  test("phone-only fixed bar with safe-area + content room", () => {
    expect(layout).toContain(".cm__join-bar{display:none}");
    const phone = layout.slice(layout.indexOf(".cm__join-bar{display:none}"));
    expect(phone).toContain("@media (max-width:640px)");
    expect(phone).toContain("position:fixed;left:0;right:0;bottom:0");
    expect(phone).toContain("var(--safe-bottom)");
    expect(phone).toContain(".cm--join-bar{padding-bottom:calc(144px");
    expect(phone).toContain("min-height:48px");
  });
});

describe("N3 pay copy buttons", () => {
  test("account number and exact total copy raw values, 44px", () => {
    expect(pay).toContain("data-copy={bank.accountNumber}");
    expect(pay).toContain("data-copy={String(view.total)}");
    // Total copy only where the exact unique-code total is payable:
    // the total Copy button sits inside the bankMethod conditional.
    expect(/\{bankMethod && \(\s*<button[^>]*data-copy=\{String\(view\.total\)\}/
      .test(pay)).toBe(true);
    expect(pay).toContain("navigator.clipboard.writeText(text)");
    expect(pay).toContain('document.execCommand("copy")'); // fallback
    // Rebuild LT-09 (contract §3): old pay-* namespace dead; the new
    // copy button keeps a >=44px target (parsed, not string-locked).
    expect(pay).not.toContain(".pay-copy");
    const copyRule = pay.match(/\.chk-copy\{([^}]*)\}/)?.[1] ?? "";
    expect(Number(copyRule.match(/min-height:(\d+)px/)?.[1] ?? 0))
      .toBeGreaterThanOrEqual(44);
  });
});
