// Media registry: the ONE owner of recognize/validate/render/preview/
// email/plain for every media kind + embed provider (R1). Adding a
// kind/provider = one entry here, not six files.
import type { EmbedProvider, MediaAccessClass, MediaBlock, MediaKind } from "./model";
export type { MediaAccessClass } from "./model";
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

/** ── Provider contract (Tahap 3 rombak player, 2026-12-30) ──────
 * ONE table states, per embed provider, who owns every player
 * concern. Every surface (body render, viewer stage/stop, portable
 * validation, About rules, MCP copy, editor insert/preview) reads
 * this table — no surface keeps its own provider whitelist and no
 * code special-cases a provider by name outside this table.
 *
 *  Embed murni (Henry 2026-12-30, scope global): SDQ renders
 *  figure + lazy iframe + caption only, for every provider.
 *  No SDQ facade, watermark, stage or fullscreen button sits
 *  over any player — classroom, feed and About alike.
 *  facade     provider = the player inside the iframe owns its
 *                        facade;
 *             none     = direct iframe, no facade at all.
 *  watermark  provider = the player's own watermark;
 *             none     = no watermark layer.
 *  fullscreen provider = the player's own fullscreen control
 *                        (iframe allow includes fullscreen);
 *             none     = no fullscreen affordance.
 *  loading    provider = lazy iframe, the player owns its
 *                        loading state (no SDQ spinner).
 *  stop       reload-iframe   = always reload the iframe to its
 *                        non-autoplay src (the provider facade
 *                        returns; sound dies even when playback
 *                        started inside the iframe);
 *             unload-in-place = park src, reload when visible.
 *  thumbnail  host     = SDQ can build a thumbnail URL itself
 *                        (email/preview only, never a facade);
 *             provider = thumbnail lives inside the player;
 *             poster   = only an author-supplied poster.
 *  surfaces   where the provider may appear: body (rich text),
 *             lesson-header (classroom header video), about
 *             (About gallery), editor (insert door), email.
 *
 * Adding a provider = one row here (recognize/pageUrl/src included);
 * every whitelist, label list and stop/stage decision follows. */
export type EmbedCategory = "video" | "presentation";
export type EmbedSurface = "body" | "lesson-header" | "about" | "editor" | "email";
export interface EmbedProviderContract {
  label: string;
  category: EmbedCategory;
  facade: "provider" | "none";
  watermark: "provider" | "none";
  fullscreen: "provider" | "none";
  loading: "provider";
  stop: "reload-iframe" | "unload-in-place";
  thumbnail: "host" | "provider" | "poster";
  surfaces: readonly EmbedSurface[];
  /** iframe `allow` attribute when the iframe is rendered. */
  allow: string;
  sandbox?: string;
  recognize: (u: URL, host: string) => { providerId: string; vertical?: boolean } | null;
  pageUrl: (providerId: string) => string;
  src: (providerId: string, autoplay: boolean) => string;
  thumbnailUrl?: (providerId: string, variant?: "facade" | "preview") => string;
}
const VIDEO_SURFACES: readonly EmbedSurface[] =
  ["body", "lesson-header", "about", "editor", "email"];
const PURE_VIDEO = {
  category: "video", facade: "provider", watermark: "none",
  fullscreen: "provider", loading: "provider", stop: "reload-iframe",
  surfaces: VIDEO_SURFACES,
  allow: "accelerometer; autoplay; encrypted-media; fullscreen",
} as const;
export const EMBED_PROVIDER_CONTRACTS: Record<EmbedProvider, EmbedProviderContract> = {
  youtube: {
    ...PURE_VIDEO, label: "YouTube", thumbnail: "host",
    recognize: (u, host) => {
      if (host === "youtu.be") {
        const id = u.pathname.split("/")[1] ?? "";
        return /^[\w-]{11}$/.test(id) ? { providerId: id } : null;
      }
      if (host !== "youtube.com" && host !== "youtube-nocookie.com") return null;
      if (u.pathname === "/watch") {
        const id = u.searchParams.get("v") ?? "";
        return /^[\w-]{11}$/.test(id) ? { providerId: id } : null;
      }
      const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([^/?#]+)/);
      return m && /^[\w-]{11}$/.test(m[2])
        ? { providerId: m[2], vertical: m[1] === "shorts" } : null;
    },
    pageUrl: (id) => `https://www.youtube.com/watch?v=${id}`,
    src: (id, autoplay) =>
      `https://www.youtube-nocookie.com/embed/${id}?rel=0${autoplay ? "&autoplay=1" : ""}`,
    thumbnailUrl: (id, variant) =>
      `https://i.ytimg.com/vi/${id}/${variant === "preview" ? "mqdefault" : "hqdefault"}.jpg`,
  },
  vimeo: {
    ...PURE_VIDEO, label: "Vimeo", thumbnail: "poster",
    recognize: (u, host) => {
      if (host !== "vimeo.com" && host !== "player.vimeo.com") return null;
      const id = u.pathname.match(/\/(?:video\/)?(\d{5,})/)?.[1] ?? "";
      return id ? { providerId: id } : null;
    },
    pageUrl: (id) => `https://vimeo.com/${id}`,
    src: (id, autoplay) =>
      `https://player.vimeo.com/video/${id}?dnt=1${autoplay ? "&autoplay=1" : ""}`,
  },
  loom: {
    ...PURE_VIDEO, label: "Loom", thumbnail: "poster",
    recognize: (u, host) => {
      if (host !== "loom.com") return null;
      const id = u.pathname.match(/\/(?:share|embed)\/([A-Za-z0-9]{16,})/)?.[1] ?? "";
      return id ? { providerId: id } : null;
    },
    pageUrl: (id) => `https://www.loom.com/share/${id}`,
    src: (id, autoplay) =>
      `https://www.loom.com/embed/${id}${autoplay ? "?autoplay=1" : ""}`,
  },
  // Allplay is a whole player of our own (alternative DRM): the
  // SDQ host stays thin — figure + lazy iframe + caption + gate.
  // Facade, watermark, fullscreen, loading and thumbnail are the
  // player's; the domain allowlist/password/quota run inside it.
  allplay: {
    label: "Allplay", category: "video", facade: "provider",
    watermark: "provider", fullscreen: "provider", loading: "provider",
    stop: "reload-iframe", thumbnail: "provider", surfaces: VIDEO_SURFACES,
    allow: "accelerometer; autoplay; encrypted-media; fullscreen",
    recognize: (u, host) => {
      if (host !== "allplay.nulis.in") return null;
      const id = u.pathname.match(/^\/v\/([A-Za-z0-9_-]{5,64})$/)?.[1] ?? "";
      return id ? { providerId: id } : null;
    },
    pageUrl: (id) => `https://allplay.nulis.in/v/${id}`,
    src: (id, autoplay) =>
      `https://allplay.nulis.in/v/${id}${autoplay ? "?autoplay=1" : ""}`,
  },
  // Presentation embeds: direct lazy iframe, never the video
  // facade, never a lesson header video or About slide.
  slides: {
    label: "Google Slides", category: "presentation", facade: "none",
    watermark: "none", fullscreen: "provider", loading: "provider",
    stop: "unload-in-place", thumbnail: "poster",
    surfaces: ["body", "editor", "email"],
    allow: "accelerometer; autoplay; encrypted-media; fullscreen",
    sandbox: "allow-scripts allow-same-origin allow-popups",
    recognize: (u, host) => {
      if (host !== "docs.google.com") return null;
      const id = u.pathname.match(/^\/presentation\/d\/([\w-]{20,64})(?:\/|$)/)?.[1] ?? "";
      return id ? { providerId: id } : null;
    },
    pageUrl: (id) => `https://docs.google.com/presentation/d/${id}/edit`,
    src: (id) =>
      `https://docs.google.com/presentation/d/${id}/embed?start=false&loop=false&delayms=3000`,
  },
  canva: {
    label: "Canva", category: "presentation", facade: "none",
    watermark: "none", fullscreen: "provider", loading: "provider",
    stop: "unload-in-place", thumbnail: "poster",
    surfaces: ["body", "editor", "email"],
    allow: "accelerometer; autoplay; encrypted-media; fullscreen",
    sandbox: "allow-scripts allow-same-origin allow-popups",
    recognize: (u, host) => {
      if (host !== "canva.com") return null;
      const id = u.pathname.match(/^\/design\/([A-Za-z0-9_-]{8,32})(?:\/|$)/)?.[1] ?? "";
      return id ? { providerId: id } : null;
    },
    pageUrl: (id) => `https://www.canva.com/design/${id}/view`,
    src: (id) => `https://www.canva.com/design/${id}/view?embed`,
  },
};
export const EMBED_PROVIDER_IDS = Object.keys(
  EMBED_PROVIDER_CONTRACTS) as EmbedProvider[];
export const isEmbedProvider = (v: unknown): v is EmbedProvider =>
  typeof v === "string" && v in EMBED_PROVIDER_CONTRACTS;
export const providerContract = (provider: EmbedProvider): EmbedProviderContract =>
  EMBED_PROVIDER_CONTRACTS[provider];
/** The one whitelist door: providers allowed on a surface. */
export const providersForSurface = (surface: EmbedSurface): EmbedProvider[] =>
  EMBED_PROVIDER_IDS.filter((p) => EMBED_PROVIDER_CONTRACTS[p].surfaces.includes(surface));
export const providerAllowedOn = (provider: unknown, surface: EmbedSurface): boolean =>
  isEmbedProvider(provider)
  && EMBED_PROVIDER_CONTRACTS[provider].surfaces.includes(surface);
/** Human label list for copy (editor hint, MCP description, errors),
 *  always derived from the table so a new provider updates every
 *  surface's words in the same change. */
export const providerLabels = (
  surface: EmbedSurface, joiner: ", " | "|" = ", ",
): string => providersForSurface(surface)
  .map((p) => EMBED_PROVIDER_CONTRACTS[p].label).join(joiner);

export function recognizeEmbed(url: string): EmbedRef | null {
  let u: URL; try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.replace(/^(?:www|m|music)\./, "");
  for (const provider of EMBED_PROVIDER_IDS) {
    const ref = EMBED_PROVIDER_CONTRACTS[provider].recognize(u, host);
    if (ref) return { provider, ...ref };
  }
  return null;
}
/** Video vs presentation: read from the contract table, so a
 *  Slides/Canva link can never pass as a header video. */
export const embedCategory = (provider: EmbedProvider): EmbedCategory =>
  EMBED_PROVIDER_CONTRACTS[provider].category;
export function recognizeVideoEmbed(url: string): EmbedRef | null {
  const ref = recognizeEmbed(url);
  return ref && providerAllowedOn(ref.provider, "lesson-header") ? ref : null;
}
/** ── parseEmbedInput: the ONE door for pasted embed input ─────
 * Accepts a provider URL in every common form (YouTube watch /
 * youtu.be / shorts / live / embed / v, Allplay /v/…, Vimeo,
 * Loom, Slides, Canva) AND the whole iframe embed code a
 * provider hands out. Only the src is read from the HTML; the
 * raw HTML is never stored — the result is the canonical page
 * URL plus the recognized ref. Anything else is refused with a
 * human error + example: script, srcdoc, on* handlers,
 * javascript: URLs, look-alike hosts, multiple iframes. */
export type EmbedParseResult =
  | { ok: true; ref: EmbedRef; url: string; label: string; aspect: "9/16" | "16/9" | "" }
  | { ok: false; error: string };
const EMBED_EXAMPLE =
  "Example: https://youtu.be/dQw4w9WgXcQ or the embed code " +
  '<iframe src="https://allplay.nulis.in/v/abc123"></iframe>';
export function parseEmbedInput(
  raw: string, surface: EmbedSurface = "lesson-header",
): EmbedParseResult {
  const labels = providerLabels(surface);
  const fail = (why: string): EmbedParseResult => ({
    ok: false,
    error: `${why} Paste a ${labels} link, or the whole embed code. ` +
      EMBED_EXAMPLE,
  });
  const value = (raw ?? "").trim();
  if (!value) return fail("Nothing pasted yet.");
  let candidate = value;
  let aspect: "9/16" | "16/9" | "" = "";
  if (value.includes("<")) {
    // Whole embed code: exactly one iframe, nothing else.
    if (/<script\b/i.test(value)) return fail("Embed code with a script is not accepted.");
    const frames = value.match(/<iframe\b[^>]*>/gi) ?? [];
    if (frames.length !== 1)
      return fail(frames.length > 1
        ? "That code has more than one video in it."
        : "That HTML has no video iframe in it.");
    const rest = value
      .replace(/<iframe\b[^>]*>/i, "")
      .replace(/<\/iframe\s*>/i, "").trim();
    if (rest) return fail("That code has extra HTML around the video.");
    const tag = frames[0];
    if (/\bsrcdoc\s*=/i.test(tag)) return fail("Embed code with srcdoc is not accepted.");
    if (/\son\w+\s*=/i.test(tag)) return fail("Embed code with event handlers is not accepted.");
    const src = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawSrc = (src?.[1] ?? src?.[2] ?? src?.[3] ?? "")
      .replace(/&amp;/gi, "&").trim();
    if (!rawSrc) return fail("That embed code has no video address (src).");
    candidate = rawSrc;
    // Aspect is a fact of the embed code, captured at this one
    // parse door: style aspect-ratio wins, else width/height.
    // Broken/absent signal = "" (honest landscape default).
    const style = tag.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const ratioM = (style?.[1] ?? style?.[2] ?? "")
      .match(/aspect-ratio\s*:\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/i);
    const attr = (n: string) => Number(tag.match(
      new RegExp(`\\b${n}\\s*=\\s*(?:"(\\d+)"|'(\\d+)'|(\\d+))`, "i"))
      ?.slice(1).find(Boolean) ?? 0);
    const w = ratioM ? Number(ratioM[1]) : attr("width");
    const h = ratioM ? Number(ratioM[2]) : attr("height");
    if (w > 0 && h > 0) aspect = h > w ? "9/16" : "16/9";
  }
  if (/^javascript:/i.test(candidate)) return fail("That is not a video link.");
  if (candidate.startsWith("//")) candidate = `https:${candidate}`;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate))
    candidate = `https://${candidate}`;
  const ref = recognizeEmbed(candidate);
  if (!ref) {
    let host = "";
    try { host = new URL(candidate).hostname; } catch { /* not a URL */ }
    return fail(host
      ? `“${host}” is not one of the supported video hosts — check the address is exactly right.`
      : "That does not look like a video link.");
  }
  if (!providerAllowedOn(ref.provider, surface))
    return fail(`${providerContract(ref.provider).label} cannot be used here.`);
  return {
    ok: true, ref, aspect: aspect || (ref.vertical ? "9/16" : ""),
    url: embedPageUrl({ _type: "media", _key: "", kind: "embed",
      provider: ref.provider, providerId: ref.providerId }),
    label: providerContract(ref.provider).label,
  };
}
export const youtubeIdFromUrl = (url: string): string | null => {
  const r = recognizeEmbed(url); return r?.provider === "youtube" ? r.providerId : null;
};
export function embedPageUrl(b: MediaBlock): string {
  return b.provider && b.providerId
    ? EMBED_PROVIDER_CONTRACTS[b.provider].pageUrl(b.providerId) : "";
}
export function embedSrc(b: MediaBlock, autoplay = false): string {
  return b.provider && b.providerId
    ? EMBED_PROVIDER_CONTRACTS[b.provider].src(b.providerId, autoplay) : "";
}
export function embedThumbnail(
  b: MediaBlock, variant: "facade" | "preview" = "facade",
): string | null {
  if (b.poster) return b.poster;
  if (!b.provider || !b.providerId) return null;
  return EMBED_PROVIDER_CONTRACTS[b.provider].thumbnailUrl?.(b.providerId, variant) ?? null;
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
export function renderMediaHtml(raw: unknown, opts: { group?: string; surface?: EmbedSurface; eager?: boolean } = {}): string {
  const b = legacyToMedia(raw); if (!b) return "";
  const g = opts.group ? ` data-media-group="${escapeHtml(opts.group)}"` : "";
  switch (b.kind) {
    case "image": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<figure class="media media--image" data-media-kind="image"${g}>` +
        `<img class="media__img" data-media-open src="${escapeHtml(b.src.trim())}" alt="${escapeHtml(b.alt ?? "")}"${dims(b)} loading="lazy" />${caption(b)}</figure>`;
    }
    case "embed": {
      if (!isEmbedProvider(b.provider) || !b.providerId
        || !/^[\w-]{5,64}$/.test(b.providerId)) return "";
      const contract = providerContract(b.provider);
      const vertical = b.height && b.width && b.height > b.width;
      const figure = (inner: string) =>
        `<figure class="media media--embed${contract.category === "presentation" ? " media--presentation" : ""}${vertical ? " media--vertical" : ""}" data-media-kind="embed" data-media-provider="${b.provider}" data-media-provider-id="${escapeHtml(b.providerId)}"${ratio(b)}>${inner}${caption(b)}</figure>`;
      // Embed murni: figure + iframe + caption only (lazy by
      // default; eager only for the lesson header video). The
      // provider owns facade, watermark, fullscreen and loading;
      // SDQ adds no layer over any player. In the editor the
      // preview stays static: a live player iframe inside the
      // editing surface would play, steal clicks and run the
      // provider's gate while authoring.
      if (opts.surface === "editor")
        return figure(
          `<a class="media__embed-static" href="${escapeHtml(embedPageUrl(b))}" target="_blank" rel="noopener noreferrer">` +
          `<span class="media__embed-static-label">${escapeHtml(contract.label)}</span></a>`);
      return figure(
        `<iframe class="media__frame" src="${escapeHtml(embedSrc(b))}" title="${contract.category === "presentation" ? "Presentation" : "Video"}" loading="${opts.eager ? "eager" : "lazy"}"${opts.eager ? ' fetchpriority="high"' : ""} allow="${contract.allow}"${contract.sandbox ? ` sandbox="${contract.sandbox}"` : ""} allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`);
    }
    case "video": {
      if (!b.src || !isSafeMediaSrc(b.src)) return "";
      return `<figure class="media media--video" data-media-kind="video"${ratio(b)}>` +
        `<video class="media__video" data-media-video src="${escapeHtml(b.src.trim())}"${b.poster && isSafeMediaSrc(b.poster) ? ` poster="${escapeHtml(b.poster)}"` : ""}${dims(b)} controls playsinline preload="${opts.eager ? "auto" : "metadata"}"></video>${caption(b)}</figure>`;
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
  if (b.kind === "embed") { const t = embedThumbnail(b, "preview"); return t ? { src: t, video: true } : null; }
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
import { isPrivateCommunity } from "./model";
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
  if (!isPrivateCommunity(visibility)) return true;
  // Staff set = gate.view row (owner/admin/editor/staff).
  return canRoleNumber(role, "gate.view") || status === "active";
}
export function sanitizeDownloadName(name: string): string {
  const clean = name.replace(/[\\/\u0000-\u001f\u007f"]/g, "_").trim().slice(0, 180);
  return clean || "download";
}

/** Three access classes (media contract 2026-12-22): brand is always
 *  public, member follows community visibility, gated follows the
 *  referencing content's gate. The class is decided per object in
 *  model.ts (mediaAccessForKey); this table only owns its caching. */
export const MEDIA_CACHE_CONTROL: Record<MediaAccessClass, string> = {
  // UUID keys are immutable content: brand always, and member media
  // only when a visitor-public reference legitimately exists (the
  // decision's cachePublic, passed here as isPrivate=false).
  brand: "public, max-age=31536000, immutable",
  member: "private, max-age=300",
  // Gated bytes must never enter a shared cache; a short private
  // cache with revalidation keeps video seek usable without letting
  // a downgraded member keep serving themselves from cache forever.
  gated: "private, max-age=300, must-revalidate",
  // Batch L: no legitimate published reference yet — no cache at
  // all may keep the bytes (the old member fallback cached
  // unreferenced media publicly for a year).
  unreferenced: "private, no-store",
};
/** Serve headers: cache follows the access class (member media in a
 *  private community passes isPrivate for the private variant);
 *  CSP sandbox neutralises script in a navigated legacy SVG. */
export function mediaHeaders(
  contentType: string, isPrivate: boolean, disposition?: string | null,
  opts: { accessClass?: MediaAccessClass; etag?: string; noStore?: boolean } = {},
): Record<string, string> {
  // Batch L guard: unreferenced / no-store decisions can never be
  // upgraded to a public cache by a caller passing isPrivate=false.
  // Otherwise isPrivate=false means a visitor-public context
  // legitimately references the file (brand, free post) even if a
  // gated context also does — the public cache wins, the bytes are
  // already public.
  const cache = opts.noStore || opts.accessClass === "unreferenced"
    ? MEDIA_CACHE_CONTROL.unreferenced
    : !isPrivate
      ? MEDIA_CACHE_CONTROL.brand
      : opts.accessClass === "gated"
        ? MEDIA_CACHE_CONTROL.gated
        : MEDIA_CACHE_CONTROL.member;
  return {
    "Content-Type": contentType,
    "Cache-Control": cache,
    ...(opts.etag ? { ETag: opts.etag } : {}),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox",
    "Content-Disposition": disposition || "inline",
    "Accept-Ranges": "bytes",
  };
}

/** Content-Type from magic bytes, never from client metadata.
 *  Returns null when the signature is a container family that cannot
 *  name one format (ZIP-based office, OLE) — callers then fall back
 *  to the server-generated extension, still never the stored
 *  client-supplied type. SVG is recognised so legacy staff SVGs in
 *  R2 keep serving (sandboxed) even though new SVG uploads are
 *  rejected at the door. */
export function sniffContentType(head: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => head[i] === b);
  const ascii = (off: number, s: string) =>
    [...s].every((c, i) => head[off + i] === c.charCodeAt(0));
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (ascii(0, "GIF8")) return "image/gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(4, "ftyp")) {
    // ISO-BMFF: the major brand separates M4A audio from MP4 video.
    const brand = String.fromCharCode(...head.slice(8, 12));
    return brand.startsWith("M4A") || brand.startsWith("M4B")
      ? "audio/mp4" : "video/mp4";
  }
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return "video/webm";
  if (ascii(0, "ID3") || (head[0] === 0xff && [0xfb, 0xf3, 0xf2].includes(head[1])))
    return "audio/mpeg";
  if (ascii(0, "OggS")) return "audio/ogg";
  if (ascii(0, "%PDF-")) return "application/pdf";
  const text = new TextDecoder().decode(head.slice(0, 512))
    .replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if (text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg")))
    return "image/svg+xml";
  return null;
}
const EXT_CONTENT_TYPE: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  webp: "image/webp", gif: "image/gif", svg: "image/svg+xml",
  mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg",
  m4a: "audio/mp4", ogg: "audio/ogg", pdf: "application/pdf",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
};
/** Serve-time type: magic bytes win; the server-generated extension
 *  is the fallback for container formats magic cannot separate. */
export function serveContentType(head: Uint8Array, key: string): string {
  const sniffed = sniffContentType(head);
  if (sniffed) return sniffed;
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return EXT_CONTENT_TYPE[ext] ?? "application/octet-stream";
}
/** Upload-time stored type: canonical, from the bytes. The client
 *  MIME only chose the spec (cap/kind); aliases (audio/x-m4a) and
 *  container formats (pptx vs zip) resolve to the spec's canonical
 *  type, everything else to what the magic bytes prove. */
export function canonicalUploadMime(spec: UploadSpec, head: Uint8Array): string {
  const sniffed = sniffContentType(head);
  if (!sniffed) return EXT_CONTENT_TYPE[spec.ext] ?? spec.mime;
  if (spec.kind === "audio" && sniffed === "video/mp4") return "audio/mp4";
  return sniffed;
}

/** Image dimensions parsed from the bytes (PNG/JPEG/WebP/GIF), never
 *  trusted from the client. Null when the header is truncated or the
 *  format carries no cheap dimension (caller omits width/height). */
export function imageDimensions(
  head: Uint8Array, mime: string,
): { width: number; height: number } | null {
  const be32 = (o: number) =>
    ((head[o] << 24) | (head[o + 1] << 16) | (head[o + 2] << 8) | head[o + 3]) >>> 0;
  const le16 = (o: number) => head[o] | (head[o + 1] << 8);
  const ok = (width: number, height: number) =>
    width > 0 && height > 0 && width <= 100000 && height <= 100000
      ? { width, height } : null;
  try {
    if (mime === "image/png" && head.length >= 24)
      return ok(be32(16), be32(20)); // IHDR width/height
    if (mime === "image/gif" && head.length >= 10)
      return ok(le16(6), le16(8)); // logical screen descriptor
    if (mime === "image/webp" && head.length >= 30) {
      const fourcc = String.fromCharCode(...head.slice(12, 16));
      if (fourcc === "VP8X") { // 24-bit LE canvas-1 at 24/27
        const le24 = (o: number) => head[o] | (head[o + 1] << 8) | (head[o + 2] << 16);
        return ok(le24(24) + 1, le24(27) + 1);
      }
      if (fourcc === "VP8L" && head[20] === 0x2f) { // 14-bit packed dims
        const bits = head[21] | (head[22] << 8) | (head[23] << 16) | (head[24] << 24);
        return ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
      }
      if (fourcc === "VP8 ") // lossy: 14-bit dims after the frame tag
        return ok(le16(26) & 0x3fff, le16(28) & 0x3fff);
      return null;
    }
    if (mime === "image/jpeg") {
      // Walk marker segments to a Start-Of-Frame (C0-CF except the
      // DHT/JPG/DAC markers C4/C8/CC); SOF carries height then width.
      let o = 2;
      while (o + 9 < head.length) {
        if (head[o] !== 0xff) return null;
        const marker = head[o + 1];
        if (marker >= 0xc0 && marker <= 0xcf
          && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
          return ok((head[o + 7] << 8) | head[o + 8],
            (head[o + 5] << 8) | head[o + 6]);
        if (marker === 0xd8 || marker === 0x01
          || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; }
        const len = (head[o + 2] << 8) | head[o + 3];
        if (len < 2) return null;
        o += 2 + len;
      }
      return null;
    }
  } catch { return null; }
  return null;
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
