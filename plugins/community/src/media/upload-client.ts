// The ONE upload client (media R3): human validation from the
// registry table, real XHR progress, retry with backoff (server
// verdicts never retried), multi-file queue, large-photo compress,
// dimension/duration measurement. Replaces editor-upload.ts and
// admin/upload.ts — cover uploads get the same progress/retry.
import {
  UPLOAD_KIND_LABEL, uploadAccept, uploadCapBytes, uploadSpecForMime,
} from "./registry";
import type { UploadKind, UploadedMedia } from "./model";

export const UPLOAD_ACCEPT = uploadAccept(["image"]);
export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const UPLOAD_MAX_STAFF_BYTES = 10 * 1024 * 1024;

export function validateUploadFile(
  file: { type: string; size: number; name?: string },
  opts: { isStaff?: boolean; kinds?: UploadKind[]; maxBytes?: number } = {},
): string | null {
  const spec = uploadSpecForMime(file.type);
  if (!spec || (opts.kinds && !opts.kinds.includes(spec.kind))) {
    const labels = (opts.kinds ?? ["image"]).map((k) => UPLOAD_KIND_LABEL[k]).join(", ");
    return `${labels} only.`;
  }
  const cap = opts.maxBytes ?? uploadCapBytes(spec, !!opts.isStaff);
  if (cap === null)
    return spec.kind === "video"
      ? "Video files are staff-only — paste a YouTube, Vimeo or Loom link instead."
      : "That file type is staff-only.";
  if (file.size === 0) return "That file is empty.";
  if (file.size > cap)
    return `That file is too large — max ${Math.round(cap / 1024 / 1024)} MB.`;
  return null;
}
export function validateImageFile(
  file: { type: string; size: number; name?: string },
  maxBytes = UPLOAD_MAX_BYTES,
): string | null {
  const spec = uploadSpecForMime(file.type);
  if (!spec || spec.kind !== "image" || file.type === "image/svg+xml")
    return "Images only — PNG, JPG, WebP or GIF.";
  if (file.size === 0) return "That file is empty.";
  if (file.size > maxBytes)
    return `That image is too large — max ${Math.round(maxBytes / 1024 / 1024)} MB.`;
  return null;
}

export interface UploadMeta { width?: number; height?: number; duration?: number }
export interface UploadTransport {
  (file: File, onProgress: (fraction: number) => void, meta?: UploadMeta):
    Promise<UploadedMedia | string>;
}

/** Default transport: XHR so upload progress is real, not a spinner lie. */
export const xhrUploadTransport: UploadTransport = (file, onProgress, meta) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/community/upload");
    xhr.setRequestHeader("X-EmDash-Request", "1");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      let doc: { success?: boolean; data?: UploadedMedia; error?: { message?: string } } | null = null;
      try { doc = JSON.parse(xhr.responseText); } catch { /* non-JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && doc?.data?.url) {
        onProgress(1);
        resolve(doc.data);
      } else {
        reject(new Error(doc?.error?.message || `Upload failed (${xhr.status}). Try again.`));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed — check your connection and try again."));
    const form = new FormData();
    form.append("file", file);
    if (meta?.width) form.append("width", String(meta.width));
    if (meta?.height) form.append("height", String(meta.height));
    if (meta?.duration) form.append("duration", String(Math.round(meta.duration)));
    xhr.send(form);
  });

export interface UploadOptions {
  transport?: UploadTransport;
  onProgress?: (fraction: number) => void;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  maxBytes?: number;
  isStaff?: boolean;
  kinds?: UploadKind[];
}
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const VERDICT = /only|too large|Max \d+ MB|Daily upload limit|not active|Sign in|staff-only|does not match|empty/i;

/** Measure dimensions/duration in the browser; failure = no metadata. */
export async function measureMedia(file: File): Promise<UploadMeta> {
  try {
    if (file.type.startsWith("image/") && file.type !== "image/svg+xml"
      && typeof createImageBitmap !== "undefined") {
      const bmp = await createImageBitmap(file);
      const meta = { width: bmp.width, height: bmp.height };
      bmp.close?.();
      return meta;
    }
    if ((file.type.startsWith("video/") || file.type.startsWith("audio/"))
      && typeof document !== "undefined") {
      const el = document.createElement(file.type.startsWith("video/") ? "video" : "audio");
      const url = URL.createObjectURL(file);
      try {
        const meta = await new Promise<UploadMeta>((resolve) => {
          el.onloadedmetadata = () => resolve({
            duration: Number.isFinite(el.duration) ? el.duration : undefined,
            ...("videoWidth" in el && el.videoWidth
              ? { width: el.videoWidth, height: el.videoHeight } : {}),
          });
          el.onerror = () => resolve({});
          el.src = url;
        });
        return meta;
      } finally { URL.revokeObjectURL(url); }
    }
  } catch { /* metadata is optional */ }
  return {};
}

export async function uploadMediaWithRetry(
  file: File, opts: UploadOptions = {},
): Promise<UploadedMedia> {
  const invalid = opts.kinds || opts.isStaff
    ? validateUploadFile(file, opts)
    : validateImageFile(file, opts.maxBytes);
  if (invalid) throw new Error(invalid);
  const transport = opts.transport ?? xhrUploadTransport;
  const attempts = Math.max(1, opts.attempts ?? 3);
  const sleep = opts.sleep ?? defaultSleep;
  const meta = await measureMedia(file).catch(() => ({}));
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const done = await transport(file, opts.onProgress ?? (() => {}), meta);
      return typeof done === "string"
        ? { url: done, kind: uploadSpecForMime(file.type)?.kind ?? "image",
            mime: file.type, size: file.size, name: file.name }
        : done;
    } catch (e) {
      lastError = e;
      const msg = e instanceof Error ? e.message : "";
      if (VERDICT.test(msg)) throw e;
      if (attempt < attempts) await sleep(attempt === 1 ? 400 : 1200);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Upload failed. Try again.");
}
export async function uploadImageWithRetry(
  file: File, opts: UploadOptions = {},
): Promise<string> {
  return (await uploadMediaWithRetry(file, opts)).url;
}

/** Cover/admin upload: same client, SVG passes through uncompressed. */
export async function uploadImage(file: File): Promise<string> {
  const prepared = file.type === "image/svg+xml"
    ? file
    : await compressImageIfLarge(file).catch(() => file);
  const invalid = validateUploadFile(prepared, { isStaff: true, kinds: ["image"] });
  if (invalid) throw new Error(invalid);
  const meta = await measureMedia(prepared).catch(() => ({}));
  const done = await xhrUploadTransport(prepared, () => {}, meta);
  return typeof done === "string" ? done : done.url;
}

export interface UploadResult { file: File; url?: string; media?: UploadedMedia; error?: string }
export async function uploadImages(
  files: File[],
  opts: UploadOptions & {
    onFileProgress?: (index: number, fraction: number) => void;
    onFileDone?: (result: UploadResult, index: number) => void;
  } = {},
): Promise<UploadResult[]> {
  const results: UploadResult[] = [];
  for (const [index, file] of files.entries()) {
    try {
      const spec = uploadSpecForMime(file.type);
      const prepared = spec?.kind === "image" && file.type !== "image/svg+xml"
        ? await compressImageIfLarge(file).catch(() => file)
        : file;
      const media = await uploadMediaWithRetry(prepared, {
        ...opts,
        onProgress: (f) => opts.onFileProgress?.(index, f),
      });
      const result = { file, url: media.url, media };
      results.push(result);
      opts.onFileDone?.(result, index);
    } catch (e) {
      const result = { file, error: e instanceof Error ? e.message : "Upload failed." };
      results.push(result);
      opts.onFileDone?.(result, index);
    }
  }
  return results;
}

/** Downscale big photos before upload; GIF/small pass through. */
export async function compressImageIfLarge(
  file: File,
  maxDimension = 2048,
  thresholdBytes = 1.5 * 1024 * 1024,
): Promise<File> {
  if (file.size <= thresholdBytes || file.type === "image/gif"
    || typeof document === "undefined" || typeof createImageBitmap === "undefined")
    return file;
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1 && file.size <= UPLOAD_MAX_BYTES) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const type = file.type === "image/png" ? "image/webp" : "image/jpeg";
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, 0.85));
    if (!blob || blob.size >= file.size) return file;
    const ext = type === "image/webp" ? "webp" : "jpg";
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + `.${ext}`, { type });
  } finally {
    bitmap.close?.();
  }
}
