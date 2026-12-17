// ED-39: paste cleanup for content copied from Google Docs / Word /
// the web. Basic formatting the profile allows (bold, italic, lists,
// links, headings for admin/lesson) survives; foreign styling (font,
// colour, class, mso-* cruft) is stripped; external images are never
// hotlinked silently — they are removed and counted so the editor can
// tell the member to upload instead. Pure string transform (no DOM),
// unit-tested; TipTap's schema parse is the second line of defence.
import { editorProfile, type EditorProfile } from "./editor-profiles";
import { isValidPortableImageSrc, sanitizePortableHref } from "./portable";

export interface PasteCleanup {
  html: string;
  /** External <img> removed instead of hotlinked. */
  removedImages: number;
  /** True when anything was stripped/changed. */
  changed: boolean;
}

const DROP_WITH_CONTENT =
  /<(script|style|iframe|object|embed|form|noscript|svg|math|head|title)\b[\s\S]*?<\/\1\s*>/gi;
const DROP_TAG = /<\/?(?:meta|link|base|input|button|select|textarea|video|audio|source|canvas)\b[^>]*>/gi;

export function cleanPastedHtml(
  rawHtml: string,
  profile: EditorProfile = editorProfile("member"),
): PasteCleanup {
  let html = String(rawHtml ?? "");
  const original = html;
  let removedImages = 0;

  // Google Docs wraps everything in <b id="docs-internal-guid-...">
  // with font-weight:normal; Word adds <o:p>, conditional comments,
  // and class="MsoNormal" paragraphs.
  html = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/?[a-z]+:[a-z]+\b[^>]*>/gi, "") // <o:p>, <w:...>
    .replace(/<b\b[^>]*id="docs-internal-guid[^>]*>/gi, "")
    .replace(DROP_WITH_CONTENT, "")
    .replace(DROP_TAG, "");

  // Images: keep only our own uploaded media (or https the PT
  // allowlist accepts AND that is already ours). External srcs are
  // hotlinks — remove and report, never embed silently (ED-39).
  html = html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = tag.match(/\bsrc\s*=\s*"([^"]*)"|\bsrc\s*=\s*'([^']*)'/i);
    const url = (src?.[1] ?? src?.[2] ?? "").trim();
    const alt = tag.match(/\balt\s*=\s*"([^"]*)"/i)?.[1] ?? "";
    if (url && isValidPortableImageSrc(url) && url.startsWith("/api/community/media/"))
      return `<img src="${url}" alt="${alt.replace(/"/g, "&quot;")}">`;
    removedImages++;
    return "";
  });

  // Links: keep safe hrefs only; unsafe ones unwrap to their text.
  html = html.replace(
    /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi,
    (_m, attrs: string, inner: string) => {
      const href = attrs.match(/\bhref\s*=\s*"([^"]*)"|\bhref\s*=\s*'([^']*)'/i);
      const url = sanitizePortableHref((href?.[1] ?? href?.[2] ?? "").trim());
      return url ? `<a href="${url.replace(/"/g, "&quot;")}">${inner}</a>` : inner;
    },
  );

  const rich = profile.name !== "member";
  const allowed = new Set([
    "p", "br", "strong", "b", "em", "i", "code", "ul", "ol", "li",
    "blockquote", "a", "img",
    ...(rich ? ["h2", "h3", "pre", "hr", "u", "s", "mark"] : []),
    ...(profile.name === "lesson"
      ? ["table", "thead", "tbody", "tr", "th", "td"] : []),
  ]);
  // Normalize aliases, demote h1/h4-h6 to the profile's heading range
  // (or paragraphs for members), strip every attribute except the
  // href/src/alt already sanitized above.
  html = html.replace(/<\/?([a-z][a-z0-9]*)\b([^>]*)>/gi, (tag, nameRaw: string, attrs: string) => {
    const closing = tag.startsWith("</");
    let name = nameRaw.toLowerCase();
    if (name === "div" || name === "section" || name === "article") name = "p";
    if (/^h[1-6]$/.test(name)) {
      if (!rich) name = "p";
      else name = name === "h1" || name === "h2" ? "h2" : "h3";
    }
    if (name === "strike" || name === "del") name = "s";
    if (!allowed.has(name)) return ""; // unwrap: keep inner text
    if (name === "a" || name === "img") return tag; // already sanitized
    if (closing) return `</${name}>`;
    void attrs;
    return `<${name}>`;
  });

  // Word/Google Docs sprinkle &nbsp; runs and empty paragraphs.
  html = html
    .replace(/&nbsp;/gi, " ")
    .replace(/<p>\s*<\/p>/gi, "")
    .replace(/\s{3,}/g, "  ")
    .trim();

  return { html, removedImages, changed: html !== original.trim() };
}
