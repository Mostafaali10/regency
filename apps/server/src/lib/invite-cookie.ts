/**
 * Where the invite code lives between the join link and the Google callback.
 *
 * The code is put in an httpOnly cookie by the join page, before the browser ever leaves for
 * Google, and read back by the server after the person returns. The alternative was to carry it in
 * the callback URL, which is what the flow does by default; this was chosen instead because:
 *
 *  - SameSite=Lax still sends it on the top-level cross-site redirect Google answers with, which
 *    is the only hop that has to carry it, and no other site can read it.
 *  - It never appears in a URL, so it is not in the OAuth state row, the browser history, a
 *    referrer header, or the server's own request log (which logs route templates, not query
 *    strings, but a URL is one `Referer` away from being somebody else's log).
 *  - It expires in fifteen minutes, so a code left in an abandoned tab cannot be redeemed next
 *    week, and it is consumed on the first landing whatever the outcome.
 *
 * The cost is that the code is bound to the browser that opened the link: opening a join link on
 * a phone and finishing the sign-in on a laptop needs the link again. That is the right trade for
 * a single-use invite.
 */
export const INVITE_COOKIE = 'regency_invite';

/** How long a join link stays armed in the browser that opened it. */
export const INVITE_COOKIE_MAX_AGE_SECONDS = 15 * 60;

/**
 * Read one cookie value, or null.
 *
 * A value that cannot be decoded is skipped rather than thrown: any client can send a broken
 * cookie, and that must cost it a waitlist place, not a 500.
 */
export function readInviteCookie(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) {
      continue;
    }
    if (part.slice(0, separator).trim() !== INVITE_COOKIE) {
      continue;
    }
    try {
      const value = decodeURIComponent(part.slice(separator + 1).trim());
      return value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** The header that clears it, sent with the landing answer: one landing, one code. */
export function clearInviteCookie(): string {
  return `${INVITE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
