// Media registry: the ONE owner of recognize/validate/render/preview/
// email/plain for every media kind + embed provider (R1). Adding a
// kind/provider = one entry here, not six files.
import type { EmbedProvider, MediaBlock, MediaKind } from "./model";
import { legacyToMedia } from "./model";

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
export const esc = (s: string) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;")
  .replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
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
  b.caption ? `<figcaption class="media__caption">${esc(b.caption)}</figcaption>` : "";
const fmtSize = (n?: number) => !n ? "" :
  n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n/1024)} KB` : `${(n/1048576).toFixed(1)} MB`;

/** One markup for every surface; viewer reads data-media-* only. */
export function renderMediaHtml(raw: unknown, opts: { group?: string } = {}): string {
  const b = legacyToMedia(raw); if (!b) return "";
  const g = opts.group ? ` data-media-group="${esc(opts.group)}"` : "";
  switch (b.kind) {
    case "image": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<figure class="media media--image" data-media-kind="image"${g}>` +
        `<img class="media__img" data-media-open src="${esc(b.src.trim())}" alt="${esc(b.alt ?? "")}"${dims(b)} loading="lazy" />${caption(b)}</figure>`;
    }
    case "embed": {
      if (!b.provider || !b.providerId || !/^[\w-]{5,64}$/.test(b.providerId)) return "";
      const thumb = embedThumbnail(b);
      const vertical = b.height && b.width && b.height > b.width;
      return `<figure class="media media--embed${vertical ? " media--vertical" : ""}" data-media-kind="embed" data-media-provider="${b.provider}" data-media-provider-id="${esc(b.providerId)}"${ratio(b)}>` +
        `<a class="media__facade" data-media-facade href="${esc(embedPageUrl(b))}" target="_blank" rel="noopener noreferrer" aria-label="Play video">` +
        (thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" />` : `<span class="media__facade-blank"></span>`) +
        `<span class="media__play" aria-hidden="true">▶</span></a>${caption(b)}</figure>`;
    }
    case "video": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<figure class="media media--video" data-media-kind="video"${ratio(b)}>` +
        `<video class="media__video" data-media-video src="${esc(b.src.trim())}"${b.poster && isSafeMediaSrc(b.poster) ? ` poster="${esc(b.poster)}"` : ""}${dims(b)} controls playsinline preload="metadata"></video>${caption(b)}</figure>`;
    }
    case "audio": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<figure class="media media--audio" data-media-kind="audio">` +
        `<audio class="media__audio" src="${esc(b.src.trim())}" controls preload="metadata"></audio>${caption(b)}</figure>`;
    }
    case "file": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      const name = b.name || b.src.split("/").pop() || "Download file";
      return `<p class="media media--file" data-media-kind="file"><a class="media__file" href="${esc(b.src.trim())}" download>` +
        `<span class="media__file-name">${esc(name)}</span>` +
        (b.size ? `<span class="media__file-size">${fmtSize(b.size)}</span>` : "") + `</a></p>`;
    }
    case "link": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<p class="media media--link" data-media-kind="link"><a href="${esc(b.src.trim())}" target="_blank" rel="noopener noreferrer nofollow">${esc(b.caption || b.src.trim())}</a></p>`;
    }
  }
}
export function mediaPreview(raw: unknown): { src: string; video: boolean } | null {
  const b = legacyToMedia(raw); if (!b) return null;
  if (b.kind === "image" && b.src && isSafeMediaSrc(b.src)) return { src: b.src, video: false };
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
    return `<p style="margin:0 0 14px"><img src="${esc(abs(b.src.trim()))}" alt="${esc(b.alt ?? "")}" style="max-width:100%;height:auto;border-radius:8px"></p>`;
  if (b.kind === "embed") { const t = embedThumbnail(b);
    return t ? `<p style="margin:0 0 14px"><a href="${esc(embedPageUrl(b))}"><img src="${esc(t)}" alt="Watch video" width="480" height="360" style="max-width:100%;height:auto;border-radius:8px"></a></p>`
      : `<p style="margin:0 0 14px"><a href="${esc(embedPageUrl(b))}">Watch video</a></p>`; }
  const plain = mediaPlain(b);
  return plain ? `<p style="margin:0 0 14px"><a href="${esc(abs(plain))}">${esc(b.name || plain)}</a></p>` : "";
}
