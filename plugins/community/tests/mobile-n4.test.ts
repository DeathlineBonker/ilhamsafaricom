// N4 geometry polish (mobile-extra contract): landscape layer,
// calendar chip tablet, tablet cap, feed spacing, zoom leaks,
// classroom sisa. Grep contracts only; geometry still needs the
// device screenshot matrix (landscape 844x390, tablet 768/834/1024,
// drawer lock row) before the contract closes.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const calendar = read("../../../src/pages/community/[slug]/calendar.astro");
const course = read("../../../src/pages/community/[slug]/classroom/[course].astro");
const profile = read("../../../src/pages/community/[slug]/profile.astro");
const wysiwyg = read("../src/wysiwyg.ts");
const dialog = read("../src/dialog.ts");

describe("N4 landscape layer", () => {
  test("landscape phone gets two-class dialogs + sticky tabs + 44px tabs", () => {
    const block = layout.slice(layout.indexOf("N4 geometry polish"));
    expect(block).toContain("@media (orientation:landscape) and (max-height:500px)");
    // Dialog geometry lives in the two-class owner (contract refine §3),
    // which covers short landscape with the same treatment as <=640.
    const owner = dialog.slice(dialog.indexOf("DIALOG_SHEET_CSS"));
    expect(owner).toContain("(orientation:landscape) and (max-height:500px)");
    expect(owner).toContain(":is(.cm dialog.cm-sheet");
    expect(block).toContain(".cm__tabs{position:sticky");
    expect(block).toContain(".cm__tab{min-height:var(--tap-target)}");
  });

  test("account menu is capped and scrolls (Sign out reachable)", () => {
    expect(layout).toContain(
      ".cm__me-menu{max-height:calc(var(--vvh,100dvh) - 76px);overflow-y:auto",
    );
    expect(layout).toContain(".cm__me-menu{max-height:calc(var(--vvh,100dvh) - 64px)}");
  });
});

describe("N4 tablet cap + feed spacing", () => {
  test("reading surfaces capped at 720 on tablet, grid surfaces not", () => {
    expect(layout).toContain('data-tab={activeTab}');
    expect(layout).toContain('.cm[data-tab="community"] .cm__main');
    expect(layout).toContain("max-width:720px;justify-self:center");
    const block = layout.slice(layout.indexOf("Tablet cap"));
    expect(block).not.toContain('data-tab="calendar"');
    expect(block).not.toContain('data-tab="classroom"');
    expect(block).not.toContain('data-tab="plans"');
  });

  test("phone shell chrome tightened", () => {
    const block = layout.slice(layout.indexOf("Feed spacing"));
    expect(block).toContain(".cm{padding-top:max(var(--spacing-3),var(--safe-top))}");
    expect(block).toContain(".cm__tabs{margin-top:var(--spacing-3)}");
    expect(block).toContain(".cm__grid{margin-top:var(--spacing-3-5)}");
  });
});

describe("N4 calendar chip tablet", () => {
  test("chip is a 34px target at 641-1024, outranking min-height:0", () => {
    expect(calendar).toContain(
      ".cal-grid .cal-chip { display: flex; align-items: center; min-height: 34px;",
    );
  });
});

describe("N4 zoom leaks", () => {
  test("search header, referral, alt-image inputs are 16px", () => {
    expect(layout).toContain(".cm__search input{font-size:var(--font-size-base)}");
    expect(profile).not.toContain("color: inherit; font-size: 13px; }");
    expect(wysiwyg).toContain(".wys__alt input{");
    expect(wysiwyg).toContain("min-height:var(--tap-target);border-radius:9px");
    expect(wysiwyg).not.toContain("font-size:15px}");
  });

  test("retry + alt buttons are 44px targets", () => {
    expect(wysiwyg).toContain(".wys__status button{min-height:var(--tap-target);min-width:var(--tap-target);");
    expect(wysiwyg).toContain(".wys__alt button{min-height:var(--tap-target);min-width:var(--tap-target);");
  });
});

describe("N4 classroom sisa", () => {
  test("drawer lock label sits below the title, not beside it", () => {
    expect(course).toContain('class="side__lesson-title"');
    expect(course).toContain(
      ".side__lesson{min-height:var(--tap-target);display:flex;flex-direction:column;",
    );
  });

  test("mark-as-done repeated above prev/next, one synced state", () => {
    expect(course.match(/data-lesson=\{current\.id\}/g)?.length).toBe(2);
    expect(course).toContain('class="done-row"');
    expect(course).toContain("siblings.forEach((b) => { b.disabled = true; })");
    expect(course).toContain("for (const b of siblings)");
  });

  test("prev card carries the lock label like next", () => {
    expect(course).toContain("!gateFor(nav.prev).allowed");
    expect(course).toContain("!gateFor(nav.next).allowed");
  });

  test("lesson video is registry markup, no eager iframe, gate first (R4)", () => {
    expect(course).not.toContain("lesson-video");
    expect(course).not.toContain("videoEmbedUrl");
    // Denied readers never receive the embed URL.
    expect(course).toContain("if (!currentGate.allowed");
  });

  test("dead CSS + dead previewText removed, fade anchored", () => {
    expect(course).not.toContain("previewText");
    expect(course).not.toContain(".lesson .body ul[data-type=");
    expect(course).not.toContain(".body a.mention-chip {");
    expect(course).not.toContain(".lesson h1{");
    expect(course).toContain(".lesson__head h3{font-size:var(--font-size-xl);");
    expect(course).toContain('class="gate__preview-wrap"');
    expect(course).toContain("height: min(140px, 100%)");
    expect(course).not.toContain("margin-top: -140px");
  });
});
