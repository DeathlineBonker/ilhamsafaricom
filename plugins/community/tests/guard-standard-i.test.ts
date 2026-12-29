// Kontrak I guard standard — ONE written standard for test assertions:
//
// 1. Behaviour first: assert what the code DOES (return value, DB row,
//    response), not that a source file contains a magic string.
// 2. Allowlist is only absence / textual: `not.toContain` on source
//    (dead code stays dead, a banned pattern stays banned) and
//    `toContain` on textual behaviour output (rendered HTML, an SQL
//    fragment a function returns) are allowed without a ceiling.
// 3. Positive source-locking — `expect(<source text>).toContain(...)`
//    — is legacy debt under a ceiling. It may only go DOWN (ratchet:
//    when a slice removes some, lower CEILING to the new count in the
//    same change). Raising CEILING is a contract change, not a fix
//    for a red guard. Never delete a real protection to hit a number:
//    convert it to behaviour or absence instead.
// 4. The [b0-auth] diagnostic lock was removed with the diagnostic
//    itself in mega D1 (login-loop.test.ts now asserts absence).
//
// Counting method (textual, deterministic): scan every
// plugins/*/tests/*.test.ts except this file (its synthetic fixtures
// below would count themselves). A variable is "source-tainted" when
// assigned from readFileSync(...) or a helper that returns it
// (transitively, incl. for-of / forEach parameters over tainted
// collections). A toContain counts as source-locking when its expect()
// argument is tainted. Limitations, declared: a loop asserting many
// strings counts once textually, and other matchers (toMatch etc.)
// are outside this guard's scope — neither may be used to evade it.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Positive source-locking toContain count on 2026-12-18 ~10:09 WITA,
// after slice 1 (dead richtext helpers + their locks removed) and
// while sibling Kontrak I slices were still reducing other files
// (1,446 positive toContain total / 434 absence before slice 1).
// Conservative ceiling = that exact count: sibling slices only remove,
// so the integrated count must land at or below it, and integration
// ratchets CEILING down to the final count. Any net rise fails.
// Ratcheted 1091 -> 1088 on 2026-12-18 (Stage 2 fix): Stage 2 locks
// had pushed the count to 1106; 18 were converted to behaviour /
// absence / import binding (manage-viewer-gate, identity-link,
// boundary, entitlement, stage45611) instead of raising this.
// Mega C4 (P1+P2, 2026-12-20): count had risen to 1,241 (C1 +4);
// exact-sentence/schema pins converted to behaviour/role/parsed-
// structure assertions, geometry/architecture/security locks kept
// with written reasons. Ratcheted down to the final actual below.
// Mega C5-C7 (D1+D2+D3, 2026-12-20): B0 lock + legacy pins removed,
// ratcheted 959 -> 950 (the new actual).
// Mega C8-C14 (M1-M7+S2, 2026-12-20): legacy Manage locks converted
// to absence/parsed-structure, ratcheted 950 -> 948 (the new actual).
// Fase 3E (2026-12-29): count had risen to 1,141 and the guard was
// excluded in 4 workflow places; heaviest files converted to
// behaviour/parsed-structure/counts, actual 926, exclusions removed,
// ceiling ratcheted down to the new actual (never raised).
const CEILING = 926;

const word = (name: string) => new RegExp(`\\b${name}\\b`);
const call = (name: string) => new RegExp(`\\b${name}\\s*\\(`);

function taint(text: string): { helpers: Set<string>; vars: Set<string> } {
  const helpers = new Set<string>();
  const vars = new Set<string>();
  for (let round = 0; round < 8; round++) {
    let changed = false;
    const hit = (rhs: string) =>
      rhs.includes("readFileSync") ||
      [...helpers].some((h) => call(h).test(rhs)) ||
      [...vars].some((v) => word(v).test(rhs));
    for (const m of text.matchAll(
      /(?:const|let|var)\s+(\w+)(?:\s*:[^=;]+)?\s*=\s*([^;]{0,800});/gs,
    )) {
      const [, name, rhs] = m;
      if (vars.has(name) || helpers.has(name) || !hit(rhs)) continue;
      if (/^\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>/.test(rhs))
        helpers.add(name);
      else vars.add(name);
      changed = true;
    }
    for (const m of text.matchAll(/^\s*(\w+)\s*=\s*([^;]{0,400});/gm)) {
      const [, name, rhs] = m;
      if (vars.has(name) || helpers.has(name)) continue;
      if (
        rhs.includes("readFileSync") ||
        [...helpers].some((h) => call(h).test(rhs))
      ) {
        vars.add(name);
        changed = true;
      }
    }
    for (const m of text.matchAll(/for\s*\(\s*(?:const|let)\s+(\w+)\s+of\s+(\w+)/g))
      if (vars.has(m[2]) && !vars.has(m[1])) { vars.add(m[1]); changed = true; }
    for (const m of text.matchAll(
      /\b(\w+)\.(?:forEach|map|filter|some|every)\s*\(\s*\(?\s*(\w+)/g,
    ))
      if (vars.has(m[1]) && !vars.has(m[2])) { vars.add(m[2]); changed = true; }
    if (!changed) break;
  }
  return { helpers, vars };
}

export function countLocks(text: string) {
  const { helpers, vars } = taint(text);
  let pos = 0, neg = 0, posSrc = 0, negSrc = 0;
  for (const m of text.matchAll(/\.(not\.)?toContain\(/g)) {
    let i = (m.index ?? 0) - 1;
    while (i >= 0 && " \t\r\n".includes(text[i])) i--;
    if (i < 0 || text[i] !== ")") continue;
    let depth = 0, j = i;
    for (; j >= 0; j--) {
      if (text[j] === ")") depth++;
      else if (text[j] === "(" && --depth === 0) break;
    }
    if (!/expect\s*$/.test(text.slice(Math.max(0, j - 10), j))) continue;
    const arg = text.slice(j + 1, i);
    const isSrc =
      arg.includes("readFileSync") ||
      [...helpers].some((h) => call(h).test(arg)) ||
      [...vars].some((v) => word(v).test(arg));
    if (m[1]) { neg++; if (isSrc) negSrc++; }
    else { pos++; if (isSrc) posSrc++; }
  }
  return { pos, neg, posSrc, negSrc };
}

const ROOT = new URL("../../../", import.meta.url).pathname;

function scanAllTests() {
  const totals = { files: 0, pos: 0, neg: 0, posSrc: 0, negSrc: 0 };
  for (const plugin of readdirSync(join(ROOT, "plugins"))) {
    let names: string[];
    try {
      names = readdirSync(join(ROOT, "plugins", plugin, "tests"));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".test.ts") || name === "guard-standard-i.test.ts")
        continue;
      const c = countLocks(
        readFileSync(join(ROOT, "plugins", plugin, "tests", name), "utf8"),
      );
      totals.files++;
      totals.pos += c.pos;
      totals.neg += c.neg;
      totals.posSrc += c.posSrc;
      totals.negSrc += c.negSrc;
    }
  }
  return totals;
}

describe("guard standard (Kontrak I)", () => {
  test("counter separates source-locking from behaviour and absence", () => {
    const sample = [
      'const src = (p) => readFileSync(p, "utf8");',
      'const page = src("x.astro");',
      'expect(page).toContain("live");',
      'expect(src("y.ts")).toContain("door");',
      'expect(page).not.toContain("dead");',
      'expect(linkify("hi")).toContain("<strong>");',
      'expect(ids).toContain("mention");',
    ].join("\n");
    expect(countLocks(sample)).toEqual({ pos: 4, neg: 1, posSrc: 2, negSrc: 1 });
  });

  test("positive source-locking toContain stays at or below ceiling", () => {
    const t = scanAllTests();
    // The scan must really see the suite, never pass on an empty read.
    expect(t.files).toBeGreaterThanOrEqual(100);
    if (t.posSrc > CEILING)
      throw new Error(
        `Kontrak I guard: positive source-locking toContain = ${t.posSrc} ` +
          `> ceiling ${CEILING} (files=${t.files}, positive total=${t.pos}, ` +
          `absence not.toContain=${t.neg}, absence on source=${t.negSrc}). ` +
          `Convert the new lock to behaviour or absence; do not raise the ceiling.`,
      );
    expect(t.posSrc).toBeLessThanOrEqual(CEILING);
  });
});
