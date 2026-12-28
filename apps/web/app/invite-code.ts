/**
 * The invite link, and the words the account menu uses for it.
 *
 * Kept as plain functions so they can be tested without a browser: the link is built from the
 * dashboard's own origin rather than from a configured URL, because the join page lives on the
 * site and the API is a different host in production. A link built on the server from
 * PUBLIC_BASE_URL would point at the API and 404.
 */
export const INVITE_COOKIE = 'regency_invite';

/** Fifteen minutes: long enough to finish a Google round trip, short enough to forget. */
export const INVITE_COOKIE_MAX_AGE_SECONDS = 15 * 60;

/**
 * Is this worth putting in a cookie?
 *
 * A code is looked up in the database, so the format is not a security check. It is a check that
 * what arrived is a code and not a path, a query string or a script: letters and digits only, of
 * the length the server mints.
 */
export function isInviteCode(value: string): boolean {
  return /^[a-z0-9]{6,32}$/i.test(value.trim());
}

/** The link a person shares, on the origin they are looking at. */
export function inviteLink(origin: string, code: string): string {
  const base = origin.replace(/\/+$/, '');
  return `${base}/join/${code}`;
}

/**
 * The account-menu line the owner asked for, exactly as written: "Invite friends (0 of 5)".
 *
 * A used count above the cap is shown as it is rather than clamped: if the numbers ever disagree,
 * the menu should say so, not hide it.
 */
export function inviteMenuLabel(used: number, limit: number): string {
  return `Invite friends (${used} of ${limit})`;
}

/** The fallback when the sign-in provider sent no picture. */
export function initials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(part => part.length > 0);
  if (parts.length === 0) {
    return '?';
  }
  const first = parts[0]!.charAt(0);
  const last = parts.length > 1 ? parts[parts.length - 1]!.charAt(0) : '';
  return (first + last).toUpperCase();
}
