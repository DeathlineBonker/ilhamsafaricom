// Architecture ratchet (tier one-access-owner, 2026-12-23): no
// surface concludes paid/public/private or ranks raw tier itself.
// The access owner is rules.ts (isPaidTier / isPublicGate /
// isPrivateCommunity / normalizeGateTierAlias / resolveGate).
// Existing recorded debt is allowlisted per file with its exact
// count; counts may only go DOWN. A new raw decision anywhere —
// or one more in an allowlisted file — fails here naming the owner.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(new URL(".", import.meta.url).pathname, "..", "..", "..");
const PATTERN =
  /(?:tier|gate_tier) (?:===|!==) "(?:premium|vip)"|visibility (?:===|!==) "private"|tierRank\(/g;

// Owner + recorded debt (label/price/plan-transition/SEO uses and
// the email/PostCard copies a later batch touching those domains
// cleans). Ratchet: lower a number when you clean a file; never
// raise one to make this pass.
const ALLOWLIST: Record<string, number> = {
  "plugins/community/src/admin/OverviewTab.tsx": 1,
  "plugins/community/src/admin/SettingsTab.tsx": 3,
  "plugins/community/src/email.ts": 4,
  "plugins/community/src/feed.ts": 1,
  "plugins/community/src/invites.ts": 2,
  "plugins/community/src/payment-adapter.ts": 5,
  "plugins/community/src/referral.ts": 2,
  "plugins/community/src/rules.ts": 22,
  "plugins/community/src/schema.ts": 2,
  "plugins/community/src/seo.ts": 5,
  "plugins/community/src/tier-experience.ts": 5,
  "plugins/community/src/tiers.ts": 1,
  "src/components/community/PostCard.astro": 6,
  "src/components/community/PostModal.astro": 1,
  "src/pages/community/[slug]/checkout.astro": 2,
  "src/pages/community/[slug]/index.astro": 3,
  "src/pages/community/[slug]/plans.astro": 3,
  "src/pages/community/[slug]/profile.astro": 2,
};

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (/\.(ts|tsx|astro)$/.test(name)) yield path;
  }
}

describe("architecture gate: one access owner", () => {
  test("no new raw tier/visibility decision outside the owner", () => {
    const offenders: string[] = [];
    for (const root of ["plugins/community/src", "src"]) {
      for (const file of walk(join(ROOT, root))) {
        const rel = relative(ROOT, file);
        const count = (readFileSync(file, "utf8").match(PATTERN) ?? []).length;
        const allowed = ALLOWLIST[rel] ?? 0;
        if (count > allowed)
          offenders.push(
            `${rel}: ${count} raw decision(s), allowlisted ${allowed} — ` +
            `ask the access owner in plugins/community/src/rules.ts ` +
            `(isPaidTier/isPublicGate/isPrivateCommunity/resolveGate)`,
          );
      }
    }
    expect(offenders).toEqual([]);
  });
});

// Batch B one color system (2026-12-23): brand.ts is the one
// brand owner; every surface consumes it, the old email-door
// accentStyleVars and the ochre highlight voice stay dead, and
// hex literals outside the color owners (tokens/theme/brand)
// only shrink from the post-batch ceiling.
describe("architecture gate: one brand owner", () => {
  const CONSUMERS = [
    "src/layouts/CommunityLayout.astro",
    "src/layouts/Base.astro",
    "src/components/community/AuthCard.astro",
    "src/pages/pay/[order].astro",
    "plugins/community/src/admin/SettingsTab.tsx",
    "plugins/community/src/rules.ts",
    "plugins/community/src/email.ts",
    "plugins/payment/src/orders.ts",
    "src/lib/member-auth.ts",
    "src/pages/api/mailketing-settings.ts",
    "src/lib/email-outbox.ts",
  ];
  test("every surface consumes brand.ts; old door + ochre dead", () => {
    for (const rel of CONSUMERS)
      expect(readFileSync(join(ROOT, rel), "utf8").includes("brand")).toBe(true);
    const offenders: string[] = [];
    for (const root of ["plugins", "src"]) {
      for (const file of walk(join(ROOT, root))) {
        if (file.includes("/tests/")) continue;
        const text = readFileSync(file, "utf8");
        if (/accentStyleVars/.test(text))
          offenders.push(`${relative(ROOT, file)}: accentStyleVars`);
        // Recorded debt outside Batch B scope, ratcheted by count:
        // PayPage fallback hex (never renders — the pay host always
        // sets brand vars) and Mailketing admin warning status.
        const ochre = (text.match(/#b7791f|#c99a2b/gi) ?? []).length;
        const ochreAllowed: Record<string, number> = {
          "plugins/payment/src/PayPage.astro": 8,
          "plugins/mailketing/src/admin.tsx": 1,
        };
        if (ochre > (ochreAllowed[relative(ROOT, file)] ?? 0))
          offenders.push(`${relative(ROOT, file)}: ochre highlight`);
      }
    }
    expect(offenders).toEqual([]);
  });
  test("hex literals outside color owners only shrink", () => {
    const OWNERS = new Set([
      "src/styles/tokens.css", "src/styles/theme.css",
      "plugins/community/src/brand.ts",
    ]);
    let total = 0;
    const walkAll = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "node_modules" && name !== "tests") walkAll(path);
        } else if (/\.(ts|tsx|astro|css)$/.test(name)) {
          const rel = relative(ROOT, path);
          if (!OWNERS.has(rel))
            total += (readFileSync(path, "utf8")
              .match(/#[0-9a-fA-F]{6}\b/g) ?? []).length;
        }
      }
    };
    walkAll(join(ROOT, "src"));
    walkAll(join(ROOT, "plugins"));
    // Post-Batch-B ceiling (Google logo + producer email colors
    // included). Lower it when a batch cleans a surface; never
    // raise it to make this pass.
    expect(total).toBeLessThanOrEqual(107);
  });
});

// Fase 3C design-token ratchet (2026-12-29): literal px outside
// the token owner only shrink, per category. Allowlisted, never
// counted: canonical media/container widths (360/640/641/1024/
// 1025), the one named --breakpoint-pay-shell 900/899 in
// PayPage.astro, border/outline 1px, email-inline files, JS
// geometry in overlay.ts/dialog.ts and `${...}px` template
// geometry, and tokens.css itself (the definition owner).
// plugin-admin.css + dialog standalone keep their var()
// fallbacks (token-less EmDash host); they are counted in the
// fallback ceiling, not exempted. Lower a ceiling when a batch
// migrates a surface; never raise one to make this pass.
// Before 3C: spacing 1775, font 582, radius 302, other 1088,
// half-pixel font 169, fallback 95 (counted total 3747).
describe("architecture gate: design-token px ratchet", () => {
  const SPACING = new Set(
    ("padding padding-top padding-right padding-bottom padding-left " +
    "padding-inline padding-inline-start padding-inline-end padding-block " +
    "padding-block-start padding-block-end margin margin-top margin-right " +
    "margin-bottom margin-left margin-inline margin-inline-start " +
    "margin-inline-end margin-block margin-block-start margin-block-end " +
    "gap row-gap column-gap inset inset-inline inset-inline-start " +
    "inset-inline-end inset-block top right bottom left scroll-padding " +
    "scroll-padding-inline scroll-padding-top scroll-margin " +
    "scroll-margin-top outline-offset text-underline-offset").split(" "),
  );
  const CEILINGS: Record<string, number> = {
    spacing: 884, font: 350, radius: 168, other: 870,
    halfFont: 82, fallback: 24,
  };
  test("literal px per category only shrink from the 3C ceiling", () => {
    const counts: Record<string, number> = {
      spacing: 0, font: 0, radius: 0, other: 0, halfFont: 0, fallback: 0,
    };
    const walkAll = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "node_modules" && name !== "tests") walkAll(path);
          continue;
        }
        if (!/\.(ts|tsx|astro|css)$/.test(name)) continue;
        const rel = relative(ROOT, path);
        if (rel === "src/styles/tokens.css") continue;
        let text = readFileSync(path, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, "");
        text = text.replace(
          /@(?:media|container)[^{]*?(?:max|min)-width:\s*(?:360|640|641|1024|1025)px/g,
          "@media",
        );
        if (rel === "plugins/payment/src/PayPage.astro")
          text = text.replace(/@media \((?:max|min)-width:\s*(?:899|900)px\)/g, "@media");
        if (name.includes("email") || rel === "plugins/community/src/overlay.ts" ||
            rel === "plugins/community/src/dialog.ts") continue;
        text = text.replace(/\$\{[^}]*\}px/g, "");
        counts.halfFont += (text.match(/font-size:\s*\d+\.5px/g) ?? []).length;
        counts.fallback += (text.match(/var\(--[\w-]+,\s*-?[\d.]+px\)/g) ?? []).length;
        for (const seg of text.split(/[;{}]/)) {
          let pxs: string[] = seg.match(/-?\d+(?:\.\d+)?px/g) ?? [];
          if (!pxs.length) continue;
          const prop = seg.match(/^\s*(--[\w-]+|[a-z-]+)\s*:/)?.[1];
          if (prop && (prop.startsWith("border") || prop === "outline"))
            pxs = pxs.filter((x) => x !== "1px");
          if (!pxs.length) continue;
          const cat = prop === "font-size" ? "font"
            : prop && SPACING.has(prop) ? "spacing"
            : prop && prop.includes("radius") ? "radius" : "other";
          counts[cat] += pxs.length;
        }
      }
    };
    walkAll(join(ROOT, "src"));
    walkAll(join(ROOT, "plugins"));
    for (const [cat, ceiling] of Object.entries(CEILINGS))
      expect(counts[cat], `${cat} literal px`).toBeLessThanOrEqual(ceiling);
  });
  test("3C migrated surfaces: no half-pixel font, no 480 breakpoint", () => {
    const migrated = [
      "src/layouts/CommunityLayout.astro", "src/styles/post-modal.css",
      "src/pages/community/[slug]/calendar.astro",
      "src/pages/community/[slug]/classroom/[course].astro",
      "src/pages/community/[slug]/index.astro", "src/layouts/Base.astro",
      "plugins/community/src/wysiwyg.ts",
      "src/pages/community/[slug]/leaderboard.astro",
      "src/components/community/PostCard.astro",
    ];
    for (const rel of migrated) {
      const text = readFileSync(join(ROOT, rel), "utf8");
      expect(text, rel).not.toMatch(/font-size:\s*\d+\.5px/);
      expect(text, rel).not.toMatch(/@media[^{]*480px/);
    }
    // NotificationList is breakpoint-only in 3C (480 -> 640).
    expect(readFileSync(join(ROOT,
      "src/components/community/NotificationList.astro"), "utf8"))
      .not.toMatch(/@media[^{]*480px/);
    const tokens = readFileSync(join(ROOT, "src/styles/tokens.css"), "utf8");
    // Completed spacing gaps + UI font + article tokens live here;
    // theme.css is brand overrides only.
    for (const token of ["--spacing-1-75: 7px", "--spacing-2-25: 9px",
      "--spacing-2-75: 11px", "--spacing-3-5: 14px",
      "--font-size-ui: 15px", "--content-width: 680px",
      "--breakpoint-pay-shell", "Tailwind Manage"])
      expect(tokens).toContain(token);
    const theme = readFileSync(join(ROOT, "src/styles/theme.css"), "utf8");
    expect(theme).not.toContain("--content-width");
    expect(theme).toContain("--color-brand:");
  });
});
