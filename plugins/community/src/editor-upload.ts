// ED-23: image upload that feels finished — client-side type/size
// validation with human errors before anything is sent, progress
// reporting (XHR upload events), retry with backoff, multi-file
// queue, and downscale/re-encode of large photos before upload.
// Transport is injectable so the queue/retry logic is unit-tested
// without a browser.

export const UPLOAD_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const UPLOAD_ACCEPT = UPLOAD_TYPES.join(",");
/** Matches the server caps (member 5 MB, staff 10 MB) — member-safe. */
export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const UPLOAD_MAX_STAFF_BYTES = 10 * 1024 * 1024;

export function validateImageFile(
  file: { type: string; size: number; name?: string },
  maxBytes = UPLOAD_MAX_BYTES,
): string | null {
  if (!UPLOAD_TYPES.includes(file.type))
    return "Images only — PNG, JPG, WebP or GIF.";
  if (file.size === 0) return "That file is empty.";
  if (file.size > maxBytes)
    return `That image is too large — max ${Math.round(maxBytes / 1024 / 1024)} MB.`;
  return null;
}

export interface UploadTransport {
  (file: File, onProgress: (fraction: number) => void): Promise<string>;
}

/** Default transport: XHR so upload progress is real, not a spinner lie. */
export const xhrUploadTransport: UploadTransport = (file, onProgress) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/community/upload");
    xhr.setRequestHeader("X-EmDash-Request", "1");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      let doc: { success?: boolean; data?: { url?: string }; error?: { message?: string } } | null = null;
      try { doc = JSON.parse(xhr.responseText); } catch { /* non-JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && doc?.data?.url) {
        onProgress(1);
        resolve(doc.data.url);
      } else {
        reject(new Error(doc?.error?.message || `Upload failed (${xhr.status}). Try again.`));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed — check your connection and try again."));
    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });

export interface UploadOptions {
  transport?: UploadTransport;
  onProgress?: (fraction: number) => void;
  /** Total attempts including the first (default 3). */
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  maxBytes?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One file with validation + retry (400ms, 1200ms backoff). */
export async function uploadImageWithRetry(
  file: File, opts: UploadOptions = {},
): Promise<string> {
  const invalid = validateImageFile(file, opts.maxBytes);
  if (invalid) throw new Error(invalid);
  const transport = opts.transport ?? xhrUploadTransport;
  const attempts = Math.max(1, opts.attempts ?? 3);
  const sleep = opts.sleep ?? defaultSleep;
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await transport(file, opts.onProgress ?? (() => {}));
    } catch (e) {
      lastError = e;
      // A server verdict (type/size/quota) will not change on retry.
      const msg = e instanceof Error ? e.message : "";
      if (/Images only|too large|Max \d+ MB|Daily upload limit|not active|Sign in/i.test(msg))
        throw e;
      if (attempt < attempts) await sleep(attempt === 1 ? 400 : 1200);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Upload failed. Try again.");
}

export interface UploadResult {
  file: File;
  url?: string;
  error?: string;
}

/**
 * Multi-file queue (paste/drop several images at once): sequential so
 * progress and insert order stay predictable; one failure never blocks
 * the rest. Results come back in input order.
 */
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
      const prepared = await compressImageIfLarge(file).catch(() => file);
      const url = await uploadImageWithRetry(prepared, {
        ...opts,
        onProgress: (f) => opts.onFileProgress?.(index, f),
      });
      const result = { file, url };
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

/**
 * Downscale big photos in the browser before upload (max dimension
 * 2048, JPEG/WebP re-encode). GIFs (animation) and small files pass
 * through untouched; any failure returns the original file.
 */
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
