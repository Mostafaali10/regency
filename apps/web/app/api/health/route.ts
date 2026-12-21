/**
 * Proxies the server's health so the site and the API are checked through one host.
 * Server-side only: the browser never needs the internal URL.
 */
export async function GET() {
  const base = process.env.SERVER_INTERNAL_URL ?? 'http://localhost:3001';

  try {
    const response = await fetch(`${base}/api/health`, { cache: 'no-store' });
    const body: unknown = await response.json();
    return Response.json(body, { status: response.status });
  } catch {
    return Response.json({ ok: false, version: null }, { status: 502 });
  }
}
