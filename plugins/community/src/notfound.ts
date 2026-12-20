import { COMMUNITY_NAME, COMMUNITY_PATH } from "./constants";

export function communityNotFound(): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not found</title></head>
     <body style="font-family:Georgia,serif;background:#fbf9f5;color:#1c1a18;display:grid;place-items:center;min-height:100vh;margin:0">
     <main style="text-align:center;padding:24px">
       <h1 style="font-size:28px">This page does not exist</h1>
       <p><a href="${COMMUNITY_PATH}" style="color:#3f5244;font-weight:700">Go to ${COMMUNITY_NAME}</a> · <a href="${COMMUNITY_PATH}/about" style="color:#3f5244;font-weight:700">About</a></p>
     </main></body></html>`,
    { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

/** Slug is valid but the community row is missing (unseeded DB /
 *  transient storage failure): honest 503, never a fake 404. */
export function communityUnavailable(): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Temporarily unavailable</title></head>
     <body style="font-family:Georgia,serif;background:#fbf9f5;color:#1c1a18;display:grid;place-items:center;min-height:100vh;margin:0">
     <main style="text-align:center;padding:24px">
       <h1 style="font-size:28px">${COMMUNITY_NAME} is temporarily unavailable</h1>
       <p>Please try again in a moment.</p>
     </main></body></html>`,
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Retry-After": "30", "Cache-Control": "no-store" } },
  );
}
