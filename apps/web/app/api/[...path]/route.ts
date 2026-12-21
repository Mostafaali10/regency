/**
 * Proxies everything under /api to the Fastify server, at request time.
 *
 * This used to be a rewrite in next.config.mjs. A rewrite's destination is resolved when the
 * image is built and written into routes-manifest.json, so the container carried
 * http://localhost:3001 while compose set SERVER_INTERNAL_URL=http://server:3001 at runtime,
 * and every proxied call failed inside Docker while working on a dev machine.
 *
 * The browser still talks to this origin only, so the session cookie stays same-origin and the
 * API needs no CORS in the browser. app/api/health keeps its own route handler; a specific route
 * wins over this catch-all.
 */
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ path: string[] }> };

/** Read per request, never at build time. */
function serverBase(): string {
  return process.env.SERVER_INTERNAL_URL ?? 'http://localhost:3001';
}

async function proxy(request: NextRequest, context: Context): Promise<Response> {
  const { path } = await context.params;
  const target = new URL(`/api/${path.join('/')}${request.nextUrl.search}`, serverBase());

  const headers = new Headers(request.headers);
  // Host and connection describe the hop to the browser, not the hop to the server.
  headers.delete('host');
  headers.delete('connection');
  headers.delete('content-length');

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: hasBody ? request.body : undefined,
      // Sign-in and sign-out answer with a 302 the browser must follow itself, and a followed
      // redirect would swallow the Set-Cookie that starts the session.
      redirect: 'manual',
      cache: 'no-store',
      ...(hasBody ? { duplex: 'half' } : {}),
    });
  } catch {
    return Response.json({ error: 'server_unreachable' }, { status: 502 });
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    // The body is re-encoded by the fetch layer, so these would describe the wrong bytes.
    if (key === 'content-encoding' || key === 'content-length' || key === 'transfer-encoding') {
      return;
    }
    responseHeaders.set(key, value);
  });
  // forEach collapses repeated Set-Cookie headers into one comma-joined string, which browsers
  // read as a single broken cookie. Copy each one separately.
  for (const cookie of upstream.headers.getSetCookie()) {
    responseHeaders.append('set-cookie', cookie);
  }

  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const HEAD = proxy;
export const OPTIONS = proxy;
