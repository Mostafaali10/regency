import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { initials, inviteLink, inviteMenuLabel, isInviteCode } from './invite-code';
import { GET } from './join/[code]/route';

it('R06 expires the join cookie exactly fifteen minutes after opening the link', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const code = 'abc12def34';
    const response = await GET(new NextRequest('https://example.test/join/' + code), {
      params: Promise.resolve({ code }),
    });
    expect(response.cookies.get('regency_invite')).toMatchObject({
      value: code, httpOnly: true, sameSite: 'lax', path: '/', maxAge: 900,
    });
    const header = response.headers.get('set-cookie');
    expect(header).toContain('Max-Age=900');
    expect(header).toContain('Expires=Thu, 01 Jan 2026 00:15:00 GMT');
  } finally {
    vi.useRealTimers();
  }
});

describe('inviteMenuLabel', () => {
  it('reads the way the owner wrote it', () => {
    expect(inviteMenuLabel(0, 5)).toBe('Invite friends (0 of 5)');
    expect(inviteMenuLabel(3, 5)).toBe('Invite friends (3 of 5)');
  });

  it('shows a count above the cap instead of clamping it', () => {
    expect(inviteMenuLabel(6, 5)).toBe('Invite friends (6 of 5)');
  });
});

describe('isInviteCode', () => {
  it('accepts what the server mints, in either case', () => {
    expect(isInviteCode('abc12def34')).toBe(true);
    expect(isInviteCode('ABC12DEF34')).toBe(true);
    expect(isInviteCode('  abc12def34  ')).toBe(true);
  });

  it('refuses a path, a query string or something too short', () => {
    expect(isInviteCode('../admin')).toBe(false);
    expect(isInviteCode('abc?x=1')).toBe(false);
    expect(isInviteCode('abc')).toBe(false);
    expect(isInviteCode('')).toBe(false);
  });
});

describe('inviteLink', () => {
  it('is built on the origin the person is looking at', () => {
    expect(inviteLink('https://regencyx.me', 'abc12def34')).toBe('https://regencyx.me/join/abc12def34');
    expect(inviteLink('http://localhost:3000/', 'abc12def34')).toBe('http://localhost:3000/join/abc12def34');
  });
});

describe('initials', () => {
  it('takes the first and last letter of a name, and survives a single word', () => {
    expect(initials('Mostafa Ali')).toBe('MA');
    expect(initials('Mostafa')).toBe('M');
    expect(initials('   ')).toBe('?');
  });
});
