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
    expect(base).toContain("viewport-fit=cover");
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
    expect(dialog).toContain(
      "max-height:calc(var(--vvh,100dvh) - max(12px,var(--safe-top,env(safe-area-inset-top,0px))))",
    );
    expect(dialog).toContain("bottom:var(--kb-inset,0px)");
    expect(layout).toContain("height:var(--vvh,100dvh)"); // post modal, full height (Henry 2026-12-17)
    expect(feed).toContain('class="composer-dialog cm-work"'); // composer work geometry: sheet owner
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
    // C4: avatar 28 + editor + icon send 44 on one stretched row.
    expect(comments).toContain("grid-template-columns: 28px minmax(0, 1fr) 44px");
    expect(comments).toContain("grid-template-areas:");
    expect(comments).toContain('aria-label="Send comment"');
    // Hint/bar out of the alignment row; editor height capped.
    expect(comments).toContain("#comment-form .wys__bar { display: none; }"); // :global unwrapped in post-modal.css
    expect(comments).toContain("max-height: min(calc(var(--vvh, 100dvh) * 0.3), 260px)");
    // Spans the modal padding at both widths.
    expect(comments).toContain("margin: auto -36px -40px"); // auto top pins bar to modal bottom, no space below
    expect(comments).toContain("margin-inline: -16px");
  });

  test("PostModal phone padding replaces desktop 28/36/40", () => {
    expect(postModal).toContain(
      ".cm-postmodal-content{padding:20px 16px calc(24px + env(safe-area-inset-bottom,0px))}",
    );
    expect(postModal).toContain(".meta--author{padding-right:52px}");
  });
});

describe("N3 visitor sticky join bar", () => {
  test("visitor-only, hidden on plans/checkout/auth/focus", () => {
    expect(layout).toContain("const showJoinBar = !isMember && !isBanned && !focus");
    expect(layout).toContain('activeTab !== "plans"');
    expect(layout).toContain("/\\/(plans|checkout|join|sign-in)\\/?$/");
    expect(layout).toContain('class="cm__join-bar"');
    expect(layout).toContain('hasLeft ? "REJOIN GROUP" : "JOIN GROUP"');
  });

  test("phone-only fixed bar with safe-area + content room", () => {
    expect(layout).toContain(".cm__join-bar{display:none}");
    const phone = layout.slice(layout.indexOf(".cm__join-bar{display:none}"));
    expect(phone).toContain("@media (max-width:640px)");
    expect(phone).toContain("position:fixed;left:0;right:0;bottom:0");
    expect(phone).toContain("var(--safe-bottom,0px)");
    expect(phone).toContain(".cm--join-bar{padding-bottom:calc(144px");
    expect(phone).toContain("min-height:48px");
  });
});

describe("N3 pay copy buttons", () => {
  test("account number and exact total copy raw values, 44px", () => {
    expect(pay).toContain("data-copy={bank.accountNumber}");
    expect(pay).toContain("data-copy={String(view.total)}");
    // Total copy only where the exact unique-code total is payable.
    expect(pay).toContain("{bankMethod && <button");
    expect(pay).toContain("navigator.clipboard.writeText(text)");
    expect(pay).toContain('document.execCommand("copy")'); // fallback
    expect(pay).toContain(".pay-copy{flex:none;display:inline-flex;align-items:center;justify-content:center;min-height:44px");
  });
});
