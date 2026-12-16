import { api } from "../member-api";
// Upload helper shared by MediaPicker and the lesson editor.
export async function uploadImage(file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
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
