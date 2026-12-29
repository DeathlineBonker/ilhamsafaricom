// Parsed-CSS assertions for guard-standard-i conversions (Fase 3E):
// tests assert declaration VALUES of a selector (merged in source
// order, cascade-style) instead of exact source strings. Rendered
// geometry itself is proven by the Playwright smoke.
export function cssRule(
  css: string, sel: string,
): Record<string, string> {
  const want = sel.replace(/\{$/, "");
  const merged: Record<string, string> = {};
  for (let i = css.indexOf(want); i >= 0; i = css.indexOf(want, i + 1)) {
    const after = css[i + want.length] ?? "";
    if (/[\w-]/.test(after)) continue; // longer class name
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const between = css.slice(i, open);
    if (/[};<]/.test(between)) continue; // not a selector position
    const close = css.indexOf("}", open);
    if (close < 0) break;
    Object.assign(merged, Object.fromEntries(
      css.slice(open + 1, close).split(";")
        .map((d) => d.split(":").map((x) => x.trim()))
        .filter((d) => d.length >= 2 && d[0])
        .map(([k, ...v]) => [k, v.join(":")]),
    ));
  }
  return merged;
}
export const cssPx = (v: string | undefined): number =>
  Number(v?.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? NaN);
/** Every rule for the selector, in source order (media layers
 *  included) — for assertions a merged cascade would hide. */
export function cssRules(
  css: string, sel: string,
): Record<string, string>[] {
  const want = sel.replace(/\{$/, "");
  const out: Record<string, string>[] = [];
  for (let i = css.indexOf(want); i >= 0; i = css.indexOf(want, i + 1)) {
    const after = css[i + want.length] ?? "";
    if (/[\w-]/.test(after)) continue;
    const open = css.indexOf("{", i);
    if (open < 0) break;
    if (/[};<]/.test(css.slice(i, open))) continue;
    const close = css.indexOf("}", open);
    if (close < 0) break;
    out.push(Object.fromEntries(
      css.slice(open + 1, close).split(";")
        .map((d) => d.split(":").map((x) => x.trim()))
        .filter((d) => d.length >= 2 && d[0])
        .map(([k, ...v]) => [k, v.join(":")]),
    ));
  }
  return out;
}
