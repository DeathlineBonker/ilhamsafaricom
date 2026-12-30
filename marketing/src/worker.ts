interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  ENVIRONMENT?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === 'www.nulis.in') {
      url.hostname = 'nulis.in';
      return Response.redirect(url.toString(), 301);
    }
    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('referrer-policy', 'strict-origin-when-cross-origin');
    if (env.ENVIRONMENT === 'preview' || url.hostname.endsWith('.workers.dev')) {
      headers.set('x-robots-tag', 'noindex');
    }
    if (url.pathname.startsWith('/_astro/')) {
      headers.set('cache-control', 'public, max-age=31536000, immutable');
    } else if (response.headers.get('content-type')?.includes('text/html')) {
      headers.set('cache-control', 'public, max-age=300');
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
