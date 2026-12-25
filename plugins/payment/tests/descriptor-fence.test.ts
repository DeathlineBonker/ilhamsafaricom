// Architecture reason (mega P2): plugin descriptor fence — no parallel registration surface; retained lock pins the fence.
// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Stage 0 descriptor fence (roadmap §5.2): plugins/*/src/index.ts are
// build-time EmDash descriptors. The ONLY importer allowed is
// astro.config.mjs at build time. No runtime file — every
// plugins/*/src/** and src/** (.ts/.tsx/.astro) — may import any of
// the five descriptors, relatively or by path, statically, via
// re-export, dynamic import(), or require(). Type-only imports count
// too: shared values/types live in constants.ts / the public door
// (payment: src/public.ts, mailketing: src/door.ts), never index.ts.
const ROOT = new URL("../../../", import.meta.url).pathname;
const PLUGINS = readdirSync(join(ROOT, "plugins"), { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(ROOT, "plugins", e.name, "src/index.ts")))
  .map((e) => e.name)
  .sort();
const DESCRIPTORS = new Set(PLUGINS.map((p) => `plugins/${p}/src/index.ts`));
const RUNTIME_EXT = /\.(ts|tsx|astro)$/;

function walk(dir: string, rel: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist" || e.name === ".astro") continue;
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...walk(join(dir, e.name), r));
    else if (RUNTIME_EXT.test(e.name)) out.push(r);
  }
  return out;
}

// Every module specifier in import/export-from/side-effect/dynamic/
// require position. Template literals with ${} are not static paths.
const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'`])([^"'`\n]+)\1/g;
function specifiers(source: string): string[] {
  return [...source.matchAll(SPECIFIER)]
    .map((m) => m[2])
    .filter((s) => !s.includes("${"));
}

function normalize(path: string): string {
  const parts: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/** True when `spec` imported from repo-relative `fromFile` resolves
 *  to a plugin descriptor (index file or its src/ directory). */
function hitsDescriptor(fromFile: string, spec: string): boolean {
  const clean = spec.split(/[?#]/)[0];
  let resolved: string;
  if (clean.startsWith("./") || clean.startsWith("../")) {
    const dir = fromFile.split("/").slice(0, -1).join("/");
    resolved = normalize(`${dir}/${clean}`);
  } else {
    // Path/alias form: ~/plugins/…, @/plugins/…, /plugins/…, plugins/…
    const m = normalize(clean).match(/(?:^|\/)(plugins\/[^/]+\/src(?:\/index(?:\.[a-z]+)?)?)$/);
    if (!m) return false;
    resolved = m[1];
  }
  return PLUGINS.some((p) =>
    resolved === `plugins/${p}/src` ||
    new RegExp(`^plugins/${p}/src/index(\\.(ts|tsx|js|mjs|mts))?$`).test(resolved));
}

describe("Stage 0 descriptor fence", () => {
  test("detector catches relative, path, directory and dynamic forms", () => {
    const cases: [string, string, boolean][] = [
      ["plugins/payment/src/plugin.ts", "./index", true],
      ["plugins/payment/src/plugin.ts", "./index.ts", true],
      ["plugins/community/src/payment-adapter.ts", "../../payment/src/index", true],
      ["plugins/community/src/payment-adapter.ts", "../../payment/src/index.ts", true],
      ["plugins/community/src/payment-adapter.ts", "../../payment/src", true],
      ["src/pages/api/payment.ts", "../../../plugins/payment/src/index", true],
      ["src/lib/member-auth.ts", "../../plugins/mailketing/src/index.ts", true],
      ["src/pages/x.astro", "~/plugins/community/src/index", true],
      ["src/pages/x.astro", "/plugins/email-inbox/src/index.js", true],
      ["src/pages/x.astro", "plugins/connected-apps/src", true],
      // Legal doors stay legal:
      ["plugins/community/src/payment-adapter.ts", "../../payment/src/public", false],
      ["src/lib/member-auth.ts", "../../plugins/mailketing/src/door", false],
      ["plugins/payment/src/plugin.ts", "./constants", false],
      ["src/pages/api/payment.ts", "../../../plugins/payment/src/public", false],
      ["src/lib/x.ts", "astro", false],
    ];
    for (const [from, spec, want] of cases)
      expect(hitsDescriptor(from, spec), `${from} -> ${spec}`).toBe(want);
    expect(specifiers('const x = await import("../../payment/src/index");'))
      .toEqual(["../../payment/src/index"]);
    expect(specifiers('export * from "./index";')).toEqual(["./index"]);
  });

  test("zero runtime imports of any descriptor; astro.config is the only door", () => {
    expect(PLUGINS).toEqual(
      ["analytics", "community", "connected-apps", "email-inbox", "mailketing", "payment"]);
    const files = [
      ...PLUGINS.flatMap((p) => walk(join(ROOT, `plugins/${p}/src`), `plugins/${p}/src`)),
      ...walk(join(ROOT, "src"), "src"),
    ];
    // Anti-vacuous: the sweep must actually cover the runtime tree.
    expect(files.length).toBeGreaterThanOrEqual(180);
    for (const p of PLUGINS)
      expect(files.some((f) => f.startsWith(`plugins/${p}/src/`)), p).toBe(true);
    expect(files.some((f) => f.startsWith("src/"))).toBe(true);

    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(join(ROOT, file), "utf8");
      for (const spec of specifiers(source))
        if (hitsDescriptor(file, spec)) violations.push(`${file} -> "${spec}"`);
    }
    expect(violations).toEqual([]);

    // Build-time exception, exactly the six descriptors, once each.
    const config = readFileSync(join(ROOT, "astro.config.mjs"), "utf8");
    for (const d of DESCRIPTORS)
      expect(config.split(`"./${d}"`).length - 1, d).toBe(1);
  });

  test("payment descriptor no longer doubles as the seller door", () => {
    const index = readFileSync(join(ROOT, "plugins/payment/src/index.ts"), "utf8");
    expect(index).toContain("paymentDescriptor");
    expect(index).not.toMatch(/export\s+\*\s+from\s+["']\.\/public["']/);
    expect(index).not.toMatch(/from\s+["']\.\/public["']/);
  });
});
