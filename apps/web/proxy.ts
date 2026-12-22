import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Keeps the session window moving (D14) for every dashboard request.
 *
 * /api/me answers with the refreshed session cookie, but a Server Component
 * cannot write a cookie: the layout's fetch got the refreshed header and dropped it, so a person
 * who only ever loaded dashboard pages had a window frozen at whatever the last browser-side call
 * left. This runs in the one place in the request that can hand a Set-Cookie back to the browser.
 *
 * It deliberately does not decide access. The layout still redirects a visitor with no session,
 * and this only forwards what the server said.
 *
 * Next 16 renamed this convention from middleware to proxy; the old name still works and warns.
 */
export const config = {
  matcher: ['/dashboard/:path*'],
};

/**
 * The session cookie's name depends on the environment: the server uses the __Host- prefix in
 * production, which browsers only accept over HTTPS with Path=/ and no Domain. Looking for the
 * development name alone meant this refresh never ran in production.
 */
const SESSION_COOKIES = [
  '__Secure-better-auth.session_token',
  'better-auth.session_token',
  // The handwritten cookie, until the dashboard finishes moving to better-auth (D18).
  '__Host-regency_session',
  'regency_session',
];

function hasSession(request: NextRequest): boolean {
  return SESSION_COOKIES.some((name) => request.cookies.has(name));
}

export default async function proxy(request: NextRequest): Promise<NextResponse> {
  if (!hasSession(request)) {
    return NextResponse.next();
  }

  const base = process.env.SERVER_INTERNAL_URL ?? 'http://localhost:3001';

  let upstream: Response;
  try {
    upstream = await fetch(`${base}/api/me`, {
      headers: { cookie: request.headers.get('cookie') ?? '' },
      cache: 'no-store',
    });
  } catch {
    // The page makes the same call and shows its own error; a refresh that cannot reach the
    // server is not a reason to break navigation.
    return NextResponse.next();
  }

  const response = NextResponse.next();

  // getSetCookie keeps repeated headers apart; the fallback reads the single value the server
  // sends when there is only one.
  const cookies =
    typeof upstream.headers.getSetCookie === 'function'
      ? upstream.headers.getSetCookie()
      : [upstream.headers.get('set-cookie')].filter((value): value is string => value !== null);

  for (const cookie of cookies) {
    response.headers.append('set-cookie', cookie);
  }

  return response;
}
