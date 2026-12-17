// One media model for every surface (media redesign R1). Legacy
// image/youtube blocks are read forever as media; new writes are media.
export type MediaKind = "image" | "video" | "audio" | "file" | "embed" | "link";
export type EmbedProvider = "youtube" | "vimeo" | "loom";
export interface MediaBlock {
  _type: "media"; _key: string; kind: MediaKind;
  src?: string; provider?: EmbedProvider; providerId?: string;
  width?: number; height?: number; alt?: string; caption?: string;
  poster?: string; name?: string; size?: number; mime?: string; duration?: number;
}
export const MEDIA_KINDS: MediaKind[] = ["image","video","audio","file","embed","link"];
export const EMBED_PROVIDERS: EmbedProvider[] = ["youtube","vimeo","loom"];
/** Per-kind block caps by profile (generalizes maxImages/maxYoutube). */
export const MEDIA_LIMITS: Record<string, Record<MediaKind, number>> = {
  member: { image: 10, video: 3, audio: 3, file: 3, embed: 3, link: 3 },
  admin: { image: 20, video: 5, audio: 5, file: 5, embed: 5, link: 5 },
  lesson: { image: 50, video: 20, audio: 20, file: 20, embed: 20, link: 20 },
};
export function legacyToMedia(b: any): MediaBlock | null {
  if (!b || typeof b !== "object") return null;
  if (b._type === "media" && MEDIA_KINDS.includes(b.kind)) return b as MediaBlock;
  if (b._type === "image" && typeof b.src === "string")
    return { _type: "media", _key: b._key ?? "", kind: "image", src: b.src, ...(b.alt ? { alt: b.alt } : {}) };
  if (b._type === "youtube" && typeof b.videoId === "string")
    return { _type: "media", _key: b._key ?? "", kind: "embed", provider: "youtube", providerId: b.videoId };
  return null;
}
export const isMediaLike = (b: any): boolean => legacyToMedia(b) !== null;
/** Kinds that can enter through the one upload door (R3). */
export type UploadKind = "image" | "video" | "audio" | "file";
/** Upload door response: enough to insert a whole media block (R4). */
export interface UploadedMedia {
  url: string; kind: UploadKind; mime: string; size: number; name: string;
  width?: number; height?: number; duration?: number;
}
