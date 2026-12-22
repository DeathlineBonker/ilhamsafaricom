// Media registry: the ONE owner of recognize/validate/render/preview/
// email/plain for every media kind + embed provider (R1). Adding a
// kind/provider = one entry here, not six files.
import type { EmbedProvider, MediaBlock, MediaKind } from "./model";
import { legacyToMedia } from "./model";
import { escapeHtml } from "../../../../src/lib/format";

export const MEDIA_PATH_RE =
  /^\/api\/community\/media\/community\/[A-Za-z0-9-]+\.(?:png|jpg|webp|gif|mp4|webm|mp3|m4a|ogg|pdf|ppt|pptx|doc|docx|xls|xlsx|zip)$/;
const EXT_KIND: Record<string, MediaKind> = {
  png:"image",jpg:"image",jpeg:"image",webp:"image",gif:"image",
  mp4:"video",webm:"video",mp3:"audio",m4a:"audio",ogg:"audio",pdf:"file",
  ppt:"file",pptx:"file",doc:"file",docx:"file",xls:"file",xlsx:"file",zip:"file",
};
export function kindFromSrc(src: string): MediaKind | null {
  const ext = src.split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "";
  return EXT_KIND[ext] ?? null;
}
export interface EmbedRef { provider: EmbedProvider; providerId: string; vertical?: boolean }
export function recognizeEmbed(url: string): EmbedRef | null {
  let u: URL; try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.replace(/^www\.|^m\./, "");
  if (host === "youtu.be") {
    const id = u.pathname.split("/")[1] ?? "";
    return /^[\w-]{11}$/.test(id) ? { provider:"youtube", providerId:id } : null;
  }
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") { const id = u.searchParams.get("v") ?? "";
      return /^[\w-]{11}$/.test(id) ? { provider:"youtube", providerId:id } : null; }
    const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([^/?#]+)/);
    return m && /^[\w-]{11}$/.test(m[2])
      ? { provider:"youtube", providerId:m[2], vertical: m[1]==="shorts" } : null;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const id = u.pathname.match(/\/(?:video\/)?(\d{5,})/)?.[1] ?? "";
    return id ? { provider:"vimeo", providerId:id } : null;
  }
  if (host === "loom.com") {
    const id = u.pathname.match(/\/(?:share|embed)\/([A-Za-z0-9]{16,})/)?.[1] ?? "";
    return id ? { provider:"loom", providerId:id } : null;
  }
  // Presentation embeds (phase E): same embed kind, direct iframe
  // render — never the video facade, never a lesson header video.
  if (host === "docs.google.com") {
    const id = u.pathname.match(/^\/presentation\/d\/([\w-]{20,64})(?:\/|$)/)?.[1] ?? "";
    return id ? { provider:"slides", providerId:id } : null;
  }
  if (host === "canva.com") {
    const id = u.pathname.match(/^\/design\/([A-Za-z0-9_-]{8,32})(?:\/|$)/)?.[1] ?? "";
    return id ? { provider:"canva", providerId:id } : null;
  }
  return null;
}
/** Video vs presentation: the ONE category split every caller that
 *  means "video" (lesson header, MCP guard, slash Video) must use,
 *  so a Slides/Canva link can never pass as a header video. */
export type EmbedCategory = "video" | "presentation";
export const embedCategory = (provider: EmbedProvider): EmbedCategory =>
  provider === "slides" || provider === "canva" ? "presentation" : "video";
export function recognizeVideoEmbed(url: string): EmbedRef | null {
  const ref = recognizeEmbed(url);
  return ref && embedCategory(ref.provider) === "video" ? ref : null;
}
export const youtubeIdFromUrl = (url: string): string | null => {
  const r = recognizeEmbed(url); return r?.provider === "youtube" ? r.providerId : null;
};
export function embedPageUrl(b: MediaBlock): string {
  if (b.provider === "vimeo") return `https://vimeo.com/${b.providerId}`;
  if (b.provider === "loom") return `https://www.loom.com/share/${b.providerId}`;
  if (b.provider === "slides") return `https://docs.google.com/presentation/d/${b.providerId}/edit`;
  if (b.provider === "canva") return `https://www.canva.com/design/${b.providerId}/view`;
  return `https://www.youtube.com/watch?v=${b.providerId}`;
}
export function embedSrc(b: MediaBlock, autoplay = false): string {
  const ap = autoplay ? "&autoplay=1" : "";
  if (b.provider === "vimeo") return `https://player.vimeo.com/video/${b.providerId}?dnt=1${autoplay?"&autoplay=1":""}`;
  if (b.provider === "loom") return `https://www.loom.com/embed/${b.providerId}${autoplay?"?autoplay=1":""}`;
  if (b.provider === "slides") return `https://docs.google.com/presentation/d/${b.providerId}/embed?start=false&loop=false&delayms=3000`;
  if (b.provider === "canva") return `https://www.canva.com/design/${b.providerId}/view?embed`;
  return `https://www.youtube-nocookie.com/embed/${b.providerId}?rel=0${ap}`;
}
export function embedThumbnail(b: MediaBlock): string | null {
  if (b.poster) return b.poster;
  if (b.provider === "youtube") return `https://i.ytimg.com/vi/${b.providerId}/hqdefault.jpg`;
  return null;
}
export function isSafeMediaSrc(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const src = raw.trim();
  if (!src || src.length > 2048 || /[\s<>"'`\\\u0000-\u001f\u007f]/.test(src)) return false;
  if (MEDIA_PATH_RE.test(src)) return true;
  try { const u = new URL(src);
    return u.protocol === "https:" && !u.username && !u.password && !!u.hostname;
  } catch { return false; }
}
const dims = (b: MediaBlock) =>
  `${b.width ? ` width="${b.width}"` : ""}${b.height ? ` height="${b.height}"` : ""}`;
const ratio = (b: MediaBlock) =>
  b.width && b.height ? ` style="aspect-ratio:${b.width}/${b.height}"` : "";
const caption = (b: MediaBlock) =>
  b.caption ? `<figcaption class="media__caption">${escapeHtml(b.caption)}</figcaption>` : "";
const fmtSize = (n?: number) => !n ? "" :
  n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n/1024)} KB` : `${(n/1048576).toFixed(1)} MB`;

/** One markup for every surface; viewer reads data-media-* only. */
export function renderMediaHtml(raw: unknown, opts: { group?: string } = {}): string {
  const b = legacyToMedia(raw); if (!b) return "";
  const g = opts.group ? ` data-media-group="${escapeHtml(opts.group)}"` : "";
  switch (b.kind) {
    case "image": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<figure class="media media--image" data-media-kind="image"${g}>` +
        `<img class="media__img" data-media-open src="${escapeHtml(b.src.trim())}" alt="${escapeHtml(b.alt ?? "")}"${dims(b)} loading="lazy" />${caption(b)}</figure>`;
    }
    case "embed": {
      if (!b.provider || !b.providerId || !/^[\w-]{5,64}$/.test(b.providerId)) return "";
      if (embedCategory(b.provider) === "presentation") {
        // Direct lazy iframe, sandboxed; no facade (viewer only
        // swaps video facades) and no autoplay machinery.
        return `<figure class="media media--embed media--presentation" data-media-kind="embed" data-media-provider="${b.provider}" data-media-provider-id="${escapeHtml(b.providerId)}">` +
          `<iframe class="media__frame" src="${escapeHtml(embedSrc(b))}" title="Presentation" loading="lazy" sandbox="allow-scripts allow-same-origin allow-popups" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>${caption(b)}</figure>`;
      }
      const thumb = embedThumbnail(b);
      const vertical = b.height && b.width && b.height > b.width;
      return `<figure class="media media--embed${vertical ? " media--vertical" : ""}" data-media-kind="embed" data-media-provider="${b.provider}" data-media-provider-id="${escapeHtml(b.providerId)}"${ratio(b)}>` +
        `<a class="media__facade" data-media-facade href="${escapeHtml(embedPageUrl(b))}" target="_blank" rel="noopener noreferrer" aria-label="Play video">` +
        (thumb ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" />` : `<span class="media__facade-blank"></span>`) +
        `<span class="media__play" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span></a>${caption(b)}</figure>`;
    }
    case "video": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<figure class="media media--video" data-media-kind="video"${ratio(b)}>` +
        `<video class="media__video" data-media-video src="${escapeHtml(b.src.trim())}"${b.poster && isSafeMediaSrc(b.poster) ? ` poster="${escapeHtml(b.poster)}"` : ""}${dims(b)} controls playsinline preload="metadata"></video>${caption(b)}</figure>`;
    }
    case "audio": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<figure class="media media--audio" data-media-kind="audio">` +
        `<audio class="media__audio" src="${escapeHtml(b.src.trim())}" controls preload="metadata"></audio>${caption(b)}</figure>`;
    }
    case "file": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      const name = b.name || b.src.split("/").pop() || "Download file";
      const card = `<a class="media__file" href="${escapeHtml(b.src.trim())}" download>` +
        `<span class="media__file-name">${escapeHtml(name)}</span>` +
        (b.size ? `<span class="media__file-size">${fmtSize(b.size)}</span>` : "") + `</a>`;
      // PDF reads inline (upload door serves it inline) with the
      // download card kept below; office/ZIP stay download-only —
      // no fake PPTX viewer (phase E decision).
      if (b.mime === "application/pdf" || /\.pdf(?:[?#]|$)/i.test(b.src.trim()))
        return `<figure class="media media--file media--pdf" data-media-kind="file">` +
          `<iframe class="media__frame media__pdf" src="${escapeHtml(b.src.trim())}" title="${escapeHtml(name)}" loading="lazy"></iframe>${card}${caption(b)}</figure>`;
      return `<p class="media media--file" data-media-kind="file">${card}</p>`;
    }
    case "link": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<p class="media media--link" data-media-kind="link"><a href="${escapeHtml(b.src.trim())}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(b.caption || b.src.trim())}</a></p>`;
    }
  }
}
export function mediaPreview(raw: unknown): { src: string; video: boolean; alt?: string } | null {
  const b = legacyToMedia(raw); if (!b) return null;
  if (b.kind === "image" && b.src && isSafeMediaSrc(b.src))
    return { src: b.src, video: false, ...(b.alt ? { alt: b.alt } : {}) };
  if (b.kind === "embed") { const t = b.provider === "youtube" && b.providerId ? `https://i.ytimg.com/vi/${b.providerId}/mqdefault.jpg` : embedThumbnail(b); return t ? { src: t, video: true } : null; }
  if (b.kind === "video" && b.poster && isSafeMediaSrc(b.poster)) return { src: b.poster, video: true };
  return null;
}
export function mediaPlain(raw: unknown): string {
  const b = legacyToMedia(raw); if (!b) return "";
  if (b.kind === "embed") return embedPageUrl(b);
  return b.src && isSafeMediaSrc(b.src) ? b.src.trim() : "";
}
/** Email media: absolute https URLs only, images capped at the
 *  template's inner width (512px) with a meaningful alt (author
 *  alt, else caption, else a plain description — never empty,
 *  never a filename), and every non-image kind as a labeled
 *  underlined hyperlink, never a visible raw URL. */
export function renderMediaEmailHtml(raw: unknown, origin: string): string {
  const b = legacyToMedia(raw); if (!b) return "";
  const base = origin.replace(/\/$/, "");
  const abs = (s: string) => s.startsWith("//") ? `https:${s}`
    : s.startsWith("/") ? base + s
    : s.replace(/^http:\/\//i, "https://");
  const link = (href: string, label: string) =>
    `<p style="margin:0 0 14px"><a href="${escapeHtml(abs(href))}" style="color:#3f5244;text-decoration:underline">${escapeHtml(label)}</a></p>`;
  if (b.kind === "image" && b.src && isSafeMediaSrc(b.src)) {
    const width = Math.min(512, Math.max(1, Math.round(b.width ?? 512)));
    const alt = (b.alt ?? "").trim() || (b.caption ?? "").trim()
      || "Image shared in the community";
    return `<p style="margin:0 0 14px"><img src="${escapeHtml(abs(b.src.trim()))}" alt="${escapeHtml(alt)}" width="${width}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;border-radius:8px"></p>` +
      (b.caption && b.caption.trim() !== alt
        ? `<p style="margin:-8px 0 14px;font-size:13px;color:#5e5953">${escapeHtml(b.caption)}</p>` : "");
  }
  if (b.kind === "embed" && b.provider) {
    const t = embedThumbnail(b);
    const label = embedCategory(b.provider) === "presentation"
      ? "Open presentation" : "Watch video";
    const alt = (b.caption ?? "").trim() || label;
    return t
      ? `<p style="margin:0 0 14px"><a href="${escapeHtml(embedPageUrl(b))}" style="text-decoration:underline"><img src="${escapeHtml(abs(t))}" alt="${escapeHtml(alt)}" width="512" style="display:block;width:100%;max-width:512px;height:auto;border:0;border-radius:8px"></a></p>`
      : link(embedPageUrl(b), label);
  }
  if (!b.src || !isSafeMediaSrc(b.src)) return "";
  const fallback = b.kind === "video" ? "Watch video"
    : b.kind === "audio" ? "Listen to audio"
    : b.kind === "link" ? "Open link"
    : /\.pdf(?:[?#]|$)/i.test(b.src) ? "Open PDF document" : "Download file";
  let label = (b.name ?? "").trim() || (b.caption ?? "").trim() || fallback;
  if (/^https?:\/\//i.test(label)) {
    try { label = new URL(label).hostname.replace(/^www\./, ""); }
    catch { label = fallback; }
  }
  return link(b.src.trim(), label);
}

// ── Upload + serve spec (R3): ONE table client and server both read.
// Caps per Henry-approved recommendation: image 5/10 MB, video staff
// 200 MB (member = embed), audio/PDF 25/50 MB, member daily envelope
// 20 files / 50 MB across image+audio+file.
import { canRoleNumber } from "../capability";
import type { UploadKind } from "./model";
const MB = 1024 * 1024;
export interface UploadSpec {
  mime: string; ext: string; kind: UploadKind;
  memberBytes: number | null; staffBytes: number;
}
export const UPLOAD_SPECS: UploadSpec[] = [
  { mime: "image/png", ext: "png", kind: "image", memberBytes: 5 * MB, staffBytes: 10 * MB },
  { mime: "image/jpeg", ext: "jpg", kind: "image", memberBytes: 5 * MB, staffBytes: 10 * MB },
  { mime: "image/webp", ext: "webp", kind: "image", memberBytes: 5 * MB, staffBytes: 10 * MB },
  { mime: "image/gif", ext: "gif", kind: "image", memberBytes: 5 * MB, staffBytes: 10 * MB },
  { mime: "image/svg+xml", ext: "svg", kind: "image", memberBytes: null, staffBytes: 10 * MB },
  { mime: "video/mp4", ext: "mp4", kind: "video", memberBytes: null, staffBytes: 200 * MB },
  { mime: "video/webm", ext: "webm", kind: "video", memberBytes: null, staffBytes: 200 * MB },
  { mime: "audio/mpeg", ext: "mp3", kind: "audio", memberBytes: 25 * MB, staffBytes: 50 * MB },
  { mime: "audio/mp4", ext: "m4a", kind: "audio", memberBytes: 25 * MB, staffBytes: 50 * MB },
  { mime: "audio/x-m4a", ext: "m4a", kind: "audio", memberBytes: 25 * MB, staffBytes: 50 * MB },
  { mime: "audio/ogg", ext: "ogg", kind: "audio", memberBytes: 25 * MB, staffBytes: 50 * MB },
  { mime: "application/pdf", ext: "pdf", kind: "file", memberBytes: 25 * MB, staffBytes: 50 * MB },
  // Office/ZIP lesson material: staff-only (member file = PDF),
  // served attachment + nosniff, never executed or previewed inline.
  { mime: "application/vnd.ms-powerpoint", ext: "ppt", kind: "file", memberBytes: null, staffBytes: 50 * MB },
  { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", ext: "pptx", kind: "file", memberBytes: null, staffBytes: 50 * MB },
  { mime: "application/msword", ext: "doc", kind: "file", memberBytes: null, staffBytes: 50 * MB },
  { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx", kind: "file", memberBytes: null, staffBytes: 50 * MB },
  { mime: "application/vnd.ms-excel", ext: "xls", kind: "file", memberBytes: null, staffBytes: 50 * MB },
  { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx", kind: "file", memberBytes: null, staffBytes: 50 * MB },
  { mime: "application/zip", ext: "zip", kind: "file", memberBytes: null, staffBytes: 50 * MB },
  { mime: "application/x-zip-compressed", ext: "zip", kind: "file", memberBytes: null, staffBytes: 50 * MB },
];
export const MEMBER_DAILY_UPLOADS = 20;
export const MEMBER_DAILY_BYTES = 50 * MB;
export const uploadSpecForMime = (mime: string): UploadSpec | null =>
  UPLOAD_SPECS.find((s) => s.mime === mime) ?? null;
export const uploadCapBytes = (spec: UploadSpec, isStaff: boolean): number | null =>
  isStaff ? spec.staffBytes : spec.memberBytes;
export const uploadAccept = (kinds: UploadKind[], isStaff = false): string =>
  UPLOAD_SPECS.filter((s) => kinds.includes(s.kind) && uploadCapBytes(s, isStaff) !== null)
    .map((s) => s.mime).join(",");
export const UPLOAD_KIND_LABEL: Record<UploadKind, string> = {
  image: "Images (PNG, JPG, WebP, GIF)", video: "Video (MP4 or WebM)",
  audio: "Audio (MP3, M4A, OGG)", file: "Files (PDF, PPT, Word, Excel, ZIP)",
};

/** Magic-byte check per kind: never trust the client-supplied MIME. */
export function matchesMagicBytes(head: Uint8Array, type: string): boolean {
  const starts = (...sig: number[]) => sig.every((b, i) => head[i] === b);
  const ascii = (off: number, s: string) =>
    [...s].every((c, i) => head[off + i] === c.charCodeAt(0));
  switch (type) {
    case "image/png": return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/jpeg": return starts(0xff, 0xd8, 0xff);
    case "image/gif": return ascii(0, "GIF8");
    case "image/webp": return ascii(0, "RIFF") && ascii(8, "WEBP");
    case "image/svg+xml": {
      const text = new TextDecoder().decode(head).replace(/^\uFEFF/, "").trimStart().toLowerCase();
      return text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg"));
    }
    case "video/mp4": case "audio/mp4": case "audio/x-m4a": return ascii(4, "ftyp");
    case "video/webm": return starts(0x1a, 0x45, 0xdf, 0xa3);
    case "audio/mpeg":
      return ascii(0, "ID3") || (head[0] === 0xff && [0xfb, 0xf3, 0xf2].includes(head[1]));
    case "audio/ogg": return ascii(0, "OggS");
    case "application/pdf": return ascii(0, "%PDF-");
    // ZIP container (pptx/docx/xlsx/zip) and OLE compound file
    // (ppt/doc/xls): magic proves the container family, not which
    // office format — honest limit, attachment serving contains it.
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    case "application/zip": case "application/x-zip-compressed":
      return starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06)
        || starts(0x50, 0x4b, 0x07, 0x08);
    case "application/vnd.ms-powerpoint": case "application/msword":
    case "application/vnd.ms-excel":
      return starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    default: return false;
  }
}

/** Private-community media needs active membership (or staff). */
export function mediaAccessAllowed(
  visibility: string, status: string | null, role: number,
): boolean {
  if (visibility !== "private") return true;
  // Staff set = gate.view row (owner/admin/editor/staff).
  return canRoleNumber(role, "gate.view") || status === "active";
}
export function sanitizeDownloadName(name: string): string {
  const clean = name.replace(/[\\/\u0000-\u001f\u007f"]/g, "_").trim().slice(0, 180);
  return clean || "download";
}
/** Serve headers (R3): public UUID files immutable; private never
 *  shared-cached; CSP sandbox neutralises script in a navigated SVG. */
export function mediaHeaders(
  contentType: string, isPrivate: boolean, disposition?: string | null,
): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Cache-Control": isPrivate
      ? "private, max-age=300"
      : "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox",
    "Content-Disposition": disposition || "inline",
    "Accept-Ranges": "bytes",
  };
}
/** Parse a single Range header. null = no range; "invalid" = 416. */
export function parseRange(
  header: string | null, size: number,
): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = header.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === "" && m[2] === "") || size <= 0) return "invalid";
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix <= 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start > end || start >= size) return "invalid";
  return { start, end };
}
