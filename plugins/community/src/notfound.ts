export function communityNotFound(): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Not found</title></head>
     <body style="font-family:Georgia,serif;background:#fbf9f5;color:#1c1a18;display:grid;place-items:center;min-height:100vh;margin:0">
     <main style="text-align:center;padding:24px">
       <h1 style="font-size:28px">This page does not exist</h1>
       <p><a href="/community/sdq" style="color:#3f5244;font-weight:700">Go to Self Dev Quest</a></p>
     </main></body></html>`,
    { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}
