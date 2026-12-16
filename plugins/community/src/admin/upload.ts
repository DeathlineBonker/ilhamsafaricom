import { api } from "../member-api";
import { compressImageIfLarge } from "../editor-upload";
// Upload helper shared by MediaPicker and the lesson editor. N2:
// MediaPicker uploads go through the same compressImageIfLarge
// path as editor uploads -- a 10 MB cover must not become the
// course banner's LCP on a phone. SVG passes through untouched
// (vector; re-encoding would rasterize it).
export async function uploadImage(file: File): Promise<string> {
  const prepared = file.type === "image/svg+xml"
    ? file
    : await compressImageIfLarge(file).catch(() => file);
  const form = new FormData();
  form.append("file", prepared);
  const response = await api("/api/community/upload", {
    method: "POST",
    credentials: "same-origin",
        body: form,
  });
  const doc = (await response.json().catch(() => null)) as
    | { success?: boolean; data?: { url: string }; error?: { message?: string } }
    | null;
  if (!response.ok || !doc?.success || !doc.data) {
    throw new Error(doc?.error?.message || `Upload failed (${response.status})`);
  }
  return doc.data.url;
}
