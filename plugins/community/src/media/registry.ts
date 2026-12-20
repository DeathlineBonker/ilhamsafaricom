// Media registry: the ONE owner of recognize/validate/render/preview/
// email/plain for every media kind + embed provider (R1). Adding a
// kind/provider = one entry here, not six files.
import type { EmbedProvider, MediaBlock, MediaKind } from "./model";
import { legacyToMedia } from "./model";
import { escapeHtml } from "../../../../src/lib/format";

export const MEDIA_PATH_RE =
  /^\/api\/community\/media\/community\/[A-Za-z0-9-]+\.(?:png|jpg|webp|gif|mp4|webm|mp3|m4a|ogg|pdf)$/;
const EXT_KIND: Record<string, MediaKind> = {
  png:"image",jpg:"image",jpeg:"image",webp:"image",gif:"image",
  mp4:"video",webm:"video",mp3:"audio",m4a:"audio",ogg:"audio",pdf:"file",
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
  return null;
}
export const youtubeIdFromUrl = (url: string): string | null => {
  const r = recognizeEmbed(url); return r?.provider === "youtube" ? r.providerId : null;
};
export function embedPageUrl(b: MediaBlock): string {
  if (b.provider === "vimeo") return `https://vimeo.com/${b.providerId}`;
  if (b.provider === "loom") return `https://www.loom.com/share/${b.providerId}`;
  return `https://www.youtube.com/watch?v=${b.providerId}`;
}
export function embedSrc(b: MediaBlock, autoplay = false): string {
  const ap = autoplay ? "&autoplay=1" : "";
  if (b.provider === "vimeo") return `https://player.vimeo.com/video/${b.providerId}?dnt=1${autoplay?"&autoplay=1":""}`;
  if (b.provider === "loom") return `https://www.loom.com/embed/${b.providerId}${autoplay?"?autoplay=1":""}`;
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
      return `<p class="media media--file" data-media-kind="file"><a class="media__file" href="${escapeHtml(b.src.trim())}" download>` +
        `<span class="media__file-name">${escapeHtml(name)}</span>` +
        (b.size ? `<span class="media__file-size">${fmtSize(b.size)}</span>` : "") + `</a></p>`;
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
export function renderMediaEmailHtml(raw: unknown, origin: string): string {
  const b = legacyToMedia(raw); if (!b) return "";
  const abs = (s: string) => s.startsWith("/") ? origin + s : s;
  if (b.kind === "image" && b.src && isSafeMediaSrc(b.src))
    return `<p style="margin:0 0 14px"><img src="${escapeHtml(abs(b.src.trim()))}" alt="${escapeHtml(b.alt ?? "")}" style="max-width:100%;height:auto;border-radius:8px"></p>`;
  if (b.kind === "embed") { const t = embedThumbnail(b);
    return t ? `<p style="margin:0 0 14px"><a href="${escapeHtml(embedPageUrl(b))}"><img src="${escapeHtml(t)}" alt="Watch video" width="480" height="360" style="max-width:100%;height:auto;border-radius:8px"></a></p>`
      : `<p style="margin:0 0 14px"><a href="${escapeHtml(embedPageUrl(b))}">Watch video</a></p>`; }
  const plain = mediaPlain(b);
  return plain ? `<p style="margin:0 0 14px"><a href="${escapeHtml(abs(plain))}">${escapeHtml(b.name || plain)}</a></p>` : "";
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
  audio: "Audio (MP3, M4A, OGG)", file: "PDF files",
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
