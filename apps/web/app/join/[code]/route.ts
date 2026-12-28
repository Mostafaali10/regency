import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { INVITE_COOKIE, INVITE_COOKIE_MAX_AGE_SECONDS, isInviteCode } from '../../invite-code';

/**
 * A join link, armed and handed to the sign-in page.
 *
 * The code goes into an httpOnly cookie here, before the browser leaves for Google, and is read
 * back by the server after the person returns. SameSite=Lax is what lets it survive that
 * top-level cross-site redirect and nothing else; it expires in fifteen minutes, and the server
 * clears it on the landing whatever the outcome.
 *
 * A malformed code is not rejected with an error page: it is dropped, and the person signs in and
 * waits like anybody else without an invite. Telling a stranger which codes exist is not something
 * this route can do, because it never asks the database.
 */
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, context: { params: Promise<{ code: string }> }) {
  const { code } = await context.params;
  // A malformed percent-escape in the path is not an error page: it is a code we cannot read.
  let clean: string;
  try {
    clean = decodeURIComponent(code ?? '').trim();
  } catch {
    clean = '';
  }

  const target = new URL('/signin', request.url);
  const response = NextResponse.redirect(target);

  if (isInviteCode(clean)) {
    response.cookies.set(INVITE_COOKIE, clean.toLowerCase(), {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: INVITE_COOKIE_MAX_AGE_SECONDS,
    });
    target.searchParams.set('invitation', '1');
  }

  return response;
}
