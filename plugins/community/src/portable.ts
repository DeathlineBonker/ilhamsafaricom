// Portable Text is the canonical stored rich-text format (editor contract
// E0-E5: TipTap edits, Portable Text stores). Pure, no DOM, no imports
// beyond richtext.ts, so Worker routes, Astro frontmatter and the client
// editor all share the exact same validation / conversion / render rules.
//
// Canonical shapes (Sanity/EmDash Portable Text conventions):
//   text block  {_type:"block", _key, style, markDefs, children,
//                listItem?, level?, checked?}
//   span        {_type:"span", _key, text, marks}   marks = decorator
//                names ("strong","em","code","underline","strike-through",
//                "highlight") and/or markDef _keys (links)
//   link markDef{_type:"link", _key, href}
//   mention     {_type:"mention", _key, id, label, kind?, href?} (inline)
//   image       {_type:"image", _key, src, alt?}
//   youtube     {_type:"youtube", _key, videoId}
//   code        {_type:"code", _key, code, language?}
//   divider     {_type:"divider", _key}
//   table       {_type:"table", _key, rows:[{_key, cells:[
//                  {_key, header?, markDefs, children}]}]}   (lesson only)
//
// Profiles are cumulative allowlists:
//   member  normal/blockquote, bullet/number lists, strong/em/code/link,
//           mention, image, youtube
//   admin   member + h2/h3, code block, divider,
//           underline/strike-through/highlight
//   lesson  admin + table, task list
// Anything else (unknown _type such as "html"/"iframe", unknown mark,
// unknown field, unsafe href/src) is rejected by validatePortableText.
// The converters/renderers below are additionally defensive: they sanitize
// or drop unsafe pieces instead of trusting their input.
import { MEDIA_PATH_RE } from "./richtext";
import { legacyToMedia, MEDIA_KINDS, MEDIA_LIMITS, type MediaBlock } from "./media/model";
import { recognizeEmbed, renderMediaHtml, renderMediaEmailHtml, mediaPreview, mediaPlain, isSafeMediaSrc, kindFromSrc, providerAllowedOn } from "./media/registry";
import { escapeHtml } from "../../../src/lib/format";
export type PortableProfile = "member" | "admin" | "lesson";
export type PortableStyle = "normal" | "h2" | "h3" | "blockquote";
export type PortableListItem = "bullet" | "number" | "task";
export type PortableDecorator =
  | "strong" | "em" | "code" | "underline" | "strike-through" | "highlight";
export type MentionKind =
  | "member" | "course" | "module" | "lesson" | "post" | "event" | "quest";

export interface PortableSpan {
  _type: "span"; _key: string; text: string; marks: string[];
}
export interface PortableMention {
  _type: "mention"; _key: string; id: string; label: string;
  kind?: MentionKind; href?: string;
}
export type PortableInline = PortableSpan | PortableMention;
export interface PortableLinkMarkDef { _type: "link"; _key: string; href: string }
export interface PortableTextBlock {
  _type: "block"; _key: string; style: PortableStyle;
  markDefs: PortableLinkMarkDef[]; children: PortableInline[];
  listItem?: PortableListItem; level?: number; checked?: boolean;
}
export interface PortableImageBlock {
  _type: "image"; _key: string; src: string; alt?: string;
}
export interface PortableYoutubeBlock {
  _type: "youtube"; _key: string; videoId: string;
}
export interface PortableCodeBlock {
  _type: "code"; _key: string; code: string; language?: string;
}
export interface PortableDividerBlock { _type: "divider"; _key: string }
export interface PortableTableCell {
  _key: string; header?: boolean;
  markDefs: PortableLinkMarkDef[]; children: PortableInline[];
}
export interface PortableTableRow { _key: string; cells: PortableTableCell[] }
export interface PortableTableBlock {
  _type: "table"; _key: string; rows: PortableTableRow[];
}
export type PortableBlock =
  | PortableTextBlock | PortableImageBlock | PortableYoutubeBlock | MediaBlock
  | PortableCodeBlock | PortableDividerBlock | PortableTableBlock;
export type PortableText = PortableBlock[];

/** Loose TipTap/ProseMirror JSON node (editor document format). */
export interface TiptapNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: TiptapNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  text?: string;
}

export interface PortableLimits {
  maxBlocks: number; maxChars: number; maxChildrenPerBlock: number;
  maxImages: number; maxYoutube: number; maxMentions: number;
  maxLinks: number; maxTableRows: number; maxTableCols: number;
}
export const PORTABLE_LIMITS: Record<PortableProfile, PortableLimits> = {
  // maxChars mirrors the existing body caps (post 10k, lesson body 20k).
  member: { maxBlocks: 200, maxChars: 10_000, maxChildrenPerBlock: 200,
    maxImages: 10, maxYoutube: 3, maxMentions: 20, maxLinks: 50,
    maxTableRows: 0, maxTableCols: 0 },
  admin: { maxBlocks: 400, maxChars: 20_000, maxChildrenPerBlock: 200,
    maxImages: 20, maxYoutube: 5, maxMentions: 50, maxLinks: 100,
    maxTableRows: 0, maxTableCols: 0 },
  lesson: { maxBlocks: 1_000, maxChars: 50_000, maxChildrenPerBlock: 200,
    maxImages: 50, maxYoutube: 20, maxMentions: 100, maxLinks: 200,
    maxTableRows: 50, maxTableCols: 10 },
};

const PROFILE_RANK: Record<PortableProfile, number> = { member: 0, admin: 1, lesson: 2 };
const MENTION_KINDS: MentionKind[] =
  ["member", "course", "module", "lesson", "post", "event", "quest"];
const RESOURCE_KINDS: MentionKind[] =
  ["course", "module", "lesson", "post", "event", "quest"];
const DECORATORS: PortableDecorator[] =
  ["strong", "em", "code", "underline", "strike-through", "highlight"];
const MEMBER_DECORATORS: PortableDecorator[] = ["strong", "em", "code"];
const MAX_HREF = 2_048;
const MAX_LABEL = 200;
const MAX_ID = 128;
const MAX_ALT = 300;
const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

// ---------------------------------------------------------------------------
// URL sanitizing
// ---------------------------------------------------------------------------

/**
 * Allowlist hrefs: http/https (no embedded credentials), mailto:, and
 * relative references (/path, #frag, ?query, ./ ../ plain path).
 * Rejects javascript:/data:/vbscript:/file:/blob:, protocol-relative
 * //host, backslashes, whitespace/control chars and quote/angle breaks.
 * Returns the trimmed href, or null when unsafe.
 */
export function sanitizePortableHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const href = raw.trim();
  if (!href || href.length > MAX_HREF) return null;
  if (/[\s<>"'`\\\u0000-\u001f\u007f]/.test(href)) return null;
  if (href.startsWith("//")) return null;
  const scheme = href.match(/^([A-Za-z][A-Za-z0-9+.-]*):/)?.[1]?.toLowerCase();
  if (!scheme) return href; // relative reference
  if (scheme === "mailto") {
    return /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+(\?[^\s]*)?$/i.test(href) ? href : null;
  }
  if (scheme !== "http" && scheme !== "https") return null;
  try {
    const u = new URL(href);
    if (u.username || u.password || !u.hostname) return null;
    return href;
  } catch { return null; }
}

/** Image src: https URL (no credentials) or an uploaded community media path. */
export function isValidPortableImageSrc(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const src = raw.trim();
  if (!src || src.length > MAX_HREF || /[\s<>"'`\\\u0000-\u001f\u007f]/.test(src)) return false;
  if (MEDIA_PATH_RE.test(src)) return true;
  try {
    const u = new URL(src);
    return u.protocol === "https:" && !u.username && !u.password && !!u.hostname;
  } catch { return false; }
}


// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type PortableValidation =
  | { ok: true; value: PortableText }
  | { ok: false; errors: string[] };

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Strict allowlist validation + normalization for storage. Unknown block /
 * inline / mark types and unknown fields are rejected (never silently
 * kept), as are unsafe hrefs/srcs and profile violations (e.g. table or
 * task list outside "lesson", headings/code/divider outside admin+).
 * Missing _key/style/markDefs/marks/checked are filled with canonical
 * defaults; the returned value is a fresh deep copy.
 */
export function validatePortableText(
  input: unknown, profile: PortableProfile,
): PortableValidation {
  const errors: string[] = [];
  const fail = (path: string, msg: string) => {
    if (errors.length < 50) errors.push(`${path}: ${msg}`);
  };
  if (!Array.isArray(input)) return { ok: false, errors: ["$: expected an array of blocks"] };
  const limits = PORTABLE_LIMITS[profile];
  const rank = PROFILE_RANK[profile];
  if (input.length > limits.maxBlocks)
    fail("$", `too many blocks (${input.length} > ${limits.maxBlocks})`);

  const seenKeys = new Set<string>();
  let keySeq = 0;
  const takeKey = (raw: unknown, path: string): string => {
    if (raw === undefined) {
      let k = `k${++keySeq}`;
      while (seenKeys.has(k)) k = `k${++keySeq}`;
      seenKeys.add(k);
      return k;
    }
    if (typeof raw !== "string" || !KEY_RE.test(raw)) {
      fail(path, "invalid _key");
      return `k${++keySeq}`;
    }
    if (seenKeys.has(raw)) fail(path, `duplicate _key "${raw}"`);
    seenKeys.add(raw);
    return raw;
  };
  const checkFields = (obj: Record<string, unknown>, allowed: string[], path: string) => {
    for (const f of Object.keys(obj))
      if (!allowed.includes(f)) fail(path, `unknown field "${f}"`);
  };

  let chars = 0, mentions = 0, links = 0; const mediaCounts: Record<string, number> = {};

  const validateInline = (
    rawChildren: unknown, rawMarkDefs: unknown, path: string,
  ): { children: PortableInline[]; markDefs: PortableLinkMarkDef[] } => {
    // markDefs first: span marks reference them by _key.
    const markDefs: PortableLinkMarkDef[] = [];
    const defKeys = new Set<string>();
    if (rawMarkDefs !== undefined && !Array.isArray(rawMarkDefs))
      fail(`${path}.markDefs`, "expected an array");
    (Array.isArray(rawMarkDefs) ? rawMarkDefs : []).forEach((d, i) => {
      const p = `${path}.markDefs[${i}]`;
      if (!isObj(d)) return fail(p, "expected an object");
      checkFields(d, ["_type", "_key", "href"], p);
      if (d._type !== "link") return fail(p, `unknown markDef _type "${String(d._type)}"`);
      const href = sanitizePortableHref(d.href);
      if (!href) return fail(p, "unsafe or invalid href");
      const key = takeKey(d._key, p);
      defKeys.add(key);
      links++;
      markDefs.push({ _type: "link", _key: key, href });
    });

    const children: PortableInline[] = [];
    if (!Array.isArray(rawChildren)) {
      fail(`${path}.children`, "expected an array");
      return { children, markDefs };
    }
    if (rawChildren.length > limits.maxChildrenPerBlock)
      fail(`${path}.children`, `too many children (${rawChildren.length} > ${limits.maxChildrenPerBlock})`);
    const usedDefs = new Set<string>();
    rawChildren.forEach((c, i) => {
      const p = `${path}.children[${i}]`;
      if (!isObj(c)) return fail(p, "expected an object");
      if (c._type === "span") {
        checkFields(c, ["_type", "_key", "text", "marks"], p);
        if (typeof c.text !== "string") return fail(p, "text must be a string");
        if (CONTROL_RE.test(c.text)) return fail(p, "text contains control characters");
        const marks: string[] = [];
        if (c.marks !== undefined && !Array.isArray(c.marks))
          fail(`${p}.marks`, "expected an array");
        for (const m of Array.isArray(c.marks) ? c.marks : []) {
          if (typeof m !== "string") { fail(`${p}.marks`, "mark must be a string"); continue; }
          if (marks.includes(m)) { fail(`${p}.marks`, `duplicate mark "${m}"`); continue; }
          if ((DECORATORS as string[]).includes(m)) {
            if (rank < 1 && !(MEMBER_DECORATORS as string[]).includes(m))
              fail(`${p}.marks`, `mark "${m}" is not allowed in ${profile} profile`);
          } else if (defKeys.has(m)) {
            usedDefs.add(m);
          } else {
            fail(`${p}.marks`, `unknown mark "${m}"`);
            continue;
          }
          marks.push(m);
        }
        chars += c.text.length;
        children.push({ _type: "span", _key: takeKey(c._key, p), text: c.text, marks });
      } else if (c._type === "mention") {
        checkFields(c, ["_type", "_key", "id", "label", "kind", "href"], p);
        if (typeof c.id !== "string" || !c.id || c.id.length > MAX_ID ||
            /[\s<>"'`]/.test(c.id) || CONTROL_RE.test(c.id))
          return fail(p, "invalid mention id");
        if (typeof c.label !== "string" || !c.label.trim() ||
            c.label.length > MAX_LABEL || CONTROL_RE.test(c.label) || c.label.includes("\n"))
          return fail(p, "invalid mention label");
        if (c.kind !== undefined && !(MENTION_KINDS as string[]).includes(c.kind as string))
          return fail(p, `unknown mention kind "${String(c.kind)}"`);
        let href: string | undefined;
        if (c.href !== undefined) {
          href = sanitizePortableHref(c.href) ?? undefined;
          if (!href) return fail(p, "unsafe or invalid mention href");
        }
        mentions++;
        chars += c.label.length;
        children.push({
          _type: "mention", _key: takeKey(c._key, p), id: c.id, label: c.label,
          ...(c.kind !== undefined ? { kind: c.kind as MentionKind } : {}),
          ...(href ? { href } : {}),
        });
      } else {
        fail(p, `unknown inline _type "${String(c._type)}"`);
      }
    });
    for (const d of markDefs)
      if (!usedDefs.has(d._key)) fail(path, `unused markDef "${d._key}"`);
    return { children, markDefs };
  };

  const value: PortableText = [];
  input.forEach((b, i) => {
    const p = `$[${i}]`;
    if (!isObj(b)) return fail(p, "expected an object");
    switch (b._type) {
      case "block": {
        checkFields(b, ["_type", "_key", "style", "markDefs", "children",
          "listItem", "level", "checked"], p);
        const style = (b.style ?? "normal") as string;
        if (!["normal", "h2", "h3", "blockquote"].includes(style))
          return fail(p, `unknown style "${style}"`);
        // Batch C: headings are member post content (WYSIWYG), not
        // admin-only; code/divider/table stay profile-gated.
        let listItem: PortableListItem | undefined;
        if (b.listItem !== undefined) {
          if (!["bullet", "number", "task"].includes(b.listItem as string))
            return fail(p, `unknown listItem "${String(b.listItem)}"`);
          listItem = b.listItem as PortableListItem;
          if (listItem === "task" && rank < 2)
            fail(p, `task list is not allowed in ${profile} profile`);
        }
        let level: number | undefined;
        if (b.level !== undefined) {
          if (!listItem) fail(p, "level without listItem");
          if (!Number.isInteger(b.level) || (b.level as number) < 1 || (b.level as number) > 5)
            fail(p, "level must be an integer 1-5");
          else level = b.level as number;
        } else if (listItem) level = 1;
        let checked: boolean | undefined;
        if (b.checked !== undefined) {
          if (listItem !== "task") fail(p, "checked without task listItem");
          if (typeof b.checked !== "boolean") fail(p, "checked must be a boolean");
          else checked = b.checked;
        } else if (listItem === "task") checked = false;
        const { children, markDefs } = validateInline(b.children, b.markDefs, p);
        value.push({
          _type: "block", _key: takeKey(b._key, p), style: style as PortableStyle,
          markDefs, children,
          ...(listItem ? { listItem, level } : {}),
          ...(checked !== undefined ? { checked } : {}),
        });
        break;
      }
      case "image":
      case "youtube":
      case "media": {
        const m = legacyToMedia(b);
        if (!m || !MEDIA_KINDS.includes(m.kind)) return fail(p, "invalid media block");
        checkFields(b, ["_type","_key","kind","src","provider","providerId","videoId","width","height","alt","caption","poster","name","size","mime","duration"], p);
        if (m.kind === "embed") {
          // Whitelist dari provider contract registry (surface
          // body): provider baru lolos di sini cukup dengan satu
          // baris tabel, tanpa salinan daftar di portable.
          if (!providerAllowedOn(m.provider, "body") ||
              !m.providerId || !/^[\w-]{5,64}$/.test(m.providerId))
            return fail(p, "invalid embed providerId");
        } else if (!isSafeMediaSrc(m.src)) {
          return fail(p, "image src must be an https URL or /api/community/media/ path");
        }
        for (const f of ["alt","caption","name","mime"] as const)
          if (m[f] !== undefined && (typeof m[f] !== "string" || (m[f] as string).length > 300 || CONTROL_RE.test(m[f] as string)))
            return fail(p, `invalid ${f}`);
        for (const f of ["width","height","size","duration"] as const)
          if (m[f] !== undefined && (typeof m[f] !== "number" || !Number.isFinite(m[f]) || (m[f] as number) < 0 || (m[f] as number) > 1e9))
            return fail(p, `invalid ${f}`);
        if (m.poster !== undefined && !isSafeMediaSrc(m.poster)) return fail(p, "invalid poster");
        mediaCounts[m.kind] = (mediaCounts[m.kind] ?? 0) + 1;
        const clean: MediaBlock = { _type: "media", _key: takeKey(b._key, p), kind: m.kind };
        for (const f of ["src","provider","providerId","width","height","alt","caption","poster","name","size","mime","duration"] as const)
          if ((m as any)[f] !== undefined && (m as any)[f] !== "") (clean as any)[f] = typeof (m as any)[f] === "string" ? (m as any)[f].trim() : (m as any)[f];
        value.push(clean);
        break;
      }
      case "code": {
        checkFields(b, ["_type", "_key", "code", "language"], p);
        if (rank < 1) fail(p, `code block is not allowed in ${profile} profile`);
        if (typeof b.code !== "string" || CONTROL_RE.test(b.code))
          return fail(p, "code must be a string");
        if (b.language !== undefined &&
            (typeof b.language !== "string" || !/^[\w+#.-]{1,30}$/.test(b.language)))
          return fail(p, "invalid language");
        chars += b.code.length;
        value.push({ _type: "code", _key: takeKey(b._key, p), code: b.code,
          ...(b.language ? { language: b.language as string } : {}) });
        break;
      }
      case "divider": {
        checkFields(b, ["_type", "_key"], p);
        if (rank < 1) fail(p, `divider is not allowed in ${profile} profile`);
        value.push({ _type: "divider", _key: takeKey(b._key, p) });
        break;
      }
      case "table": {
        checkFields(b, ["_type", "_key", "rows"], p);
        if (rank < 2) fail(p, `table is not allowed in ${profile} profile`);
        if (!Array.isArray(b.rows) || !b.rows.length)
          return fail(p, "table rows must be a non-empty array");
        if (b.rows.length > limits.maxTableRows && rank >= 2)
          fail(p, `too many table rows (${b.rows.length} > ${limits.maxTableRows})`);
        let cols = -1;
        const rows: PortableTableRow[] = [];
        b.rows.forEach((r, ri) => {
          const rp = `${p}.rows[${ri}]`;
          if (!isObj(r)) return fail(rp, "expected an object");
          checkFields(r, ["_key", "cells"], rp);
          if (!Array.isArray(r.cells) || !r.cells.length)
            return fail(rp, "cells must be a non-empty array");
          if (cols === -1) cols = r.cells.length;
          else if (r.cells.length !== cols)
            fail(rp, `ragged table: ${r.cells.length} cells, expected ${cols}`);
          if (r.cells.length > limits.maxTableCols && rank >= 2)
            fail(rp, `too many table columns (${r.cells.length} > ${limits.maxTableCols})`);
          const cells: PortableTableCell[] = [];
          r.cells.forEach((cell, ci) => {
            const cp = `${rp}.cells[${ci}]`;
            if (!isObj(cell)) return fail(cp, "expected an object");
            checkFields(cell, ["_key", "header", "markDefs", "children"], cp);
            if (cell.header !== undefined && typeof cell.header !== "boolean")
              fail(cp, "header must be a boolean");
            const { children, markDefs } = validateInline(cell.children, cell.markDefs, cp);
            cells.push({ _key: takeKey(cell._key, cp),
              ...(cell.header ? { header: true } : {}), markDefs, children });
          });
          rows.push({ _key: takeKey(r._key, rp), cells });
        });
        value.push({ _type: "table", _key: takeKey(b._key, p), rows });
        break;
      }
      default:
        fail(p, `unknown block _type "${String(b._type)}"`);
    }
  });

  if (chars > limits.maxChars) fail("$", `too much text (${chars} > ${limits.maxChars} chars)`);
  for (const kind of MEDIA_KINDS) {
    const cap = MEDIA_LIMITS[profile][kind];
    if ((mediaCounts[kind] ?? 0) > cap)
      fail("$", kind === "image" ? `too many images (${mediaCounts[kind]} > ${cap})`
        : kind === "embed" ? `too many youtube embeds (${mediaCounts[kind]} > ${cap})`
        : `too many ${kind} media (${mediaCounts[kind]} > ${cap})`);
  }
  if (mentions > limits.maxMentions) fail("$", `too many mentions (${mentions} > ${limits.maxMentions})`);
  if (links > limits.maxLinks) fail("$", `too many links (${links} > ${limits.maxLinks})`);

  return errors.length ? { ok: false, errors } : { ok: true, value };
}

// ---------------------------------------------------------------------------
// Shared conversion helpers
// ---------------------------------------------------------------------------

/** Deterministic _keys per conversion: k1, k2, ... (stable for tests/diffs). */
function keyGen() {
  let n = 0;
  return () => `k${++n}`;
}

const isEmptyTextBlock = (b: PortableBlock): boolean =>
  b._type === "block" && !b.listItem &&
  b.children.every((c) => c._type === "span" && !c.text.trim());

function trimEmptyEdges(blocks: PortableText): PortableText {
  let start = 0, end = blocks.length;
  while (start < end && isEmptyTextBlock(blocks[start])) start++;
  while (end > start && isEmptyTextBlock(blocks[end - 1])) end--;
  return blocks.slice(start, end);
}

/** Merge adjacent spans carrying identical marks; drop empty spans. */
function mergeSpans(children: PortableInline[]): PortableInline[] {
  const out: PortableInline[] = [];
  for (const c of children) {
    if (c._type === "span" && c.text === "") continue;
    const prev = out[out.length - 1];
    if (c._type === "span" && prev?._type === "span" &&
        prev.marks.join("\u0000") === c.marks.join("\u0000")) {
      prev.text += c.text;
    } else out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------------------
// TipTap JSON -> Portable Text
// ---------------------------------------------------------------------------

const TIPTAP_MARK_TO_DECORATOR: Record<string, PortableDecorator> = {
  bold: "strong", italic: "em", code: "code", underline: "underline",
  strike: "strike-through", highlight: "highlight",
};

/**
 * Convert a TipTap document to canonical Portable Text. Unknown nodes are
 * unwrapped (block) or dropped (inline), unknown marks dropped, unsafe
 * link/image/youtube targets dropped (link text is kept). Heading levels
 * clamp to h2/h3. Ordered-list start numbers and table cell spans have no
 * Portable Text equivalent here and are not preserved. Run
 * validatePortableText on the result to enforce a profile.
 */
export function tiptapJsonToPortable(doc: unknown): PortableText {
  const key = keyGen();
  const blocks: PortableText = [];

  const inline = (
    nodes: TiptapNode[] | undefined,
    markDefs: PortableLinkMarkDef[],
  ): PortableInline[] => {
    const out: PortableInline[] = [];
    for (const node of nodes ?? []) {
      if (!isObj(node)) continue;
      if (node.type === "text" && typeof node.text === "string") {
        const marks: string[] = [];
        for (const mark of node.marks ?? []) {
          if (mark.type === "link") {
            const href = sanitizePortableHref(mark.attrs?.href);
            if (!href) continue;
            let def = markDefs.find((d) => d.href === href);
            if (!def) {
              def = { _type: "link", _key: key(), href };
              markDefs.push(def);
            }
            if (!marks.includes(def._key)) marks.push(def._key);
          } else {
            const dec = TIPTAP_MARK_TO_DECORATOR[mark.type];
            if (dec && !marks.includes(dec)) marks.push(dec);
          }
        }
        out.push({ _type: "span", _key: key(), text: node.text, marks });
      } else if (node.type === "hardBreak") {
        out.push({ _type: "span", _key: key(), text: "\n", marks: [] });
      } else if (node.type === "mention" || node.type === "resourceMention") {
        const a = node.attrs ?? {};
        const label = String(a.label ?? a.title ?? "").slice(0, MAX_LABEL);
        const id = String(a.id ?? label).slice(0, MAX_ID);
        if (!label || !id) continue;
        const kind = (MENTION_KINDS as string[]).includes(a.kind as string)
          ? (a.kind as MentionKind) : undefined;
        const href = sanitizePortableHref(a.href) ?? undefined;
        out.push({ _type: "mention", _key: key(), id, label,
          ...(kind ? { kind } : {}), ...(href ? { href } : {}) });
      }
      // Unknown inline node: dropped, never passed through.
    }
    return mergeSpans(out);
  };

  const textBlock = (
    node: TiptapNode, style: PortableStyle,
    list?: { listItem: PortableListItem; level: number; checked?: boolean },
  ): PortableTextBlock => {
    const markDefs: PortableLinkMarkDef[] = [];
    const children = inline(node.content, markDefs);
    return { _type: "block", _key: key(), style, markDefs, children,
      ...(list ? { listItem: list.listItem, level: list.level,
        ...(list.listItem === "task" ? { checked: !!list.checked } : {}) } : {}) };
  };

  const walkList = (node: TiptapNode, listItem: PortableListItem, level: number) => {
    for (const item of node.content ?? []) {
      if (item.type !== "listItem" && item.type !== "taskItem") continue;
      const checked = item.type === "taskItem" ? !!item.attrs?.checked : undefined;
      let first = true;
      for (const child of item.content ?? []) {
        if (child.type === "bulletList") walkList(child, "bullet", level + 1);
        else if (child.type === "orderedList") walkList(child, "number", level + 1);
        else if (child.type === "taskList") walkList(child, "task", level + 1);
        else if (child.type === "paragraph" || child.type === "heading") {
          // First paragraph carries the list marker; extra paragraphs in
          // the same item stay list items at the same level.
          blocks.push(textBlock(child, "normal",
            { listItem, level, checked: first ? checked : false }));
          first = false;
        } else walk([child]);
      }
      if (first) // empty item
        blocks.push(textBlock({ type: "paragraph" }, "normal",
          { listItem, level, checked }));
    }
  };

  const walk = (nodes: TiptapNode[] | undefined, quote = false) => {
    for (const node of nodes ?? []) {
      if (!isObj(node)) continue;
      switch (node.type) {
        case "doc":
          walk(node.content, quote);
          break;
        case "paragraph": {
          const plain = (node.content ?? []).map((c) => c.type === "text" ? c.text ?? "" : "").join("").trim();
          const ref = !quote ? recognizeEmbed(plain) : null;
          const md = !quote ? plain.match(/^(#{1,3})\s+(.+)$/) : null;
          if (ref) blocks.push({ _type: "media", _key: key(), kind: "embed",
            provider: ref.provider, providerId: ref.providerId,
            ...(ref.vertical ? { width: 9, height: 16 } : {}) });
          else if (md) blocks.push({ _type: "block", _key: key(),
            style: md[1].length === 3 ? "h3" : "h2", markDefs: [],
            children: [{ _type: "span", _key: key(), text: md[2], marks: [] }] });
          else blocks.push(textBlock(node, quote ? "blockquote" : "normal"));
          break;
        }
        case "heading": {
          const level = Number(node.attrs?.level) || 2;
          blocks.push(textBlock(node, level <= 2 ? "h2" : "h3"));
          break;
        }
        case "blockquote":
          walk(node.content, true);
          break;
        case "bulletList": walkList(node, "bullet", 1); break;
        case "orderedList": walkList(node, "number", 1); break;
        case "taskList": walkList(node, "task", 1); break;
        case "codeBlock": {
          const code = (node.content ?? [])
            .map((c) => (c.type === "text" ? c.text ?? "" : "")).join("");
          const language = typeof node.attrs?.language === "string" &&
            /^[\w+#.-]{1,30}$/.test(node.attrs.language)
            ? node.attrs.language : undefined;
          blocks.push({ _type: "code", _key: key(), code,
            ...(language ? { language } : {}) });
          break;
        }
        case "horizontalRule":
          blocks.push({ _type: "divider", _key: key() });
          break;
        case "image": {
          const src = node.attrs?.src;
          if (isValidPortableImageSrc(src)) {
            const alt = typeof node.attrs?.alt === "string"
              ? node.attrs.alt.slice(0, MAX_ALT) : "";
            blocks.push({ _type: "media", _key: key(), kind: "image", src: src.trim(),
              ...(alt ? { alt } : {}) });
          }
          break;
        }
        case "youtube":
        case "media": {
          const ref = recognizeEmbed(String(node.attrs?.src ?? ""));
          if (ref) blocks.push({ _type: "media", _key: key(), kind: "embed",
            provider: ref.provider, providerId: ref.providerId,
            ...(ref.vertical ? { width: 9, height: 16 } : {}) });
          else if (node.type === "media" && isSafeMediaSrc(node.attrs?.src)) {
            const kind = kindFromSrc(String(node.attrs.src));
            if (kind) blocks.push({ _type: "media", _key: key(), kind, src: String(node.attrs.src).trim() });
          }
          break;
        }
        case "table": {
          const rows: PortableTableRow[] = [];
          for (const row of node.content ?? []) {
            if (row.type !== "tableRow") continue;
            const cells: PortableTableCell[] = [];
            for (const cell of row.content ?? []) {
              if (cell.type !== "tableCell" && cell.type !== "tableHeader") continue;
              const markDefs: PortableLinkMarkDef[] = [];
              const children: PortableInline[] = [];
              (cell.content ?? []).forEach((para, pi) => {
                if (pi > 0)
                  children.push({ _type: "span", _key: key(), text: "\n", marks: [] });
                children.push(...inline(para.content, markDefs));
              });
              cells.push({ _key: key(),
                ...(cell.type === "tableHeader" ? { header: true } : {}),
                markDefs, children: mergeSpans(children) });
            }
            if (cells.length) rows.push({ _key: key(), cells });
          }
          // Pad ragged rows so the result passes validation.
          const cols = Math.max(0, ...rows.map((r) => r.cells.length));
          for (const r of rows)
            while (r.cells.length < cols)
              r.cells.push({ _key: key(), markDefs: [], children: [] });
          if (rows.length) blocks.push({ _type: "table", _key: key(), rows });
          break;
        }
        default:
          // Unknown block wrapper: unwrap its children, drop the node.
          if (Array.isArray(node.content)) walk(node.content, quote);
      }
    }
  };

  walk(isObj(doc) ? [doc as unknown as TiptapNode] : []);
  return trimEmptyEdges(blocks);
}

// ---------------------------------------------------------------------------
// Portable Text -> TipTap JSON
// ---------------------------------------------------------------------------

const DECORATOR_TO_TIPTAP_MARK: Record<string, string> = {
  strong: "bold", em: "italic", code: "code", underline: "underline",
  "strike-through": "strike", highlight: "highlight",
};

function inlineToTiptap(
  children: PortableInline[] | undefined,
  markDefs: PortableLinkMarkDef[] | undefined,
): TiptapNode[] {
  const defs = new Map((markDefs ?? []).map((d) => [d._key, d]));
  const out: TiptapNode[] = [];
  for (const child of children ?? []) {
    if (child._type === "mention") {
      if (child.kind && RESOURCE_KINDS.includes(child.kind) && child.href) {
        out.push({ type: "resourceMention", attrs: {
          kind: child.kind, id: child.id, title: child.label, href: child.href } });
      } else {
        out.push({ type: "mention", attrs: {
          id: child.id, label: child.label,
          ...(child.kind ? { kind: child.kind } : {}),
          ...(child.href ? { href: child.href } : {}) } });
      }
      continue;
    }
    if (child._type !== "span" || typeof child.text !== "string") continue;
    const marks: NonNullable<TiptapNode["marks"]> = [];
    for (const m of child.marks ?? []) {
      const def = defs.get(m);
      if (def) {
        const href = sanitizePortableHref(def.href);
        if (href) marks.push({ type: "link", attrs: { href } });
      } else if (DECORATOR_TO_TIPTAP_MARK[m]) {
        marks.push({ type: DECORATOR_TO_TIPTAP_MARK[m] });
      }
    }
    // "\n" in a span is a hard break in TipTap.
    child.text.split("\n").forEach((part, i) => {
      if (i > 0) out.push({ type: "hardBreak" });
      if (part) out.push({ type: "text", text: part,
        ...(marks.length ? { marks } : {}) });
    });
  }
  return out;
}

const LIST_NODE_TYPE: Record<PortableListItem, string> = {
  bullet: "bulletList", number: "orderedList", task: "taskList",
};
const ITEM_NODE_TYPE: Record<PortableListItem, string> = {
  bullet: "listItem", number: "listItem", task: "taskItem",
};

/** Convert canonical Portable Text back to a TipTap document for editing. */
export function portableToTiptapJson(pt: PortableText): TiptapNode {
  const content: TiptapNode[] = [];
  const blocks = Array.isArray(pt) ? pt : [];
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (b._type === "block" && b.listItem) {
      // Regroup the flat listItem run into nested TipTap lists by level.
      const run: PortableTextBlock[] = [];
      while (i < blocks.length) {
        const n = blocks[i];
        if (n._type !== "block" || !n.listItem) break;
        run.push(n);
        i++;
      }
      content.push(listRunToTiptap(run));
      continue;
    }
    i++;
    switch (b._type) {
      case "block": {
        const inner = inlineToTiptap(b.children, b.markDefs);
        if (b.style === "h2" || b.style === "h3")
          content.push({ type: "heading",
            attrs: { level: b.style === "h2" ? 2 : 3 }, content: inner });
        else if (b.style === "blockquote")
          content.push({ type: "blockquote",
            content: [{ type: "paragraph", content: inner }] });
        else content.push({ type: "paragraph", content: inner });
        break;
      }
      case "image":
      case "youtube":
      case "media": {
        const m = legacyToMedia(b);
        if (m?.kind === "image" && m.src && isValidPortableImageSrc(m.src))
          content.push({ type: "image", attrs: { src: m.src, ...(m.alt ? { alt: m.alt } : {}) } });
        else if (m?.kind === "embed" && m.provider === "youtube" && m.providerId)
          content.push({ type: "youtube", attrs: { src: `https://www.youtube.com/watch?v=${m.providerId}` } });
        else if (m) content.push({ type: "media", attrs: { ...m } });
        break;
      }
      case "code":
        content.push({ type: "codeBlock",
          attrs: { language: b.language ?? null },
          content: b.code ? [{ type: "text", text: b.code }] : [] });
        break;
      case "divider":
        content.push({ type: "horizontalRule" });
        break;
      case "table":
        content.push({ type: "table", content: (b.rows ?? []).map((row) => ({
          type: "tableRow",
          content: (row.cells ?? []).map((cell) => ({
            type: cell.header ? "tableHeader" : "tableCell",
            content: cellToParagraphs(cell),
          })),
        })) });
        break;
      default:
        break; // unknown block: skipped
    }
  }
  if (!content.length) content.push({ type: "paragraph" });
  return { type: "doc", content };
}

function cellToParagraphs(cell: PortableTableCell): TiptapNode[] {
  // Cell children flatten paragraphs with "\n" spans; split them back.
  const paras: PortableInline[][] = [[]];
  for (const child of cell.children ?? []) {
    if (child._type === "span" && child.text === "\n" && !child.marks?.length) {
      paras.push([]);
    } else paras[paras.length - 1].push(child);
  }
  return paras.map((children) => ({
    type: "paragraph", content: inlineToTiptap(children, cell.markDefs),
  }));
}

function listRunToTiptap(run: PortableTextBlock[]): TiptapNode {
  // Stack of open lists; each entry's last item receives nested lists.
  interface Open { level: number; listItem: PortableListItem; node: TiptapNode }
  const rootItem = run[0];
  const root: TiptapNode = { type: LIST_NODE_TYPE[rootItem.listItem!], content: [] };
  const stack: Open[] = [{ level: rootItem.level ?? 1, listItem: rootItem.listItem!, node: root }];
  for (const b of run) {
    const level = Math.max(1, b.level ?? 1);
    while (stack.length > 1 && stack[stack.length - 1].level > level) stack.pop();
    let top = stack[stack.length - 1];
    if (level > top.level || b.listItem !== top.listItem) {
      const node: TiptapNode = { type: LIST_NODE_TYPE[b.listItem!], content: [] };
      const parentItems = top.node.content!;
      if (level > top.level && parentItems.length) {
        parentItems[parentItems.length - 1].content!.push(node);
        stack.push({ level, listItem: b.listItem!, node });
      } else {
        // Type change at same level (or no parent item): sibling list is
        // not representable inside this run's root; nest under last item
        // when possible, else replace the open list at this level.
        if (parentItems.length && stack.length > 1) {
          stack.pop();
          const grand = stack[stack.length - 1];
          grand.node.content![grand.node.content!.length - 1].content!.push(node);
          stack.push({ level, listItem: b.listItem!, node });
        } else if (parentItems.length) {
          parentItems[parentItems.length - 1].content!.push(node);
          stack.push({ level: level + 1, listItem: b.listItem!, node });
        } else {
          top.node.type = node.type;
          top.listItem = b.listItem!;
        }
      }
      top = stack[stack.length - 1];
    }
    top.node.content!.push({
      type: ITEM_NODE_TYPE[b.listItem!],
      ...(b.listItem === "task" ? { attrs: { checked: !!b.checked } } : {}),
      content: [{ type: "paragraph", content: inlineToTiptap(b.children, b.markDefs) }],
    });
  }
  return root;
}

// ---------------------------------------------------------------------------
// Plain-text projection (legacy body format / search / notifications)
// ---------------------------------------------------------------------------

function inlineToPlain(
  children: PortableInline[] | undefined,
  markDefs: PortableLinkMarkDef[] | undefined,
): string {
  const defs = new Map((markDefs ?? []).map((d) => [d._key, d]));
  let out = "";
  for (const child of children ?? []) {
    if (child._type === "mention") {
      // Member mentions project as @label; resource mentions as their title.
      out += child.kind && RESOURCE_KINDS.includes(child.kind)
        ? child.label : `@${child.label}`;
      continue;
    }
    if (child._type !== "span" || typeof child.text !== "string") continue;
    let text = child.text;
    const marks = child.marks ?? [];
    if (marks.includes("code") && text.trim()) text = `\`${text}\``;
    const strong = marks.includes("strong"), em = marks.includes("em");
    if (text.trim() && strong && em) text = `***${text}***`;
    else if (text.trim() && strong) text = `**${text}**`;
    else if (text.trim() && em) text = `*${text}*`;
    const linkKey = marks.find((m) => defs.has(m));
    const href = linkKey ? sanitizePortableHref(defs.get(linkKey)!.href) : null;
    if (href && child.text.trim() !== href) text = `${text} (${href})`;
    else if (href) text = href;
    out += text;
  }
  return out;
}

/**
 * Project to the legacy plain-text body format: media/YouTube URLs on
 * their own line, **bold** / *italic* markers, @label mentions, plus
 * markdown-ish prefixes for headings/quotes/lists/tasks so the projection
 * round-trips through legacyTextToPortable. Blocks are separated by a
 * blank line; consecutive list items / table rows by single newlines.
 */
export function portableToPlain(pt: PortableText): string {
  const parts: { text: string; block: PortableBlock }[] = [];
  const push = (text: string, block: PortableBlock) => parts.push({ text, block });
  let numberSeq = 0;
  for (const b of Array.isArray(pt) ? pt : []) {
    switch (b._type) {
      case "block": {
        const text = inlineToPlain(b.children, b.markDefs);
        if (b.listItem) {
          const indent = "  ".repeat(Math.max(0, (b.level ?? 1) - 1));
          if (b.listItem === "number") {
            numberSeq = (b.level ?? 1) === 1 ? numberSeq + 1 : numberSeq;
            push(`${indent}${numberSeq}. ${text}`, b);
          } else if (b.listItem === "task") {
            push(`${indent}- [${b.checked ? "x" : " "}] ${text}`, b);
          } else push(`${indent}- ${text}`, b);
        } else {
          numberSeq = 0;
          if (b.style === "h2") push(`## ${text}`, b);
          else if (b.style === "h3") push(`### ${text}`, b);
          else if (b.style === "blockquote")
            push(text.split("\n").map((l) => `> ${l}`).join("\n"), b);
          else push(text, b);
        }
        break;
      }
      case "image":
      case "youtube":
      case "media": {
        numberSeq = 0;
        const plain = mediaPlain(b);
        if (plain) push(plain, b);
        break;
      }
      case "code":
        numberSeq = 0;
        push("```" + (b.language ?? "") + "\n" + b.code + "\n```", b);
        break;
      case "divider":
        numberSeq = 0;
        push("---", b);
        break;
      case "table":
        numberSeq = 0;
        push((b.rows ?? []).map((row) =>
          (row.cells ?? []).map((cell) =>
            inlineToPlain(cell.children, cell.markDefs).replace(/\n/g, " "),
          ).join("\t"),
        ).join("\n"), b);
        break;
      default:
        break;
    }
  }
  // Join: list items and table rows stay tight, everything else blank line.
  let out = "";
  parts.forEach((part, idx) => {
    if (idx === 0) { out = part.text; return; }
    const prev = parts[idx - 1].block, cur = part.block;
    const tight =
      (prev._type === "block" && !!prev.listItem &&
        cur._type === "block" && !!cur.listItem);
    out += (tight ? "\n" : "\n\n") + part.text;
  });
  return out.trim();
}

// ---------------------------------------------------------------------------
// Legacy plain text -> Portable Text
// ---------------------------------------------------------------------------

const IMAGE_URL_RE = /^https:\/\/[^\s]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s]*)?$/i;
const INLINE_TOKEN_RE =
  /(\*\*\*[^*\n]+\*\*\*|\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s<]+|\/api\/community\/media\/community\/[A-Za-z0-9-]+\.(?:png|jpg|webp|gif)|(?<=^|[\s(])@[\w][\w.-]*)/g;

/**
 * Parse the legacy plain-text body format into Portable Text: media /
 * image / YouTube URLs on their own line become embed blocks, **bold**,
 * *italic*, `code`, [label](href), bare URLs and @mentions become inline
 * marks/objects, and markdown-ish line prefixes (##, ###, >, -, 1.,
 * - [x], ---, ``` fences) map to their blocks. Inline media/YouTube URLs
 * split the paragraph around an embed block, matching the legacy
 * renderer's in-place embeds. Legacy @label mentions get id=label and
 * kind "member" — callers must resolve/verify identity before notifying.
 * Unsafe hrefs degrade to plain text.
 */
export function legacyTextToPortable(text: string): PortableText {
  const key = keyGen();
  const blocks: PortableText = [];
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");

  const parseInline = (
    raw: string, markDefs: PortableLinkMarkDef[],
  ): (PortableInline | MediaBlock)[] => {
    const out: (PortableInline | MediaBlock)[] = [];
    const span = (t: string, marks: string[] = []) => {
      if (t) out.push({ _type: "span", _key: key(), text: t, marks });
    };
    let last = 0;
    for (const m of raw.matchAll(INLINE_TOKEN_RE)) {
      if (m.index > last) span(raw.slice(last, m.index));
      const tok = m[0];
      last = m.index + tok.length;
      if (tok.startsWith("***")) span(tok.slice(3, -3), ["strong", "em"]);
      else if (tok.startsWith("**")) span(tok.slice(2, -2), ["strong"]);
      else if (tok.startsWith("*")) span(tok.slice(1, -1), ["em"]);
      else if (tok.startsWith("`")) span(tok.slice(1, -1), ["code"]);
      else if (tok.startsWith("[")) {
        const link = tok.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
        const href = link ? sanitizePortableHref(link[2]) : null;
        if (link && href) {
          let def = markDefs.find((d) => d.href === href);
          if (!def) {
            def = { _type: "link", _key: key(), href };
            markDefs.push(def);
          }
          span(link[1], [def._key]);
        } else span(tok);
      } else if (tok.startsWith("@")) {
        const label = tok.slice(1).replace(/[.-]+$/, "");
        const trail = tok.slice(1 + label.length);
        if (label) out.push({ _type: "mention", _key: key(),
          id: label, label, kind: "member" });
        span(trail);
      } else if (MEDIA_PATH_RE.test(tok)) {
        out.push({ _type: "media", _key: key(), kind: kindFromSrc(tok) ?? "image", src: tok } as any);
      } else {
        // Bare URL: trailing sentence punctuation stays text.
        const trail = tok.match(/[.,;:!?)]+$/)?.[0] ?? "";
        const url = trail ? tok.slice(0, -trail.length) : tok;
        const ref = recognizeEmbed(url);
        if (ref) out.push({ _type: "media", _key: key(), kind: "embed", provider: ref.provider, providerId: ref.providerId, ...(ref.vertical ? { width: 9, height: 16 } : {}) } as any);
        else {
          const href = sanitizePortableHref(url);
          if (href) {
            let def = markDefs.find((d) => d.href === href);
            if (!def) {
              def = { _type: "link", _key: key(), href };
              markDefs.push(def);
            }
            span(url, [def._key]);
          } else span(url);
        }
        span(trail);
      }
    }
    if (last < raw.length) span(raw.slice(last));
    return out;
  };

  // A paragraph may split around inline embeds; each text run becomes its
  // own block (with the paragraph's style/list), embeds become blocks.
  const pushText = (
    raw: string, style: PortableStyle,
    list?: { listItem: PortableListItem; level: number; checked?: boolean },
  ) => {
    const markDefs: PortableLinkMarkDef[] = [];
    const pieces = parseInline(raw, markDefs);
    let run: PortableInline[] = [];
    const flush = (force = false) => {
      const children = mergeSpans(run);
      run = [];
      const hasContent = children.some(
        (c) => c._type === "mention" || c.text.trim());
      if (!hasContent && !force) return;
      const used = new Set(children.flatMap(
        (c) => (c._type === "span" ? c.marks : [])));
      blocks.push({ _type: "block", _key: key(), style,
        markDefs: markDefs.filter((d) => used.has(d._key)), children,
        ...(list ? { listItem: list.listItem, level: list.level,
          ...(list.listItem === "task" ? { checked: !!list.checked } : {}) } : {}) });
    };
    for (const piece of pieces) {
      if (piece._type === "media") {
        flush();
        blocks.push(piece as MediaBlock);
      } else run.push(piece as PortableInline);
    }
    flush(blocks.length === 0 && pieces.length === 0);
  };

  let para: string[] = [];
  const flushPara = () => {
    if (!para.length) return;
    pushText(para.join("\n"), "normal");
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) { flushPara(); continue; }
    if (trimmed.startsWith("```")) {
      flushPara();
      const language = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      while (++i < lines.length && !lines[i].trim().startsWith("```"))
        codeLines.push(lines[i]);
      blocks.push({ _type: "code", _key: key(),
        code: codeLines.join("\n").replace(/^\n+|\n+$/g, ""),
        ...(language && /^[\w+#.-]{1,30}$/.test(language) ? { language } : {}) });
      continue;
    }
    if (trimmed === "---" || trimmed === "***") {
      flushPara();
      blocks.push({ _type: "divider", _key: key() });
      continue;
    }
    if (MEDIA_PATH_RE.test(trimmed) || IMAGE_URL_RE.test(trimmed)) {
      flushPara();
      if (isValidPortableImageSrc(trimmed))
        blocks.push({ _type: "media", _key: key(), kind: kindFromSrc(trimmed) ?? "image", src: trimmed });
      continue;
    }
    const ref = recognizeEmbed(trimmed);
    if (ref) {
      flushPara();
      blocks.push({ _type: "media", _key: key(), kind: "embed", provider: ref.provider, providerId: ref.providerId, ...(ref.vertical ? { width: 9, height: 16 } : {}) });
      continue;
    }
    const heading = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      flushPara();
      pushText(heading[2], heading[1].length === 3 ? "h3" : "h2");
      continue;
    }
    if (trimmed.startsWith("> ")) {
      flushPara();
      const quote = [trimmed.slice(2)];
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith("> "))
        quote.push(lines[++i].trim().slice(2));
      pushText(quote.join("\n"), "blockquote");
      continue;
    }
    const task = line.match(/^(\s*)[-*]\s+\[( |x|X)\]\s+(.*)$/);
    const bullet = line.match(/^(\s*)[-*]\s+(.*)$/);
    const number = line.match(/^(\s*)\d+[.)]\s+(.*)$/);
    if (task || bullet || number) {
      flushPara();
      const indent = (task ?? bullet ?? number)![1].length;
      const level = Math.min(5, Math.floor(indent / 2) + 1);
      if (task) pushText(task[3], "normal",
        { listItem: "task", level, checked: task[2].toLowerCase() === "x" });
      else if (bullet) pushText(bullet[2], "normal", { listItem: "bullet", level });
      else pushText(number![2], "normal", { listItem: "number", level });
      continue;
    }
    para.push(line);
  }
  flushPara();
  return trimEmptyEdges(blocks);
}

// ---------------------------------------------------------------------------
// Safe HTML rendering
// ---------------------------------------------------------------------------

export interface PortableRenderOptions {
  /** Live member-mention labels (ED-20): id -> current display name, or
   *  null when the member is no longer active (render plain @label text,
   *  not a dead chip). Ids absent from the map keep their stored label. */
  mentionNames?: ReadonlyMap<string, string | null> | Record<string, string | null>;
  /** ED-25: "facade" renders a thumbnail link; no iframe until clicked. */
  youtube?: "iframe" | "facade";
  /** ED-32: "kind:id" keys of gated resource mentions (lock prefix). */
  lockedMentions?: ReadonlySet<string>;
}

function inlineToHtml(
  children: PortableInline[] | undefined,
  markDefs: PortableLinkMarkDef[] | undefined,
  opts?: PortableRenderOptions,
): string {
  const defs = new Map((markDefs ?? []).map((d) => [d._key, d]));
  let out = "";
  for (const child of children ?? []) {
    if (child._type === "mention") {
      const isResource = !!(child.kind && RESOURCE_KINDS.includes(child.kind));
      const names = opts?.mentionNames;
      const live = !isResource && names
        && (names instanceof Map ? names.has(child.id) : child.id in names)
        ? (names instanceof Map ? names.get(child.id)
          : (names as Record<string, string | null>)[child.id]) : undefined;
      if (live === null) { out += escapeHtml(`@${child.label}`); continue; }
      const locked = isResource && !!opts?.lockedMentions?.has(`${child.kind}:${child.id}`);
      const label = isResource ? child.label : `@${live ?? child.label}`;
      // One icon pattern (CourseBanner inline SVG), never emoji.
      const lockSvg = locked
        ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="vertical-align:-1px"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg> `
        : "";
      const href = child.href ? sanitizePortableHref(child.href) : null;
      const attrs = `class="mention-chip"` +
        (child.kind ? ` data-mention-kind="${escapeHtml(child.kind)}"` : "") +
        ` data-mention-id="${escapeHtml(String(child.id ?? ""))}"`;
      out += href
        ? `<a ${attrs} href="${escapeHtml(href)}">${lockSvg}${escapeHtml(label)}</a>`
        : `<span ${attrs}>${lockSvg}${escapeHtml(label)}</span>`;
      continue;
    }
    if (child._type !== "span" || typeof child.text !== "string") continue;
    let html = escapeHtml(child.text).replace(/\n/g, "<br>");
    const marks = child.marks ?? [];
    if (marks.includes("code")) html = `<code>${html}</code>`;
    if (marks.includes("highlight")) html = `<mark>${html}</mark>`;
    if (marks.includes("strike-through")) html = `<s>${html}</s>`;
    if (marks.includes("underline")) html = `<u>${html}</u>`;
    if (marks.includes("em")) html = `<em>${html}</em>`;
    if (marks.includes("strong")) html = `<strong>${html}</strong>`;
    const linkKey = marks.find((m) => defs.has(m));
    const href = linkKey ? sanitizePortableHref(defs.get(linkKey)!.href) : null;
    if (href) {
      const external = /^https?:\/\//i.test(href);
      html = `<a href="${escapeHtml(href)}"` +
        (external ? ` target="_blank" rel="noopener noreferrer nofollow"` : "") +
        `>${html}</a>`;
    }
    out += html;
  }
  return out;
}

/**
 * Render Portable Text to safe HTML. Every text node and attribute is
 * escaped and every href/src re-sanitized, so even unvalidated input
 * cannot inject markup: unknown blocks/inlines are skipped, unsafe links
 * render as plain text, unsafe images/embeds are dropped. YouTube uses
 * the youtube-nocookie embed host. Class hooks: mention-chip, pt-image,
 * pt-youtube, pt-task-list.
 */
export function renderPortableHtml(pt: PortableText, opts?: PortableRenderOptions): string {
  const blocks = Array.isArray(pt) ? pt : [];
  let out = ""; let gallerySeq = 0;
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (b._type === "block" && b.listItem) {
      const run: PortableTextBlock[] = [];
      while (i < blocks.length) {
        const n = blocks[i];
        if (n._type !== "block" || !n.listItem) break;
        run.push(n);
        i++;
      }
      out += listRunToHtml(run, opts);
      continue;
    }
    if (b._type === "block" && b.style === "blockquote") {
      const paras: string[] = [];
      while (i < blocks.length) {
        const n = blocks[i];
        if (n._type !== "block" || n.listItem || n.style !== "blockquote") break;
        paras.push(`<p>${inlineToHtml(n.children, n.markDefs, opts)}</p>`);
        i++;
      }
      out += `<blockquote>${paras.join("")}</blockquote>`;
      continue;
    }
    i++;
    switch (b._type) {
      case "block": {
        const tag = b.style === "h2" ? "h2" : b.style === "h3" ? "h3" : "p";
        out += `<${tag}>${inlineToHtml(b.children, b.markDefs, opts)}</${tag}>`;
        break;
      }
      case "image":
      case "youtube":
      case "media": {
        const m = legacyToMedia(b);
        let group: string | undefined;
        if (m?.kind === "image") {
          const prev = legacyToMedia(blocks[i - 2]); const next = legacyToMedia(blocks[i]);
          if (prev?.kind === "image") group = `g${gallerySeq}`;
          else if (next?.kind === "image") group = `g${++gallerySeq}`;
        }
        out += renderMediaHtml(b, { group });
        break;
      }
      case "code": {
        const lang = b.language && /^[\w+#.-]{1,30}$/.test(b.language)
          ? ` class="language-${escapeHtml(b.language)}"` : "";
        out += `<pre><code${lang}>${escapeHtml(b.code ?? "")}</code></pre>`;
        break;
      }
      case "divider":
        out += "<hr>";
        break;
      case "table": {
        const rows = (b.rows ?? []).map((row) =>
          "<tr>" + (row.cells ?? []).map((cell) => {
            const tag = cell.header ? "th" : "td";
            return `<${tag}>${inlineToHtml(cell.children, cell.markDefs, opts)}</${tag}>`;
          }).join("") + "</tr>",
        ).join("");
        out += `<table><tbody>${rows}</tbody></table>`;
        break;
      }
      default:
        break; // unknown block (html/iframe/...): never rendered
    }
  }
  return out;
}

function listRunToHtml(run: PortableTextBlock[], opts?: PortableRenderOptions): string {
  interface Open { level: number; listItem: PortableListItem; tag: string }
  let out = "";
  const stack: Open[] = [];
  const openList = (b: PortableTextBlock) => {
    const tag = b.listItem === "number" ? "ol" : "ul";
    const cls = b.listItem === "task" ? ` class="pt-task-list"` : "";
    out += `<${tag}${cls}>`;
    stack.push({ level: Math.max(1, b.level ?? 1), listItem: b.listItem!, tag });
  };
  for (const b of run) {
    const level = Math.max(1, b.level ?? 1);
    while (stack.length && stack[stack.length - 1].level > level) {
      out += `</li></${stack.pop()!.tag}>`;
    }
    const top = stack[stack.length - 1];
    if (!top) openList(b);
    else if (level > top.level) openList(b); // nested inside previous <li>
    else if (b.listItem !== top.listItem) {
      out += `</li></${stack.pop()!.tag}>`;
      openList(b);
    } else out += "</li>";
    const task = b.listItem === "task"
      ? `<input type="checkbox" disabled${b.checked ? " checked" : ""}> ` : "";
    const checkedAttr = b.listItem === "task"
      ? ` data-checked="${b.checked ? "true" : "false"}"` : "";
    out += `<li${checkedAttr}>${task}${inlineToHtml(b.children, b.markDefs, opts)}`;
  }
  while (stack.length) out += `</li></${stack.pop()!.tag}>`;
  return out;
}

// ---------------------------------------------------------------------------
// Truncation (previews: gated content must not leak past the cut)
// ---------------------------------------------------------------------------

const inlineChars = (children: PortableInline[] | undefined): number =>
  (children ?? []).reduce((n, c) =>
    n + (c._type === "span" ? c.text.length : c.label.length), 0);

function cutInline(
  children: PortableInline[], budget: number,
): { children: PortableInline[]; used: number; cut: boolean } {
  const out: PortableInline[] = [];
  let used = 0;
  for (const child of children) {
    const len = child._type === "span" ? child.text.length : child.label.length;
    if (used + len <= budget) {
      out.push(child);
      used += len;
      continue;
    }
    const room = budget - used;
    if (child._type === "span" && room > 0) {
      let text = child.text.slice(0, room);
      const wordBreak = text.lastIndexOf(" ");
      if (wordBreak > room * 0.6) text = text.slice(0, wordBreak);
      out.push({ ...child, text: text.replace(/\s+$/, "") + "…" });
      used = budget;
    } else if (out.length) {
      const prev = out[out.length - 1];
      if (prev._type === "span" && !prev.text.endsWith("…"))
        out[out.length - 1] = { ...prev, text: prev.text.replace(/\s+$/, "") + "…" };
    }
    return { children: out, used, cut: true };
  }
  return { children: out, used, cut: false };
}

/**
 * Truncate to at most maxChars of visible text (span text, mention
 * labels, code, table cells; embeds/dividers count 0 but are dropped
 * once the budget is spent, so gated media never leaks into a preview).
 * Cuts at a word boundary where possible and appends "…". Input is not
 * mutated; the result stays valid Portable Text.
 */
export function truncatePortable(pt: PortableText, maxChars: number): PortableText {
  if (!Array.isArray(pt) || maxChars <= 0) return [];
  const clone: PortableText = JSON.parse(JSON.stringify(pt));
  const out: PortableText = [];
  let used = 0;
  for (const b of clone) {
    if (used >= maxChars) break;
    switch (b._type) {
      case "block": {
        const len = inlineChars(b.children);
        if (used + len <= maxChars) {
          out.push(b);
          used += len;
        } else {
          const cut = cutInline(b.children ?? [], maxChars - used);
          const usedDefs = new Set(cut.children.flatMap(
            (c) => (c._type === "span" ? c.marks : [])));
          out.push({ ...b, children: cut.children,
            markDefs: (b.markDefs ?? []).filter((d) => usedDefs.has(d._key)) });
          used = maxChars;
        }
        break;
      }
      case "code": {
        if (used + b.code.length <= maxChars) {
          out.push(b);
          used += b.code.length;
        } else {
          const room = maxChars - used;
          const cut = b.code.slice(0, room);
          const br = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(" "));
          out.push({ ...b, code: (br > room * 0.6 ? cut.slice(0, br) : cut).replace(/\s+$/, "") + "…" });
          used = maxChars;
        }
        break;
      }
      case "table": {
        const rows: PortableTableRow[] = [];
        let exhausted = false;
        for (const row of b.rows ?? []) {
          if (exhausted) break;
          const cells: PortableTableCell[] = [];
          for (const cell of row.cells ?? []) {
            const len = inlineChars(cell.children);
            if (!exhausted && used + len <= maxChars) {
              cells.push(cell);
              used += len;
            } else if (!exhausted) {
              const cut = cutInline(cell.children ?? [], maxChars - used);
              const usedDefs = new Set(cut.children.flatMap(
                (c) => (c._type === "span" ? c.marks : [])));
              cells.push({ ...cell, children: cut.children,
                markDefs: (cell.markDefs ?? []).filter((d) => usedDefs.has(d._key)) });
              used = maxChars;
              exhausted = true;
            } else {
              cells.push({ ...cell, children: [], markDefs: [] });
            }
          }
          rows.push({ ...row, cells });
        }
        if (rows.length) out.push({ ...b, rows });
        break;
      }
      case "image":
      case "youtube":
      case "media":
      case "divider":
        out.push(b); // zero-char blocks ride along until budget is spent
        break;
      default:
        break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Profile downgrade, human errors, drift/backfill checks (ED-35/38/42)
// ---------------------------------------------------------------------------

const MEMBER_MARK_SET = new Set<string>(MEMBER_DECORATORS);

/**
 * Downgrade PT written for a richer profile to a poorer one without
 * losing visible text: headings become paragraphs, task items become
 * bullets, code blocks become paragraphs, tables become tab-joined
 * paragraphs, dividers drop, disallowed marks are removed. Used by the
 * legacy plain-text path (ED-42: legacy parse is now profile-validated)
 * and reported to authors via editor-profiles downgrade warnings.
 */
export function downgradePortableToProfile(
  pt: PortableText, profile: PortableProfile,
): PortableText {
  const rank = PROFILE_RANK[profile];
  if (rank >= 2) return pt;
  const cleanInline = (children: PortableInline[], markDefs: PortableLinkMarkDef[]) => {
    const used = new Set<string>();
    const kids = children.map((c) => {
      if (c._type !== "span") return c;
      const marks = c.marks.filter((m) =>
        rank >= 1 || MEMBER_MARK_SET.has(m) || markDefs.some((d) => d._key === m));
      marks.forEach((m) => used.add(m));
      return { ...c, marks };
    });
    return { children: kids, markDefs: markDefs.filter((d) => used.has(d._key)) };
  };
  const out: PortableText = [];
  for (const b of pt) {
    switch (b._type) {
      case "block": {
        const { children, markDefs } = cleanInline(b.children, b.markDefs);
        const style = b.style; // headings survive member downgrade (Batch C)
        const listItem = b.listItem === "task" && rank < 2 ? "bullet" : b.listItem;
        out.push({ ...b, style, children, markDefs,
          ...(listItem ? { listItem } : {}),
          ...(listItem === "task" ? { checked: !!b.checked } : { checked: undefined }) });
        break;
      }
      case "code":
        if (rank >= 1) out.push(b);
        else out.push({ _type: "block", _key: b._key, style: "normal",
          markDefs: [], children: [{ _type: "span", _key: `${b._key}s`, text: b.code, marks: ["code"] }] });
        break;
      case "divider":
        if (rank >= 1) out.push(b);
        break;
      case "table":
        if (rank >= 2) out.push(b);
        else for (const row of b.rows) {
          const text = row.cells.map((cell) =>
            inlineToPlain(cell.children, cell.markDefs).replace(/\n/g, " ")).join(" · ");
          if (text.trim()) out.push({ _type: "block", _key: row._key, style: "normal",
            markDefs: [], children: [{ _type: "span", _key: `${row._key}s`, text, marks: [] }] });
        }
        break;
      default:
        out.push(b);
    }
  }
  // Strip undefined checked keys the spread above may have left.
  return out.map((b) => {
    if (b._type === "block" && b.checked === undefined) {
      const { checked: _c, ...rest } = b;
      return rest as PortableTextBlock;
    }
    return b;
  });
}

/** Visible character count the same way validatePortableText counts. */
export function portableCharCount(pt: PortableText): number {
  let n = 0;
  for (const b of Array.isArray(pt) ? pt : []) {
    if (b._type === "block") n += inlineChars(b.children);
    else if (b._type === "code") n += b.code.length;
    else if (b._type === "table")
      for (const row of b.rows ?? []) for (const cell of row.cells ?? [])
        n += inlineChars(cell.children);
  }
  return n;
}

/**
 * ED-38: translate allowlist validation errors into one actionable,
 * human message. Unknown shapes fall back to a plain "check the
 * formatting" instead of leaking `$[3].children[1]: ...` paths.
 */
export function humanPortableError(errors: string[], profile: PortableProfile): string {
  const limits = PORTABLE_LIMITS[profile];
  const joined = errors.join("; ");
  const num = (re: RegExp) => joined.match(re)?.[1];
  if (/too many images/.test(joined))
    return `Too many images — keep it to ${limits.maxImages} or fewer.`;
  if (/too many youtube/.test(joined))
    return `Too many videos — keep it to ${limits.maxYoutube} or fewer.`;
  if (/too many mentions/.test(joined))
    return `Too many mentions — keep it to ${limits.maxMentions} or fewer.`;
  if (/too many links/.test(joined))
    return `Too many links — keep it to ${limits.maxLinks} or fewer.`;
  if (/too much text/.test(joined))
    return `This is too long — the limit is ${limits.maxChars.toLocaleString("en-US")} characters.`;
  if (/too many blocks/.test(joined)) return "This has too many paragraphs or blocks. Shorten it a little.";
  if (/unsafe or invalid href|unsafe or invalid mention href/.test(joined))
    return "One of the links is not a valid web address. Check it and try again.";
  if (/image src must be/.test(joined))
    return "One of the images could not be used. Upload it again or remove it.";
  if (/invalid youtube/.test(joined)) return "That YouTube link could not be embedded. Check the link.";
  if (/not allowed in .* profile/.test(joined)) {
    const what = num(/(?:style|mark|listItem) "([^"]+)"/) ?? num(/^(?:\$[^:]*: )?(\w[\w ]*?) is not allowed/);
    return what
      ? `“${what}” formatting is not available here. Remove it and try again.`
      : "Some of that formatting is not available here. Remove it and try again.";
  }
  if (/unknown (block|inline|mark|style|listItem|markDef)/.test(joined))
    return "Some of that content cannot be saved here. Remove the unsupported part and try again.";
  if (/invalid alt/.test(joined)) return "Image description is too long (max 300 characters).";
  if (/invalid mention/.test(joined)) return "One of the mentions is not valid. Remove it and pick the member again.";
  return "That content could not be saved. Check the formatting and try again.";
}

export interface PortableDrift {
  ok: boolean;
  issues: ("missing_pt" | "invalid_json" | "invalid_pt" | "plain_mismatch")[];
  errors?: string[];
}

/**
 * ED-42 drift check: stored plain must equal the PT projection, and the
 * PT must validate for its profile. Empty body + empty PT is fine.
 */
export function portableDrift(
  body: string, ptJson: string | null | undefined, profile: PortableProfile,
): PortableDrift {
  const plain = (body ?? "").trim();
  if (!ptJson || !ptJson.trim())
    return plain
      ? { ok: false, issues: ["missing_pt"] }
      : { ok: true, issues: [] };
  let parsed: unknown;
  try { parsed = JSON.parse(ptJson); }
  catch { return { ok: false, issues: ["invalid_json"] }; }
  const v = validatePortableText(parsed, profile);
  if (!v.ok) return { ok: false, issues: ["invalid_pt"], errors: v.errors };
  const projection = portableToPlain(v.value).trim();
  return projection === plain
    ? { ok: true, issues: [] }
    : { ok: false, issues: ["plain_mismatch"] };
}

export interface BackfillReport {
  total: number; ok: number; missing: number; invalid: number; drift: number;
  /** Ids needing attention, capped so a report stays readable. */
  problemIds: string[];
}

/** ED-42: verify a table's backfill counts before trusting the fallback removal. */
export function verifyPortableBackfill(
  rows: { id: string; body: string; body_pt?: string | null }[],
  profile: PortableProfile,
): BackfillReport {
  const report: BackfillReport = { total: rows.length, ok: 0, missing: 0, invalid: 0, drift: 0, problemIds: [] };
  for (const row of rows) {
    const d = portableDrift(row.body, row.body_pt, profile);
    if (d.ok) { report.ok++; continue; }
    if (d.issues.includes("missing_pt")) report.missing++;
    else if (d.issues.includes("plain_mismatch")) report.drift++;
    else report.invalid++;
    if (report.problemIds.length < 50) report.problemIds.push(row.id);
  }
  return report;
}

// ---------------------------------------------------------------------------
// Email rendering (ED-33): simple, inline-styled, absolute URLs
// ---------------------------------------------------------------------------

const absolutize = (href: string, origin: string): string =>
  /^https?:\/\//i.test(href) || href.startsWith("mailto:")
    ? href
    : `${origin.replace(/\/$/, "")}${href.startsWith("/") ? href : `/${href}`}`;

const EMAIL_LINK_STYLE = "color:#3f5244;text-decoration:underline";
/** A URL the author typed as plain text (or used as its own link
 *  label) renders in email as a hyperlink labeled with its domain —
 *  never as a visible raw URL. */
function emailUrlLabel(url: string): string {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`)
      .hostname.replace(/^www\./, "");
  } catch { return "Open link"; }
}
const BARE_URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
/** Escape a plain-text span, linkifying bare URLs with domain
 *  labels; trailing sentence punctuation stays outside the link. */
function emailTextWithLinks(text: string): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(BARE_URL_RE)) {
    const raw = m[0];
    const url = raw.replace(/[.,;:!?]+$/, "").replace(/\)$/, (c) =>
      raw.includes("(") ? c : "");
    const href = sanitizePortableHref(
      /^https?:\/\//i.test(url) ? url : `https://${url}`);
    out += escapeHtml(text.slice(last, m.index));
    out += href
      ? `<a href="${escapeHtml(href)}" style="${EMAIL_LINK_STYLE}">${escapeHtml(emailUrlLabel(url))}</a>`
        + escapeHtml(raw.slice(url.length))
      : escapeHtml(raw);
    last = m.index + raw.length;
  }
  return out + escapeHtml(text.slice(last));
}

function emailInline(
  children: PortableInline[], markDefs: PortableLinkMarkDef[], origin: string,
): string {
  const defs = new Map(markDefs.map((d) => [d._key, d]));
  let out = "";
  for (const child of children ?? []) {
    if (child._type === "mention") {
      const label = child.kind && RESOURCE_KINDS.includes(child.kind)
        ? child.label : `@${child.label}`;
      const href = child.href ? sanitizePortableHref(child.href) : null;
      out += href
        ? `<a href="${escapeHtml(absolutize(href, origin))}" style="${EMAIL_LINK_STYLE}">${escapeHtml(label)}</a>`
        : escapeHtml(label);
      continue;
    }
    if (child._type !== "span") continue;
    const marks = child.marks ?? [];
    const linkKey = marks.find((m) => defs.has(m));
    const href = linkKey ? sanitizePortableHref(defs.get(linkKey)!.href) : null;
    // Inside a real link, a URL used as its own label (or embedded
    // in the label) collapses to its domain; code stays literal.
    let html = marks.includes("code")
      ? escapeHtml(child.text)
      : href
        ? escapeHtml(child.text.replace(BARE_URL_RE, (u) =>
            emailUrlLabel(u.replace(/[.,;:!?]+$/, ""))))
        : emailTextWithLinks(child.text);
    html = html.replace(/\n/g, "<br>");
    if (marks.includes("code")) html = `<code>${html}</code>`;
    if (marks.includes("em")) html = `<em>${html}</em>`;
    if (marks.includes("strong")) html = `<strong>${html}</strong>`;
    if (href) html = `<a href="${escapeHtml(absolutize(href, origin))}" style="${EMAIL_LINK_STYLE}">${html}</a>`;
    out += html;
  }
  return out;
}

/**
 * ED-33: announcement-email HTML from PT — paragraphs, bold/italic/code,
 * real link anchors, lists, quote, headings, images (absolute), YouTube
 * as a thumbnail link (no iframe in email). Text version stays the plain
 * projection with full URLs (ED-16).
 */
export function renderPortableEmailHtml(pt: PortableText, origin: string): string {
  const blocks = Array.isArray(pt) ? pt : [];
  let out = "";
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (b._type === "block" && b.listItem) {
      const tag = b.listItem === "number" ? "ol" : "ul";
      const items: string[] = [];
      while (i < blocks.length) {
        const n = blocks[i];
        if (n._type !== "block" || !n.listItem) break;
        items.push(`<li style="margin:0 0 6px">${emailInline(n.children, n.markDefs, origin)}</li>`);
        i++;
      }
      out += `<${tag} style="margin:0 0 14px;padding-left:22px;font-size:16px;line-height:1.6">${items.join("")}</${tag}>`;
      continue;
    }
    i++;
    switch (b._type) {
      case "block": {
        const inner = emailInline(b.children, b.markDefs, origin);
        if (!inner.trim()) break;
        if (b.style === "h2" || b.style === "h3")
          out += `<h2 style="font-size:20px;line-height:1.3;margin:20px 0 8px">${inner}</h2>`;
        else if (b.style === "blockquote")
          out += `<blockquote style="margin:0 0 14px;padding-left:14px;border-left:3px solid #d8d0c2;font-size:16px;line-height:1.6">${inner}</blockquote>`;
        else
          out += `<p style="font-size:16px;line-height:1.6;margin:0 0 14px">${inner}</p>`;
        break;
      }
      case "image":
      case "youtube":
      case "media":
        out += renderMediaEmailHtml(b, origin);
        break;
      case "code":
        out += `<pre style="background:#efe9dd;padding:12px;border-radius:8px;overflow-x:auto;font-size:14px;line-height:1.5">${escapeHtml(b.code ?? "")}</pre>`;
        break;
      case "divider":
        out += `<hr style="border:0;border-top:1px solid #e3ddd3;margin:20px 0">`;
        break;
      case "table": {
        const rows = (b.rows ?? []).map((row) =>
          "<tr>" + (row.cells ?? []).map((cell) =>
            `<td style="border:1px solid #e3ddd3;padding:6px 10px;font-size:15px">${emailInline(cell.children, cell.markDefs, origin)}</td>`,
          ).join("") + "</tr>").join("");
        out += `<table style="border-collapse:collapse;margin:0 0 14px">${rows}</table>`;
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** Server entry: PT canonical + plain projection, legacy fallback. */
export function normalizeRichBody(body: string, ptJson: string | undefined, profile: PortableProfile): { body: string; body_pt: string } {
  if (ptJson && ptJson.trim()) {
    let parsed: unknown;
    try { parsed = JSON.parse(ptJson); }
    catch { throw new Error("That content could not be saved. Please try again."); }
    const v = validatePortableText(parsed, profile);
    // ED-38: human, actionable error — never raw validation paths.
    if (!v.ok) throw new Error(humanPortableError(v.errors, profile));
    return { body: portableToPlain(v.value), body_pt: JSON.stringify(v.value) };
  }
  // ED-42: legacy plain parse is profile-validated too. Content richer
  // than the profile (e.g. a heading in a member post via API) is
  // downgraded keeping visible text, never stored unvalidated; plain
  // stays the projection so drift checks hold.
  const downgraded = downgradePortableToProfile(legacyTextToPortable(body ?? ""), profile);
  const v = validatePortableText(downgraded, profile);
  if (!v.ok) throw new Error(humanPortableError(v.errors, profile));
  return { body: portableToPlain(v.value), body_pt: JSON.stringify(v.value) };
}

/**
 * Parse stored PT JSON. Validates against the lesson profile (the
 * superset allowlist) so admin/lesson blocks render on member surfaces
 * too; returns null for missing/invalid JSON. This is the one parse
 * door for render, excerpt and edit-prefill (ED-26/28/29).
 */
export function parsePortableText(ptJson?: string | null): PortableText | null {
  if (!ptJson || !ptJson.trim()) return null;
  try {
    const v = validatePortableText(JSON.parse(ptJson), "lesson");
    return v.ok ? v.value : null;
  } catch { return null; }
}

/**
 * The one render path for stored rich content (ED-13/26/27): PT when
 * present — unconditionally, so a labeled link renders as an anchor on
 * its label, never `label (url)` — else the legacy plain body parsed
 * through the same PT renderer (pre-backfill rows only; the plain
 * projection is never a render source when PT exists).
 */
export function renderBodyHtml(
  body: string, ptJson?: string | null, opts?: PortableRenderOptions,
): string {
  const pt = parsePortableText(ptJson);
  if (pt) return renderPortableHtml(pt, opts);
  return body?.trim() ? renderPortableHtml(legacyTextToPortable(body), opts) : "";
}

/** Visible text of PT: labels only, no markers, no media/embed URLs. */
function portableVisibleText(pt: PortableText): string {
  const inline = (
    children: PortableInline[] | undefined,
  ): string => (children ?? []).map((c) => c._type === "mention"
    ? (c.kind && RESOURCE_KINDS.includes(c.kind) ? c.label : `@${c.label}`)
    : c._type === "span" ? c.text : "").join("");
  const parts: string[] = [];
  for (const b of pt) {
    if (b._type === "block") parts.push(inline(b.children));
    else if (b._type === "code") parts.push(b.code);
    else if (b._type === "table")
      parts.push((b.rows ?? []).map((row) =>
        (row.cells ?? []).map((cell) => inline(cell.children)).join(" ")).join(" "));
    // image/youtube/divider: no visible text, never leak their URLs.
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Clean excerpt for cards/search/meta/notifications (ED-29), derived
 * from PT when present: link labels only (no `label (url)`), mentions
 * as @Name, no ** markers, no media/YouTube URLs. Legacy rows without
 * PT go through the legacy parser after dropping the plain
 * projection's ` (url)` suffix, so they excerpt cleanly too.
 */
export function bodyExcerpt(
  body: string, ptJson?: string | null, max = 240,
): string {
  const pt = parsePortableText(ptJson)
    ?? legacyTextToPortable(
      (body ?? "").replace(/\s+\(https?:\/\/[^\s)]+\)/g, ""));
  const text = portableVisibleText(pt);
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const wordBreak = cut.lastIndexOf(" ");
  return (wordBreak > max * 0.6 ? cut.slice(0, wordBreak) : cut)
    .replace(/\s+$/, "") + "…";
}

/**
 * Structured excerpt HTML for feed cards / moderation queues (ED-26):
 * truncated PT rendered inline (links stay anchors on their label,
 * mentions stay chips, bold/italic/code kept) with media, embeds,
 * tables, code blocks and headings flattened out — a card excerpt is
 * text, never an iframe or a raw URL.
 */
export function renderExcerptHtml(
  body: string, ptJson?: string | null, max = 280, opts?: PortableRenderOptions,
): string {
  const pt = parsePortableText(ptJson)
    ?? legacyTextToPortable(
      (body ?? "").replace(/\s+\(https?:\/\/[^\s)]+\)/g, ""));
  return truncatePortable(pt, max)
    .filter((b): b is PortableTextBlock => b._type === "block")
    .map((b) => inlineToHtml(b.children, b.markDefs, opts))
    .filter(Boolean)
    .join(" ");
}

/** Skool card preview: first media in the body (image or YouTube),
 *  else the post image_url. Video previews use the YouTube thumbnail
 *  and get a play pill in the card; plain images get no overlay.
 *  Legacy posts (pre-Portable-Text, or a body_pt backfill that kept
 *  only text) carry media as plain-body markers — an uploaded media
 *  path, an image URL, or a YouTube URL, on their own line or inline —
 *  so when body_pt yields no media the legacy body is scanned in
 *  document order before falling back to image_url. */
export function firstMediaPreview(
  ptJson?: string | null, imageUrl?: string | null, legacyBody?: string | null,
): { src: string; video: boolean; alt?: string } | null {
  const pt = parsePortableText(ptJson);
  if (pt) {
    for (const b of pt) { const prev = mediaPreview(b); if (prev) return prev; }
  }
  if (legacyBody) {
    // Code fences are quoted text, never embeds.
    const text = legacyBody.replace(/```[\s\S]*?(?:```|$)/g, " ");
    for (const m of text.matchAll(
      /\/api\/community\/media\/community\/[A-Za-z0-9-]+\.(?:png|jpg|webp|gif)|https?:\/\/[^\s<>"']+/g,
    )) {
      const tok = m[0].replace(/[.,;:!?)]+$/, "");
      if (MEDIA_PATH_RE.test(tok)) return { src: tok, video: false };
      const ref = recognizeEmbed(tok);
      if (ref) { const prev = mediaPreview({ _type: "media", _key: "", kind: "embed", provider: ref.provider, providerId: ref.providerId }); if (prev) return prev; }
      if (IMAGE_URL_RE.test(tok) && isValidPortableImageSrc(tok))
        return { src: tok, video: false };
    }
  }
  if (imageUrl && isValidPortableImageSrc(imageUrl)) return { src: imageUrl, video: false };
  return null;
}
