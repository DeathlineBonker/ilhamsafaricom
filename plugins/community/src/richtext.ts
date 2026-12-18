// Legacy plain-text projection beside Portable Text (Kontrak G
// inventory, 18 Dec): LIVE in production — postDisplay (feed.ts,
// PostCard.astro) and linkify (classroom course page, legacy lesson
// bodies); isEmbedLine/splitFirstLineTitle live internally under
// postDisplay. DEAD in production, named for Kontrak I because
// removal must also touch the rules.ts re-export + feed.test.ts
// (outside the editor slice): extractYouTubeIds, richExcerpt, and
// the rules.ts re-exports of isEmbedLine/splitFirstLineTitle/
// youtubeIdFromUrl (test-only consumers). Pure, no imports beyond
// the media registry, so client scripts, Astro frontmatter and
// admin React share the exact same capture/render rules.

import { MEDIA_PATH_RE, recognizeEmbed, renderMediaHtml, kindFromSrc, youtubeIdFromUrl } from "./media/registry";
export { MEDIA_PATH_RE, youtubeIdFromUrl };
const IMAGE_URL_RE = /\.(?:png|jpe?g|webp|gif)(?:\?[^\s]*)?$/i;

export function extractYouTubeIds(text: string, max = 3): string[] {
  const ids: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/g)) {
    const clean = m[0].replace(/[.,;:!?)]+$/, "");
    const id = youtubeIdFromUrl(clean);
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= max) break;
  }
  return ids;
}

/** A line that is only an embed/link/mention — never a post title. */
export function isEmbedLine(line: string): boolean {
  const t = line.trim();
  return MEDIA_PATH_RE.test(t) || /^https?:\/\/\S+$/.test(t) || /^@[\w.-]+$/.test(t);
}

const stripMarkers = (s: string) =>
  s.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2").trim();

function fallbackTitle(lines: string[]): string {
  const first = lines.map((l) => l.trim()).find(Boolean) ?? "";
  if (MEDIA_PATH_RE.test(first) || IMAGE_URL_RE.test(first)) return "Photo post";
  if (youtubeIdFromUrl(first)) return "Video post";
  if (/^https?:\/\/\S+$/.test(first)) return "Shared link";
  return "Untitled post";
}

/**
 * One-box composer: title is the first real text line. Media/URL/embed/
 * mention lines before (or after) it stay in the body, in order — an
 * image pasted first must not become the title. Embed-only posts get a
 * sensible fallback title, never the raw path/URL.
 */
export function splitFirstLineTitle(text: string): { title: string; body: string } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const idx = lines.findIndex((l) => l.trim() && !isEmbedLine(l));
  if (idx === -1) {
    const body = lines.join("\n").trim();
    return { title: body ? fallbackTitle(lines) : "", body };
  }
  const rawTitle = stripMarkers(lines[idx].trim());
  const title = rawTitle.slice(0, 200);
  const rest = [...lines];
  // Overflow past the title cap stays in the body instead of vanishing.
  rest.splice(idx, 1, ...(rawTitle.length > 200 ? [rawTitle.slice(200).trim()] : []));
  return { title, body: rest.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

/**
 * Defensive display for posts saved before the title fix (title is a
 * media path/URL/embed line): re-derive title/body exactly as the
 * composer would now, so the media renders as media, not a raw path.
 * Normal posts pass through untouched.
 */
export function postDisplay(title: string, body: string): { title: string; body: string } {
  if (!isEmbedLine(title)) return { title, body };
  const combined = [title.trim(), body].filter(Boolean).join("\n");
  const split = splitFirstLineTitle(combined);
  // split keeps the embed line in body; if the body's first text line
  // became the title it is removed from body, mirroring a fresh post.
  return split;
}

/** Plain-text excerpt for cards/search/meta: embed lines and markers out. */
export function richExcerpt(text: string, max = 240): string {
  const kept = text.replace(/\r\n/g, "\n").split("\n").filter((l) => !isEmbedLine(l));
  return stripMarkers(kept.join(" ")).replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Safe render: escape everything first, then wrap uploaded media,
 * http(s) URLs (image/YouTube/link), **bold**, *italic*, @mentions.
 * Output is HTML-safe; no other markup in the input survives.
 */
export function linkify(text: string, opts: { youtube?: boolean } = {}): string {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const withMedia = esc.replace(/\/api\/community\/media\/community\/[A-Za-z0-9-]+\.(?:png|jpg|webp|gif|mp4|webm|mp3|m4a|ogg|pdf)/g,
    (m) => renderMediaHtml({ _type: "media", _key: "", kind: kindFromSrc(m) ?? "image", src: m }));
  const withLinks = withMedia.replace(/https?:\/\/[^\s<]+/g, (m) => {
    const trail = m.match(/[.,;:!?)]+$/)?.[0] ?? "";
    const url = trail ? m.slice(0, -trail.length) : m;
    const ref = opts.youtube ? recognizeEmbed(url.replace(/&amp;/g, "&")) : null;
    if (ref)
      return renderMediaHtml({ _type: "media", _key: "", kind: "embed", provider: ref.provider, providerId: ref.providerId, ...(ref.vertical ? { width: 9, height: 16 } : {}) }) + trail;
    if (IMAGE_URL_RE.test(url))
      return renderMediaHtml({ _type: "media", _key: "", kind: "image", src: url.replace(/&amp;/g, "&") }) + trail;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${url}</a>${trail}`;
  });
  // Formatting last, on already-escaped text. Content excludes * and <
  // so a marker pair can never span a generated tag or swallow a URL.
  return withLinks
    .replace(/\*\*([^*\n<]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*([^*\n<]+)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[\s(])@([\w][\w.-]*)/g,
      '$1<span style="display:inline-block;padding:1px 9px;border-radius:999px;background:color-mix(in srgb,currentColor 10%,transparent);font-weight:650">@$2</span>');
}
