// Serves community classroom images from the R2 MEDIA bucket.
import type { APIRoute } from "astro";

export const GET: APIRoute = async ({ params }) => {
  const key = params.key ?? "";
  if (!key.startsWith("community/") || key.includes("..")) {
    return new Response("Not found", { status: 404 });
  }
  const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
  const media = env.MEDIA as
    | { get: (k: string) => Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null> }
    | undefined;
  const object = await media?.get(key);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(object.body, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
};
