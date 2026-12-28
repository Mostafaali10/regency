import { describe, expect, it } from 'vitest';
import { initials, inviteLink, inviteMenuLabel, isInviteCode } from './invite-code';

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
