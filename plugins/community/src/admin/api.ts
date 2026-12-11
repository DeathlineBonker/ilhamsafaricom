// Shared route caller for the community dashboard tabs.
const BASE = "/_emdash/api/plugins/community";
const HEADERS = { "Content-Type": "application/json", "X-EmDash-Request": "1" };

export async function call<T>(route: string, body: unknown): Promise<T> {
  const response = await fetch(`${BASE}/${route}`, {
    credentials: "same-origin",
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(body ?? {}),
  });
  const doc = (await response.json().catch(() => null)) as
    | { success?: boolean; data?: T; error?: { message?: string } }
    | null;
  if (!response.ok || !doc?.success) {
    throw new Error(doc?.error?.message || `Request failed (${response.status})`);
  }
  return doc.data as T;
}
