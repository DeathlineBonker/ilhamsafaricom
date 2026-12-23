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
