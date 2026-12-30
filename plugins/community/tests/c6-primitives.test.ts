// Geometry reason (mega P2): safe core primitives + one token owner; retained locks pin token/primitive wiring.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const layout = read("../../../src/layouts/CommunityLayout.astro");
const manageCss = read("../../../src/styles/manage.css");
const page = (p: string) => read(`../../../src/pages/community/[slug]/${p}`);

describe("C6 safe core primitives", () => {
  test("canonical primitives + z tokens live once in CommunityLayout", () => {
    for (const cls of ["cm-btn", "cm-card", "cm-input", "cm-pill", "cm-empty"]) {
      expect(layout).toContain(`.cm .${cls}:not(.cm-root *)`);
    }
    for (const z of ["--cm-z-sticky:var(--z-sticky)", "--cm-z-menu:var(--z-menu)", "--cm-z-popover:var(--z-popover)", "--cm-z-toast:var(--z-toast)"]) {
      expect(layout).toContain(z);
    }
  });

  test(".cm-empty adopted everywhere; only calendar keeps its margin (D4)", () => {
    expect(layout).toContain(":global(.cm .cm-empty:not(.cm-root *)){color:var(--color-muted);border:1px dashed");
    expect(layout).not.toContain(":global(.cm .empty)");
    for (const p of ["index.astro", "members.astro", "leaderboard.astro", "quests.astro",
      "calendar.astro", "classroom/index.astro", "classroom/[course].astro"]) {
      expect(page(p)).not.toContain('class="empty"');
      expect(page(p)).toContain("cm-empty");
    }
    expect(page("calendar.astro")).toContain(".cm-empty { margin: var(--spacing-4-5) var(--spacing-0-5) var(--spacing-1); }");
  });

  test("profile dialog base is not duplicated in index/members", () => {
    expect(layout).toContain(":global(dialog.profile){");
    for (const p of ["index.astro", "members.astro"]) {
      expect(page(p)).not.toContain(".profile { box-sizing");
      expect(page(p)).not.toContain(".profile::backdrop");
    }
  });

  test("Manage shadcn vars alias theme tokens; no second palette", () => {
    // Mega M1-M7: admin/styles.ts deleted; manage.css aliases only.
    expect(manageCss).toContain("--color-background: var(--color-bg)");
    expect(manageCss).toContain("--color-primary: var(--color-brand)");
    expect(manageCss).toContain("--color-destructive: var(--color-danger-solid)");
    expect(manageCss.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });
});

// Batch 1 token pemilik tunggal (Henry, 2026-12-19): state/link/
// points/danger/toggle/secondary text have one owner in tokens.css
// (+ brand values in theme.css). Generic blue is retired. Hex
// literals outside the token owners only shrink: ceilings below are
// the post-batch counts (mask #000, video/blend #fff, and literal
// fallbacks for the EmDash-admin host, which loads no site tokens).
describe("batch 1 token owner", () => {
  const surfaces: Record<string, number> = {
    "../../../src/layouts/CommunityLayout.astro": 8,
    "../../../src/styles/post-modal.css": 0,
    "../../../src/styles/rich-body.css": 4,
    "../../../src/styles/plugin-admin.css": 0,
    "../../../src/components/community/Avatar.astro": 0,
    "../../../src/components/community/PostCard.astro": 1,
    "../../../src/pages/community/[slug]/index.astro": 0,
    "../../../src/pages/community/[slug]/plans.astro": 0,
    "../../../src/pages/community/[slug]/about.astro": 0,
    "../../../src/pages/community/[slug]/leaderboard.astro": 0,
    "../../../src/pages/community/[slug]/members.astro": 0,
    "../../../src/pages/community/[slug]/notifications.astro": 0,
    "../../../src/pages/community/[slug]/quests.astro": 0,
    "../../../src/pages/community/[slug]/profile.astro": 0,
    "../../../src/pages/community/[slug]/classroom/index.astro": 1,
    "../../../src/pages/community/[slug]/classroom/[course].astro": 2,
    "../../../src/pages/community/[slug]/calendar.astro": 0,
    "../../../src/pages/community/[slug]/search.astro": 0,
    "../../../src/pages/community/[slug]/checkout.astro": 0,
    "../../../src/styles/manage.css": 0,
  };

  test("generic blue retired; hex literals only shrink", () => {
    for (const [path, ceiling] of Object.entries(surfaces)) {
      const text = read(path).replace(/PR #\d+/g, "PR");
      expect(text.toLowerCase()).not.toContain("#2563eb");
      expect(text.toLowerCase()).not.toContain("#175cd3");
      const hexes = text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
      expect(hexes.length).toBeLessThanOrEqual(ceiling);
    }
  });

  test("state tokens live in tokens.css, brand values in theme.css", () => {
    const tokens = read("../../../src/styles/tokens.css");
    for (const name of ["--color-link", "--color-points", "--color-liked",
      "--color-toggle", "--color-on-toggle", "--color-danger-solid",
      "--color-on-danger", "--color-highlight", "--color-on-highlight"]) {
      expect(tokens).toContain(`${name}:`);
    }
    const theme = read("../../../src/styles/theme.css");
    expect(theme).toContain("--color-muted: light-dark(#6B655C, #9A948A)");
    expect(theme).toContain("--color-danger: light-dark(#C0392B, #E5735F)");
  });

  test("liked/toggle/danger/link/secondary contrast >= 4.5 both modes", () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    // theme.css brand values: bg/surface/brand/muted/danger/on-brand
    const pairs: [string, string][] = [
      ["#3F5244", "#FBF9F5"], ["#7C9282", "#181816"], // link/points/liked
      ["#7C9282", "#23221E"], // liked on dark surface
      ["#FBF9F5", "#1C1A18"], ["#181816", "#EAE6DF"], // toggle pair
      ["#C0392B", "#FBF9F5"], ["#E5735F", "#23221E"], // danger text
      ["#FFFFFF", "#C0392B"], // on-danger on danger-solid
      ["#6B655C", "#F4F0E8"], ["#9A948A", "#23221E"], // muted secondary
      ["#FBF9F5", "#3F5244"], ["#181816", "#7C9282"], // on-brand (highlight alias)
    ];
    for (const [fg, bg] of pairs) expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("batch 2 primitives one owner", () => {
  test("Manage card spacing lives in ui/card; tabs repeat nothing", () => {
    const card = read("../../../src/components/ui/card.tsx");
    expect(/mt-8 rounded-xl border bg-card p-6/.test(card)).toBe(true);
    for (const t of ["ClassroomTab", "EventsTab", "MembersTab", "OverviewTab",
      "PlansTab", "QuestsTab", "ResourcesTab", "SettingsTab"]) {
      expect(read(`../src/admin/${t}.tsx`)).not.toContain('className="mt-5 p-5"');
    }
    expect(read("../src/admin/window.tsx")).not.toContain("cardClass");
    expect(read("../../../src/components/ui/tabs.tsx")).not.toContain("transition-all");
  });
});

describe("batch 3 P1 functional, one owner each", () => {
  const has = (text: string, needle: string) => expect(text.includes(needle)).toBe(true);
  test("email dark remap lives only in the template owner", () => {
    const tpl = read("../../../src/lib/email-outbox.ts");
    has(tpl, '.e-body [style*="color:#1c1a18"]');
    has(tpl, 'class="e-text e-body"');
    for (const f of ["../src/email.ts", "../../payment/src/email.ts"])
      expect(read(f)).not.toContain("prefers-color-scheme");
  });
  test("confirm-setting uses cm primitives, human labels, no Admin", () => {
    const page = read("../../../src/pages/community/[slug]/confirm-setting.astro");
    has(page, 'class="cm-card confirm"');
    has(page, 'class="cm-btn"');
    expect(page).not.toContain("(Admin)");
    expect(page).not.toContain("Object.entries(pending.changes)");
  });
  test("upgrade, measure, pinned head and nav phone rules", () => {
    has(read("../../../src/pages/community/[slug]/classroom/index.astro"),
      ".course__upgrade { position: relative; z-index: 1;");
    has(read("../../../src/styles/post-modal.css"), "width: min(100%, var(--max-width)); margin-inline: auto");
    has(read("../../../src/components/community/PostCard.astro"),
      ".post--pinned .post__head{padding-right:var(--spacing-22)}");
    has(read("../../../src/layouts/Base.astro"),
      ".nav__logo { flex: 1 1 auto; font-size: 22px; }");
  });
});

describe("batch B one color system", () => {
  test("highlight/accent alias brand; ochre second voice dead", () => {
    const tokens = read("../../../src/styles/tokens.css");
    const theme = read("../../../src/styles/theme.css");
    for (const css of [tokens, theme]) {
      expect(css.toLowerCase()).not.toContain("#b7791f");
      expect(css.toLowerCase()).not.toContain("#c99a2b");
      expect(css.includes("--color-highlight: var(--color-brand)")).toBe(true);
      expect(css.includes("--color-accent: var(--color-brand)")).toBe(true);
    }
    expect(theme).not.toContain("!important");
    expect(manageCss.includes("--color-accent: var(--color-brand-soft)")).toBe(true);
    const skin = read("../../../src/styles/plugin-admin.css");
    expect(skin.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });
});

// Batch G (Henry 2026-12-23, Batch E finding): a mutation form
// must never navigate the browser to a JSON API or put its body
// in the URL when the JS intercept is dead. Every form declares
// its method; GET is only for declared search/filter/navigation
// forms; no form action points at /api/.
describe("Batch G form fallback guard", () => {
  test("all src forms declare method, none action to /api/", () => {
    const root = new URL("../../../src/", import.meta.url).pathname;
    const files = readdirSync(root, { recursive: true })
      .filter((f) => String(f).endsWith(".astro"));
    const getAllowed = /role="search"|class="[^"]*(search|filters__search|plan__offer-form)/;
    const bad: string[] = [];
    for (const f of files) {
      const src = readFileSync(root + f, "utf8");
      for (const m of src.matchAll(/<form\b[^>]*>/gs)) {
        const tag = m[0];
        const method = tag.match(/method="([^"]+)"/i)?.[1]?.toLowerCase();
        if (!method) bad.push(`${f}: no method ${tag.slice(0, 80)}`);
        else if (method === "get" && !getAllowed.test(tag))
          bad.push(`${f}: undeclared GET ${tag.slice(0, 80)}`);
        if (/action=(?:"|\{)[^">]*\/api\//.test(tag))
          bad.push(`${f}: action to api ${tag.slice(0, 80)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test("realtime search boxes stay GET forms without JS", () => {
    // Search one system (2026-12-24): realtime is a layer above
    // the GET form — every declared search box still submits to
    // its full results page (Enter / no-JS / shareable link).
    const root = new URL("../../../src/", import.meta.url).pathname;
    const files = readdirSync(root, { recursive: true })
      .filter((f) => String(f).endsWith(".astro"));
    let boxes = 0;
    for (const f of files) {
      const src = readFileSync(root + f, "utf8");
      for (const m of src.matchAll(/<form\b[^>]*data-search-scope[^>]*>/gs)) {
        boxes++;
        expect(/method="get"/i.test(m[0])).toBe(true);
        expect(/role="search"/.test(m[0])).toBe(true);
      }
    }
    // Community header, website overlay, website search page.
    // The community search page reuses the header box — no 4th.
    expect(boxes).toBe(3);
  });
});

describe("level frame primitive (public assets)", () => {
  const avatar = read("../../../src/components/community/Avatar.astro");
  test("one frame owner: data-level, frame svg per level, badge prop", () => {
    expect(avatar).toContain("data-level={frameLevel ?? undefined}");
    expect(avatar).toContain("badge?: boolean;");
    expect(avatar).toContain("frameLevel !== null && badge");
    expect(avatar).toContain("prefers-reduced-motion: reduce");
    // Shape itself changes per level via the nine public-asset frames.
    expect(avatar).toContain("/brand/levels/frame-${frameLevel}.svg");
    expect(avatar).toContain("cavatar-frame");
    // Old separate emblem system stays dead.
    expect(avatar).not.toContain("level_emblem");
    expect(avatar).not.toContain("/brand/levels/level-");
  });
  test("nine frame assets exist", () => {
    for (let lvl = 1; lvl <= 9; lvl++) {
      const svg = read(`../../../public/brand/levels/frame-${lvl}.svg`);
      expect(svg).toContain("<svg");
      // Frames render as <img>: unbound Inkscape prefixes
      // (sodipodi:/inkscape:) make the SVG invalid XML and the
      // browser drops the whole frame (levels 3/8/9, 2026-12-29).
      expect(svg).not.toContain("sodipodi:");
      expect(svg).not.toContain("inkscape:");
    }
  });
  test("stacking: photo below frame below badge, frame never clipped or faded out", () => {
    expect(avatar).toContain("overflow: visible");
    expect(avatar).toContain("z-index: 2");
    expect(avatar).toContain(".cavatar.frame-locked { opacity: 1; }");
  });
  test("frame wraps avatar: face disc shrinks into frame hole, frame on top (all levels)", () => {
    // Henry 2026-12-29: every level 1-9 frame must wrap the avatar,
    // never be covered by it. One Avatar door => every size/surface.
    expect(avatar.indexOf('class="cavatar-face"')).toBeGreaterThan(-1);
    expect(avatar.indexOf(".cavatar[data-level] .cavatar-face { inset: 12%;")).toBeGreaterThan(-1);
    // Face is bottom layer, frame above it, badge above frame.
    expect(avatar.indexOf("cavatar-face")).toBeLessThan(avatar.indexOf("cavatar-frame"));
    expect(avatar.indexOf("z-index: 0")).toBeLessThan(avatar.indexOf("z-index: 2"));
    expect(avatar.indexOf("z-index: 2")).toBeLessThan(avatar.indexOf("z-index: 3"));
    // No photo => no broken-image icon over the initials
    // (classroom Level frames, Henry 2026-12-30).
    expect(avatar.indexOf(".cavatar-face img:not([src]) { display: none; }")).toBeGreaterThan(-1);
  });
});
