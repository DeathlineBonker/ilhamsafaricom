// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Stage 7 slice A (LT-06/07/08, Henry live findings 2026-12-18):
// Calendar rail same as feed in both views/login states; signed-out
// rail label was plain "Sign in"; phase H1 (Henry 2026-12-20)
// capture CTA became "Join free" (honest price when paid), header
// signed-out door shows a visible "Sign in" label, not icon-only.
// One system: CommunityLayout owns rail + header; Calendar only
// stops opting out of the rail.
const src = (path: string) => readFileSync(path, "utf8");
const layout = src("src/layouts/CommunityLayout.astro");
const calendar = src("src/pages/community/[slug]/calendar.astro");

describe("Stage 7 LT-06 calendar rail", () => {
  test("calendar does not opt out of the rail in grid view", () => {
    expect(calendar).toContain('activeTab="calendar">');
    expect(calendar).not.toContain("rail={view");
    expect(calendar).not.toContain("rail={false}");
    // Layout default is rail on, same as the feed page.
    expect(layout).toContain("rail = true");
    expect(layout).toContain("{rail && railInfo && (");
  });
});

describe("Stage 7 LT-07 signed-out rail label", () => {
  test("rail/join-bar CTA is Join free, honest price when paid", () => {
    // Batch D: free only when actually free; paid names the
    // target tier; unknown price never reads free.
    expect(layout).toContain('joinPrice === "Free" ? "Join free"');
    expect(layout).not.toContain('!joinPrice || joinPrice === "Free"');
    expect(layout.indexOf("joinPromise.tierLabel")).toBeGreaterThan(-1);
    expect(layout).not.toContain("Sign in · ${joinPrice}");
    expect(layout).toContain('hasLeft ? "Rejoin" : joinLabel');
    // Mobile join bar: price text only for a signed-in non-member.
    expect(layout).toContain("{shellUser && joinPrice &&");
  });
});

describe("Stage 7 LT-08 signed-out header label", () => {
  test("persona door renders visible Sign in text in a pill", () => {
    expect(layout).toContain('<a class="cm__persona" href={personaHref}');
    expect(layout).toContain("<span>Sign in</span>");
    // Pill geometry: 44px tall, auto width (not the old 44px circle).
    expect(layout).toContain(".cm__persona{display:inline-flex");
    expect(layout).toContain("height:var(--tap-target);padding:0 var(--spacing-3-5)");
    expect(layout).not.toContain(
      ".cm__persona{display:inline-flex;align-items:center;justify-content:center;width:44px",
    );
  });
});
